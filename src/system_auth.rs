//! Cross-platform **System Auth** readiness boundary for **Quick Unlock** (ADR 0025, ADR 0043).
//!
//! Unifies Linux Polkit readiness (`pkcheck` + `.policy` registration) and macOS
//! `LocalAuthentication` readiness (`"macos_quick_unlock"` daemon capability +
//! interactive desktop session) behind a single testable seam shared by Settings,
//! Dependency Check, and Diagnose.

use crate::MockState;
use crate::host::Host;
use crate::polkit::{
    PolkitReadiness, PolkitState, mock_readiness as mock_polkit_readiness,
    probe_readiness as probe_polkit_readiness,
};

/// Daemon Capability required for macOS **Quick Unlock** (ADR 0043).
pub(crate) const CAPABILITY_MACOS_QUICK_UNLOCK: &str = "macos_quick_unlock";

/// Default explanation when macOS `LocalAuthentication` is unavailable in the current session.
pub(crate) const DEFAULT_MACOS_UNAVAILABLE_REASON: &str =
    "Touch ID / macOS password authentication is unavailable in this session.";

/// Default explanation when macOS Quick Unlock requires a newer or restarted daemon.
pub(crate) const MACOS_DAEMON_UPGRADE_REQUIRED_REASON: &str = "Restart or upgrade the omawarden daemon to enable macOS Quick Unlock (missing macos_quick_unlock capability).";

/// Classified cross-platform host **System Auth** readiness state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum SystemAuthState {
    /// Host system authentication is ready for **Quick Unlock**.
    Ready,
    /// Linux host where `pkcheck` is not installed.
    PkcheckMissing,
    /// Linux host where `pkcheck` is installed but the Polkit policy is unregistered.
    PolicyMissing {
        /// Whether a bundled `.policy` file is available for one-click registration.
        can_register: bool,
    },
    /// macOS host connected to a daemon that does not advertise `"macos_quick_unlock"`.
    DaemonUpgradeRequired,
    /// macOS host where `LocalAuthentication` cannot prompt in the current session
    /// (for example, a non-interactive SSH/background session or no device passcode).
    Unavailable {
        /// Concise diagnostic reason suitable for Settings and Diagnose.
        reason: String,
    },
    /// Host platform does not support **Quick Unlock**.
    Unsupported,
}

impl SystemAuthState {
    /// Returns the human-readable blocking reason for non-ready macOS states.
    pub(crate) fn macos_blocking_reason(&self) -> Option<String> {
        match self {
            Self::DaemonUpgradeRequired => Some(MACOS_DAEMON_UPGRADE_REQUIRED_REASON.to_string()),
            Self::Unavailable { reason } => Some(reason.clone()),
            _ => None,
        }
    }
}

/// Snapshot of macOS **System Auth** readiness inputs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MacOsSystemAuthProbe {
    /// Whether the connected daemon advertises `"macos_quick_unlock"`.
    pub daemon_capable: bool,
    /// Whether macOS `LocalAuthentication` (`DeviceOwnerAuthentication`) is available.
    pub local_auth_available: bool,
    /// Optional reason when `local_auth_available` is `false`.
    pub unavailable_reason: Option<String>,
}

/// Cross-platform snapshot of host **System Auth** readiness.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SystemAuthReadiness {
    /// Linux Polkit probe inputs.
    pub polkit: PolkitReadiness,
    /// macOS `LocalAuthentication` probe inputs.
    pub macos: MacOsSystemAuthProbe,
}

impl SystemAuthReadiness {
    /// Classifies `Host × SystemAuthReadiness` into a single canonical state.
    pub(crate) fn classify(&self, host: Host) -> SystemAuthState {
        match host {
            Host::Linux => match self.polkit.classify(Host::Linux) {
                PolkitState::Ready => SystemAuthState::Ready,
                PolkitState::PkcheckMissing => SystemAuthState::PkcheckMissing,
                PolkitState::PolicyMissing { can_register } => {
                    SystemAuthState::PolicyMissing { can_register }
                }
                PolkitState::Unsupported => SystemAuthState::Unsupported,
            },
            Host::MacOs => {
                if !self.macos.daemon_capable {
                    SystemAuthState::DaemonUpgradeRequired
                } else if self.macos.local_auth_available {
                    SystemAuthState::Ready
                } else {
                    SystemAuthState::Unavailable {
                        reason: self
                            .macos
                            .unavailable_reason
                            .clone()
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or_else(|| DEFAULT_MACOS_UNAVAILABLE_REASON.to_string()),
                    }
                }
            }
        }
    }
}

