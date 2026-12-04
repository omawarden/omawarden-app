//! Polkit readiness and policy-registration boundary for Quick Unlock.
//!
//! Both Dependency Check and Settings share this module so host readiness
//! checks and `pkexec` policy installation stay consistent and testable without
//! ever invoking real `pkcheck` or `pkexec` binaries during automated tests.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use omawarden::polkit::{POLKIT_ACTION_ID, policy_filename, policy_registered};

use crate::diagnostics::{LogLevel, push_log};
use crate::host::Host;
use crate::{ActionOutcomeView, MockState, with_mock};

/// System-local Polkit actions directory used for standalone tarball installs.
///
/// Installing here avoids package-manager file conflicts with
/// `/usr/share/polkit-1/actions/` (owned by `omawarden-bin`), while still being
/// scanned by `polkitd` and `omawarden::polkit::POLKIT_ACTION_DIRS`.
pub(crate) const LOCAL_POLKIT_ACTIONS_DIR: &str = "/usr/local/share/polkit-1/actions";

/// Explanation shown on macOS where Linux Polkit does not exist.
pub(crate) const POLKIT_UNSUPPORTED_MACOS_REASON: &str =
    "Quick Unlock currently relies on Linux Polkit, which macOS does not have.";

/// Classified host Polkit readiness state shared by Settings and Dependency Check.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PolkitState {
    /// Non-Linux host where Linux Polkit does not exist.
    Unsupported,
    /// Linux host where `pkcheck` is not installed.
    PkcheckMissing,
    /// Linux host where `pkcheck` is installed and the policy is registered.
    Ready,
    /// Linux host where `pkcheck` is installed but the policy is not registered.
    PolicyMissing {
        /// Whether a bundled `.policy` file is available for one-click registration.
        can_register: bool,
    },
}

/// Snapshot of host Polkit readiness for Quick Unlock.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PolkitReadiness {
    /// Whether `pkcheck` is available on the host.
    pub pkcheck_installed: bool,
    /// Whether `POLKIT_ACTION_ID` is registered in a Polkit actions directory.
    pub policy_registered: bool,
    /// Path to a bundled `.policy` file beside the app binary, when present.
    pub bundled_policy: Option<PathBuf>,
}

impl PolkitReadiness {
    /// Classifies `Host × PolkitReadiness` into a single canonical state.
    pub(crate) fn classify(&self, host: Host) -> PolkitState {
        if host != Host::Linux {
            return PolkitState::Unsupported;
        }
        if !self.pkcheck_installed {
            return PolkitState::PkcheckMissing;
        }
        if self.policy_registered {
            return PolkitState::Ready;
        }
        PolkitState::PolicyMissing {
            can_register: self.bundled_policy.is_some(),
        }
    }
}

/// Low-level execution error returned by the injected `pkexec` runner.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum PolicyExecError {
    /// The user dismissed or cancelled the `pkexec` authorization dialog.
    Cancelled,
    /// `pkexec` could not run or exited with a non-cancellation error.
    Failed(String),
}

/// Outcome of ensuring the Polkit policy is registered.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum PolicyRegisterOutcome {
    /// The policy was already registered; no authorization prompt was needed.
    AlreadyRegistered,
    /// The bundled policy was installed into [`LOCAL_POLKIT_ACTIONS_DIR`].
    Registered,
    /// The user cancelled the `pkexec` authorization dialog.
    Cancelled(String),
    /// Registration failed due to missing prerequisites or a `pkexec` error.
    Failed(String),
}

impl PolicyRegisterOutcome {
    /// Whether the policy is now registered.
    #[cfg(test)]
    pub(crate) fn is_ok(&self) -> bool {
        matches!(self, Self::AlreadyRegistered | Self::Registered)
    }