/// Evaluates fail-closed macOS daemon capability readiness from a capabilities snapshot.
///
/// Only returns `true` when a daemon answered `ping` (`known == true`) AND explicitly
/// advertises `"macos_quick_unlock"` (ADR 0037, ADR 0043).
pub(crate) fn daemon_supports_macos_quick_unlock(
    caps: &crate::daemon_source::DaemonCapabilitiesView,
) -> bool {
    caps.known
        && caps
            .capabilities
            .iter()
            .any(|cap| cap == CAPABILITY_MACOS_QUICK_UNLOCK)
}

/// Passively probes macOS **System Auth** readiness on the live host.
fn probe_macos_in_process() -> MacOsSystemAuthProbe {
    let caps = crate::daemon_source::current_capabilities();
    let daemon_capable = daemon_supports_macos_quick_unlock(&caps);
    let provider = omawarden::system_auth::resolve_default_provider();
    MacOsSystemAuthProbe {
        daemon_capable,
        local_auth_available: provider.is_available(),
        unavailable_reason: provider.unavailable_reason(),
    }
}

/// Passively probes cross-platform **System Auth** readiness for `host`.
pub(crate) fn probe_readiness(host: Host) -> SystemAuthReadiness {
    #[cfg(test)]
    if let Some(readiness) = test_seam::run(host) {
        return readiness;
    }
    match host {
        Host::Linux => SystemAuthReadiness {
            polkit: probe_polkit_readiness(Host::Linux),
            macos: MacOsSystemAuthProbe {
                daemon_capable: false,
                local_auth_available: false,
                unavailable_reason: None,
            },
        },
        Host::MacOs => SystemAuthReadiness {
            polkit: PolkitReadiness {
                pkcheck_installed: false,
                policy_registered: false,
                bundled_policy: None,
            },
            macos: probe_macos_in_process(),
        },
    }
}

/// Thread-local override for [`probe_readiness`], compiled only in unit tests.
///
/// Mirrors `crate::polkit::test_seam` and `crate::daemon::test_seam` so
/// `SettingsEngine::update` unit tests exercise the real `InProcess` path on
/// both Linux and macOS without touching live LocalAuthentication or daemon state.
#[cfg(test)]
pub(crate) mod test_seam {
    use std::cell::RefCell;
    use std::rc::Rc;

    use super::{Host, SystemAuthReadiness};

    thread_local! {
        static SEAM: RefCell<Option<Rc<dyn Fn(Host) -> SystemAuthReadiness>>> = RefCell::new(None);
    }

    /// Installs `f` as the system-auth readiness probe for the duration of the test.
    pub(crate) fn set<F>(f: F) -> SeamGuard
    where
        F: Fn(Host) -> SystemAuthReadiness + 'static,
    {
        SEAM.with(|seam| *seam.borrow_mut() = Some(Rc::new(f)));
        SeamGuard
    }

    /// Returns `Some(readiness)` when an override is installed on this thread.
    pub(crate) fn run(host: Host) -> Option<SystemAuthReadiness> {
        SEAM.with(|seam| seam.borrow().as_ref().map(|f| f(host)))
    }

    /// Drops the installed override.
    pub(crate) struct SeamGuard;

    impl Drop for SeamGuard {
        fn drop(&mut self) {
            SEAM.with(|seam| *seam.borrow_mut() = None);
        }
    }
}