    /// Converts the outcome into the bridge's `ActionOutcomeView`.
    pub(crate) fn into_action_outcome(self) -> ActionOutcomeView {
        match self {
            Self::AlreadyRegistered => ActionOutcomeView {
                ok: true,
                message: "Polkit policy is already registered.".to_string(),
                error: None,
            },
            Self::Registered => ActionOutcomeView {
                ok: true,
                message: "Polkit policy registered for Quick Unlock.".to_string(),
                error: None,
            },
            Self::Cancelled(reason) | Self::Failed(reason) => ActionOutcomeView {
                ok: false,
                message: reason.clone(),
                error: Some(reason),
            },
        }
    }
}

/// The Polkit adapter seam used by the bridge.
pub(crate) trait PolkitEngine {
    /// Registers the bundled Polkit policy via `pkexec` when needed.
    fn register_policy(&self) -> ActionOutcomeView;
}

/// The real adapter.
pub(crate) struct InProcess;

impl PolkitEngine for InProcess {
    fn register_policy(&self) -> ActionOutcomeView {
        register_policy().into_action_outcome()
    }
}

/// The mock adapter backed by process-wide mock state.
pub(crate) struct Mock;

impl PolkitEngine for Mock {
    fn register_policy(&self) -> ActionOutcomeView {
        with_mock(|state| mock_ensure_policy_registered(state).into_action_outcome())
    }
}

/// Runs the mock Polkit policy-registration flow against [`MockState`].
///
/// Shared by `PolkitEngine::register_policy` and `SettingsEngine::update` so
/// one-click registration and just-in-time enablement stay identical in mock
/// mode.
pub(crate) fn mock_ensure_policy_registered(state: &mut MockState) -> PolicyRegisterOutcome {
    let readiness = mock_readiness(state);
    let error = state.polkit_register_error.clone();
    let outcome = ensure_policy_registered_with(state.host, &readiness, |_, _| {
        if let Some(reason) = error {
            Err(PolicyExecError::Failed(reason))
        } else {
            Ok(())
        }
    });
    if matches!(outcome, PolicyRegisterOutcome::Registered) {
        state.polkit_policy_registered = true;
    }
    outcome
}

/// Derives mock [`PolkitReadiness`] from [`MockState`].
pub(crate) fn mock_readiness(state: &MockState) -> PolkitReadiness {
    if state.host != Host::Linux {
        return PolkitReadiness {
            pkcheck_installed: false,
            policy_registered: false,
            bundled_policy: None,
        };
    }
    let pkcheck_installed = !state
        .dependencies_missing
        .iter()
        .any(|name| name == "polkit");
    let bundled_policy = state
        .polkit_bundled_policy
        .then(|| PathBuf::from("/tmp/omawarden-mock").join(policy_filename(POLKIT_ACTION_ID)));
    PolkitReadiness {
        pkcheck_installed,
        policy_registered: pkcheck_installed && state.polkit_policy_registered,
        bundled_policy,
    }
}

/// Target path where standalone tarball installs register the Polkit policy.
pub(crate) fn target_policy_path() -> PathBuf {
    Path::new(LOCAL_POLKIT_ACTIONS_DIR).join(policy_filename(POLKIT_ACTION_ID))
}

/// Looks for a bundled `.policy` file directly beside the app binary in `app_dir`.
pub(crate) fn bundled_policy_in(app_dir: &Path) -> Option<PathBuf> {
    let candidate = app_dir.join(policy_filename(POLKIT_ACTION_ID));
    candidate.is_file().then_some(candidate)
}

/// Looks for a bundled `.policy` file beside the running executable.
pub(crate) fn detect_bundled_policy() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    bundled_policy_in(dir)
}

/// Probes host Polkit readiness without invoking `pkexec`.
pub(crate) fn probe_readiness(host: Host) -> PolkitReadiness {
    if host != Host::Linux {
        return PolkitReadiness {
            pkcheck_installed: false,
            policy_registered: false,
            bundled_policy: None,
        };
    }
    let pkcheck_installed = which::which("pkcheck").is_ok();
    let registered = policy_registered(POLKIT_ACTION_ID);
    PolkitReadiness {
        pkcheck_installed,
        policy_registered: registered,
        bundled_policy: detect_bundled_policy(),
    }
}

/// Builds the direct argv passed to `pkexec` (zero shell interpolation).
pub(crate) fn install_policy_args(bundled_policy: &Path, target_path: &Path) -> Vec<OsString> {
    vec![
        OsString::from("install"),
        OsString::from("-Dm644"),
        bundled_policy.as_os_str().to_os_string(),
        target_path.as_os_str().to_os_string(),
    ]
}

/// Ensures the Polkit policy is registered using an injectable `pkexec` runner.
///
/// Both Dependency Check and Settings reuse this boundary so pre-checks and
/// error handling are identical and deterministically testable.
pub(crate) fn ensure_policy_registered_with<F>(
    host: Host,
    readiness: &PolkitReadiness,
    run_pkexec: F,
) -> PolicyRegisterOutcome
where
    F: FnOnce(&Path, &Path) -> Result<(), PolicyExecError>,
{
    if host != Host::Linux {
        return PolicyRegisterOutcome::Failed(
            "Polkit policy registration is only supported on Linux.".to_string(),
        );
    }
    if !readiness.pkcheck_installed {
        return PolicyRegisterOutcome::Failed(
            "Polkit (pkcheck) is not installed. Install the polkit package first.".to_string(),
        );
    }
    if readiness.policy_registered {
        return PolicyRegisterOutcome::AlreadyRegistered;
    }
    let Some(bundled_policy) = readiness.bundled_policy.as_deref() else {
        return PolicyRegisterOutcome::Failed(
            "No bundled Polkit policy file was found beside the app binary. Install omawarden-bin or register the policy manually."
                .to_string(),
        );
    };
    let target = target_policy_path();
    match run_pkexec(bundled_policy, &target) {
        Ok(()) => PolicyRegisterOutcome::Registered,
        Err(PolicyExecError::Cancelled) => {
            PolicyRegisterOutcome::Cancelled("Polkit authorization was cancelled.".to_string())
        }
        Err(PolicyExecError::Failed(reason)) => PolicyRegisterOutcome::Failed(reason),
    }
}

/// Registers the bundled Polkit policy on the current host using `pkexec`.
pub(crate) fn register_policy() -> PolicyRegisterOutcome {
    #[cfg(test)]
    if let Some(outcome) = test_seam::run() {
        return outcome;
    }
    let host = Host::current();
    let readiness = probe_readiness(host);
    let outcome = ensure_policy_registered_with(host, &readiness, run_pkexec_install);
    match &outcome {
        PolicyRegisterOutcome::Registered => {
            push_log(LogLevel::Info, "app:polkit", "registered Polkit policy");
        }
        PolicyRegisterOutcome::AlreadyRegistered => {}
        PolicyRegisterOutcome::Cancelled(reason) | PolicyRegisterOutcome::Failed(reason) => {
            push_log(
                LogLevel::Warn,
                "app:polkit",
                &format!("Polkit policy registration failed: {reason}"),
            );
        }
    }
    outcome
}

/// Thread-local override for [`register_policy`], compiled only in unit tests.
///
/// Mirrors `crate::daemon::test_seam` so `SettingsEngine::update` unit tests
/// exercise the real `InProcess` path without invoking real `pkcheck` or
/// `pkexec` binaries.
#[cfg(test)]
pub(crate) mod test_seam {
    use std::cell::RefCell;
    use std::rc::Rc;

    use super::PolicyRegisterOutcome;

    thread_local! {
        static SEAM: RefCell<Option<Rc<dyn Fn() -> PolicyRegisterOutcome>>> = RefCell::new(None);
    }