/// Derives mock [`SystemAuthReadiness`] from [`MockState`].
pub(crate) fn mock_readiness(state: &MockState) -> SystemAuthReadiness {
    let daemon_capable = state.capabilities.as_ref().map_or(true, |caps| {
        caps.iter().any(|c| c == CAPABILITY_MACOS_QUICK_UNLOCK)
    });
    SystemAuthReadiness {
        polkit: mock_polkit_readiness(state),
        macos: MacOsSystemAuthProbe {
            daemon_capable,
            local_auth_available: state.macos_system_auth_available.unwrap_or(true),
            unavailable_reason: state.macos_system_auth_reason.clone(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn empty_macos() -> MacOsSystemAuthProbe {
        MacOsSystemAuthProbe {
            daemon_capable: false,
            local_auth_available: false,
            unavailable_reason: None,
        }
    }

    fn empty_polkit() -> PolkitReadiness {
        PolkitReadiness {
            pkcheck_installed: false,
            policy_registered: false,
            bundled_policy: None,
        }
    }

    #[test]
    fn classify_preserves_all_linux_polkit_states() {
        let ready = SystemAuthReadiness {
            polkit: PolkitReadiness {
                pkcheck_installed: true,
                policy_registered: true,
                bundled_policy: None,
            },
            macos: empty_macos(),
        };
        assert_eq!(ready.classify(Host::Linux), SystemAuthState::Ready);

        let missing_pkcheck = SystemAuthReadiness {
            polkit: empty_polkit(),
            macos: empty_macos(),
        };
        assert_eq!(
            missing_pkcheck.classify(Host::Linux),
            SystemAuthState::PkcheckMissing
        );

        let missing_policy = SystemAuthReadiness {
            polkit: PolkitReadiness {
                pkcheck_installed: true,
                policy_registered: false,
                bundled_policy: Some(PathBuf::from("/tmp/test.policy")),
            },
            macos: empty_macos(),
        };
        assert_eq!(
            missing_policy.classify(Host::Linux),
            SystemAuthState::PolicyMissing { can_register: true }
        );
    }

    #[test]
    fn classify_covers_all_macos_system_auth_states() {
        let ready = SystemAuthReadiness {
            polkit: empty_polkit(),
            macos: MacOsSystemAuthProbe {
                daemon_capable: true,
                local_auth_available: true,
                unavailable_reason: None,
            },
        };
        assert_eq!(ready.classify(Host::MacOs), SystemAuthState::Ready);

        let upgrade = SystemAuthReadiness {
            polkit: empty_polkit(),
            macos: MacOsSystemAuthProbe {
                daemon_capable: false,
                local_auth_available: true,
                unavailable_reason: None,
            },
        };
        assert_eq!(
            upgrade.classify(Host::MacOs),
            SystemAuthState::DaemonUpgradeRequired
        );

        let unavailable = SystemAuthReadiness {
            polkit: empty_polkit(),
            macos: MacOsSystemAuthProbe {
                daemon_capable: true,
                local_auth_available: false,
                unavailable_reason: Some("Non-interactive SSH session".to_string()),
            },
        };
        assert_eq!(
            unavailable.classify(Host::MacOs),
            SystemAuthState::Unavailable {
                reason: "Non-interactive SSH session".to_string(),
            }
        );

        let unavailable_default = SystemAuthReadiness {
            polkit: empty_polkit(),
            macos: MacOsSystemAuthProbe {
                daemon_capable: true,
                local_auth_available: false,
                unavailable_reason: Some("   ".to_string()),
            },
        };
        assert_eq!(
            unavailable_default.classify(Host::MacOs),
            SystemAuthState::Unavailable {
                reason: DEFAULT_MACOS_UNAVAILABLE_REASON.to_string(),
            }
        );
    }

    #[test]
    fn daemon_capability_check_fails_closed_when_daemon_is_unknown() {
        let unknown = crate::daemon_source::DaemonCapabilitiesView {
            known: false,
            protocol_version: None,
            schema_version: None,
            capabilities: Vec::new(),
            missing_capabilities: Vec::new(),
        };
        assert!(
            !daemon_supports_macos_quick_unlock(&unknown),
            "unknown daemon must fail closed"
        );

        let stale = crate::daemon_source::DaemonCapabilitiesView {
            known: true,
            protocol_version: Some(1),
            schema_version: Some(3),
            capabilities: vec!["vault_get".to_string()],
            missing_capabilities: vec![CAPABILITY_MACOS_QUICK_UNLOCK.to_string()],
        };
        assert!(!daemon_supports_macos_quick_unlock(&stale));

        let capable = crate::daemon_source::DaemonCapabilitiesView {
            known: true,
            protocol_version: Some(1),
            schema_version: Some(3),
            capabilities: vec![CAPABILITY_MACOS_QUICK_UNLOCK.to_string()],
            missing_capabilities: Vec::new(),
        };
        assert!(daemon_supports_macos_quick_unlock(&capable));
    }

    #[test]
    fn mock_readiness_reflects_capabilities_and_macos_availability() {
        let mut state = MockState {
            host: Host::MacOs,
            ..Default::default()
        };
        assert_eq!(
            mock_readiness(&state).classify(Host::MacOs),
            SystemAuthState::Ready
        );

        state.capabilities = Some(vec!["vault_get".to_string()]);
        assert_eq!(
            mock_readiness(&state).classify(Host::MacOs),
            SystemAuthState::DaemonUpgradeRequired
        );

        state.capabilities = Some(vec![CAPABILITY_MACOS_QUICK_UNLOCK.to_string()]);
        state.macos_system_auth_available = Some(false);
        state.macos_system_auth_reason = Some("Background session (LAError -1004)".to_string());
        assert_eq!(
            mock_readiness(&state).classify(Host::MacOs),
            SystemAuthState::Unavailable {
                reason: "Background session (LAError -1004)".to_string(),
            }
        );
    }
}