    /// Installs `f` as the policy-registration handler for the duration of the test.
    pub(crate) fn set<F>(f: F) -> SeamGuard
    where
        F: Fn() -> PolicyRegisterOutcome + 'static,
    {
        SEAM.with(|seam| *seam.borrow_mut() = Some(Rc::new(f)));
        SeamGuard
    }

    /// Returns `Some(outcome)` when an override is installed on this thread.
    pub(crate) fn run() -> Option<PolicyRegisterOutcome> {
        SEAM.with(|seam| seam.borrow().as_ref().map(|f| f()))
    }

    /// Drops the installed override.
    pub(crate) struct SeamGuard;

    impl Drop for SeamGuard {
        fn drop(&mut self) {
            SEAM.with(|seam| *seam.borrow_mut() = None);
        }
    }
}

/// Executes `pkexec install -Dm644 <bundled> <target>` directly via argv.
fn run_pkexec_install(bundled_policy: &Path, target_path: &Path) -> Result<(), PolicyExecError> {
    let pkexec = which::which("pkexec").map_err(|_| {
        PolicyExecError::Failed(
            "pkexec is not installed. Install the polkit package first.".to_string(),
        )
    })?;
    let output = Command::new(pkexec)
        .args(install_policy_args(bundled_policy, target_path))
        .stdin(Stdio::null())
        .output()
        .map_err(|error| PolicyExecError::Failed(format!("Could not run pkexec: {error}")))?;
    if output.status.success() {
        return Ok(());
    }
    match output.status.code() {
        Some(126) => Err(PolicyExecError::Cancelled),
        Some(127) => Err(PolicyExecError::Failed(
            "Polkit authorization failed or was denied.".to_string(),
        )),
        _ => {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            if stderr.is_empty() {
                Err(PolicyExecError::Failed(format!(
                    "pkexec exited with {}.",
                    output.status
                )))
            } else {
                Err(PolicyExecError::Failed(stderr))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn classify_covers_all_host_and_readiness_states() {
        let ready = PolkitReadiness {
            pkcheck_installed: true,
            policy_registered: true,
            bundled_policy: None,
        };
        assert_eq!(ready.classify(Host::MacOs), PolkitState::Unsupported);
        assert_eq!(ready.classify(Host::Linux), PolkitState::Ready);

        let no_pkcheck = PolkitReadiness {
            pkcheck_installed: false,
            policy_registered: false,
            bundled_policy: Some(PathBuf::from("/opt/app/bundled.policy")),
        };
        assert_eq!(
            no_pkcheck.classify(Host::Linux),
            PolkitState::PkcheckMissing
        );

        let bundled = PolkitReadiness {
            pkcheck_installed: true,
            policy_registered: false,
            bundled_policy: Some(PathBuf::from("/opt/app/bundled.policy")),
        };
        assert_eq!(
            bundled.classify(Host::Linux),
            PolkitState::PolicyMissing { can_register: true }
        );

        let manual = PolkitReadiness {
            pkcheck_installed: true,
            policy_registered: false,
            bundled_policy: None,
        };
        assert_eq!(
            manual.classify(Host::Linux),
            PolkitState::PolicyMissing {
                can_register: false
            }
        );
    }

    #[test]
    fn target_policy_path_uses_usr_local_actions_dir_and_engine_filename() {
        assert_eq!(
            target_policy_path(),
            PathBuf::from(
                "/usr/local/share/polkit-1/actions/org.omarchy.plugin.icyleaf.omarchy-bitwarden.policy"
            )
        );
    }

    #[test]
    fn install_policy_args_uses_direct_install_dm644_argv_without_shell() {
        let bundled =
            Path::new("/opt/omawarden/org.omarchy.plugin.icyleaf.omarchy-bitwarden.policy");
        let target = target_policy_path();
        let args = install_policy_args(bundled, &target);
        assert_eq!(
            args,
            vec![
                OsString::from("install"),
                OsString::from("-Dm644"),
                OsString::from(bundled),
                OsString::from(&target),
            ]
        );
    }

    #[test]
    fn bundled_policy_in_detects_policy_file_beside_binary() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(bundled_policy_in(dir.path()), None);

        let policy = dir
            .path()
            .join("org.omarchy.plugin.icyleaf.omarchy-bitwarden.policy");
        std::fs::write(&policy, "<policyconfig/>").unwrap();
        assert_eq!(bundled_policy_in(dir.path()), Some(policy));
    }

    #[test]
    fn ensure_policy_registered_skips_pkexec_when_already_registered() {
        let called = Cell::new(false);
        let readiness = PolkitReadiness {
            pkcheck_installed: true,
            policy_registered: true,
            bundled_policy: Some(PathBuf::from("/tmp/bundled.policy")),
        };
        let outcome = ensure_policy_registered_with(Host::Linux, &readiness, |_, _| {
            called.set(true);
            Ok(())
        });
        assert_eq!(outcome, PolicyRegisterOutcome::AlreadyRegistered);
        assert!(!called.get());
    }

    #[test]
    fn ensure_policy_registered_installs_bundled_policy_to_usr_local() {
        let readiness = PolkitReadiness {
            pkcheck_installed: true,
            policy_registered: false,
            bundled_policy: Some(PathBuf::from("/opt/app/bundled.policy")),
        };
        let mut seen_src = None;
        let mut seen_dst = None;
        let outcome = ensure_policy_registered_with(Host::Linux, &readiness, |src, dst| {
            seen_src = Some(src.to_path_buf());
            seen_dst = Some(dst.to_path_buf());
            Ok(())
        });
        assert_eq!(outcome, PolicyRegisterOutcome::Registered);
        assert_eq!(seen_src, Some(PathBuf::from("/opt/app/bundled.policy")));
        assert_eq!(seen_dst, Some(target_policy_path()));
    }

    #[test]
    fn ensure_policy_registered_reports_cancellation_and_failure() {
        let readiness = PolkitReadiness {
            pkcheck_installed: true,
            policy_registered: false,
            bundled_policy: Some(PathBuf::from("/opt/app/bundled.policy")),
        };
        let cancelled = ensure_policy_registered_with(Host::Linux, &readiness, |_, _| {
            Err(PolicyExecError::Cancelled)
        });
        assert!(matches!(cancelled, PolicyRegisterOutcome::Cancelled(_)));
        assert!(!cancelled.is_ok());

        let failed = ensure_policy_registered_with(Host::Linux, &readiness, |_, _| {
            Err(PolicyExecError::Failed("permission denied".to_string()))
        });
        assert_eq!(
            failed,
            PolicyRegisterOutcome::Failed("permission denied".to_string())
        );
    }

    #[test]
    fn ensure_policy_registered_refuses_missing_prerequisites_without_invoking_pkexec() {
        let called = Cell::new(false);

        let no_pkcheck = PolkitReadiness {
            pkcheck_installed: false,
            policy_registered: false,
            bundled_policy: Some(PathBuf::from("/opt/app/bundled.policy")),
        };
        assert!(matches!(
            ensure_policy_registered_with(Host::Linux, &no_pkcheck, |_, _| {
                called.set(true);
                Ok(())
            }),
            PolicyRegisterOutcome::Failed(_)
        ));

        let no_bundled = PolkitReadiness {
            pkcheck_installed: true,
            policy_registered: false,
            bundled_policy: None,
        };
        assert!(matches!(
            ensure_policy_registered_with(Host::Linux, &no_bundled, |_, _| {
                called.set(true);
                Ok(())
            }),
            PolicyRegisterOutcome::Failed(_)
        ));

        let macos = ensure_policy_registered_with(Host::MacOs, &no_bundled, |_, _| {
            called.set(true);
            Ok(())
        });
        assert!(matches!(macos, PolicyRegisterOutcome::Failed(_)));
        assert!(!called.get());
    }
}
