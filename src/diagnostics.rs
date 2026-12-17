//! Diagnostics: dependency checks, system health, update checks, and the log
//! ring.
//!
//! [`DiagnosticsEngine`] is the seam. [`InProcess`] calls the linked engine and
//! the daemon socket; [`Mock`] serves the headless UI tests from the
//! process-wide mock state. `engine::diagnostics()` picks one adapter per call,
//! so the bridge methods never fork on mock mode.

use std::collections::VecDeque;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};

use nsh_core::prelude::{HttpRequest, fetch};
use omawarden::health::check_system_health;
use omawarden::logging::sanitize_log_message;
use serde_json::{Value, json};

use crate::host::Host;
use crate::polkit::{POLKIT_UNSUPPORTED_MACOS_REASON, PolkitReadiness, PolkitState};
use crate::system_auth::{SystemAuthReadiness, SystemAuthState};
use crate::{
    DependencyStatusView, HealthCheckView, HealthSnapshotView, KeychainReadinessStateView,
    KeychainReadinessView, PackageStatusView, ReleaseNotesView, UpdateStatusView, daemon,
    load_config, sanitize_server_url, with_mock,
};

const OMARCHY_INSTALL_TERMINAL: &str = "omarchy-launch-floating-terminal-with-presentation";
const INSTALL_TERMINALS: &[&str] = &[
    OMARCHY_INSTALL_TERMINAL,
    "alacritty",
    "foot",
    "kitty",
    "ghostty",
];

/// The diagnostics capabilities the bridge exposes.
pub(crate) trait DiagnosticsEngine {
    /// Re-checks the required and optional system packages.
    fn dependencies(&self) -> DependencyStatusView;

    /// Whether this host has a usable package manager and terminal launcher.
    fn installer_available(&self) -> bool;

    /// Returns true when the installer's launch request has been dispatched.
    fn install_missing(&self, packages: Vec<String>) -> bool;

    /// Runs the system health checks.
    fn health(&self) -> HealthSnapshotView;

    /// Checks the release feed for a newer version.
    fn updates(&self, force: bool) -> Pin<Box<dyn Future<Output = UpdateStatusView>>>;
}

/// The real adapter: the linked engine plus the daemon socket.
pub(crate) struct InProcess;

impl DiagnosticsEngine for InProcess {
    fn dependencies(&self) -> DependencyStatusView {
        real_dependencies()
    }

    fn installer_available(&self) -> bool {
        install_terminals(Host::current()).next().is_some()
    }

    fn install_missing(&self, packages: Vec<String>) -> bool {
        let packages = sanitize_packages(packages);
        if packages.is_empty() {
            return false;
        }
        let command = ["sudo", "pacman", "-S", "--noconfirm", "--"]
            .into_iter()
            .chain(packages.iter().map(String::as_str))
            .collect::<Vec<_>>();
        for (terminal, path) in install_terminals(Host::current()) {
            // Keep the terminal running after dispatch. async-process reaps
            // detached children on exit without a waiter per installer.
            let mut process = async_process::Command::new(path);
            if terminal == OMARCHY_INSTALL_TERMINAL {
                // Omarchy's presentation helper takes a shell command.
                process.arg(command.join(" "));
            } else {
                process.arg("-e").args(&command);
            }
            if process.stdin(Stdio::null()).spawn().is_ok() {
                return true;
            }
        }
        false
    }

    fn health(&self) -> HealthSnapshotView {
        real_health()
    }

    fn updates(&self, force: bool) -> Pin<Box<dyn Future<Output = UpdateStatusView>>> {
        Box::pin(real_updates(force))
    }
}

/// The mock adapter: the process-wide mock state.
pub(crate) struct Mock;

impl DiagnosticsEngine for Mock {
    fn dependencies(&self) -> DependencyStatusView {
        with_mock(|state| mock_dependencies(state))
    }

    fn installer_available(&self) -> bool {
        with_mock(|state| mock_installer_available(state))
    }

    fn install_missing(&self, packages: Vec<String>) -> bool {
        self.installer_available() && !sanitize_packages(packages).is_empty()
    }

    fn health(&self) -> HealthSnapshotView {
        with_mock(|state| {
            let keychain_readiness = crate::keychain::mock_readiness(state);
            let system_auth = crate::system_auth::mock_readiness(state);
            mock_health(
                state.host,
                &state.settings.server_url,
                &keychain_readiness,
                &system_auth,
            )
        })
    }

    fn updates(&self, _force: bool) -> Pin<Box<dyn Future<Output = UpdateStatusView>>> {
        let status = with_mock(|state| mock_updates(state.update_available));
        Box::pin(std::future::ready(status))
    }
}

/// Keeps package names safe for the Omarchy presentation helper's shell command.
fn sanitize_packages(packages: Vec<String>) -> Vec<String> {
    packages
        .into_iter()
        .filter(|package| {
            !package.is_empty()
                && !package.starts_with(['-', '.'])
                && package
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '+'))
        })
        .collect()
}

/// Whether this host offers a package-install action.
///
/// The action drives the Arch/Omarchy package manager in a terminal. macOS has
/// no equivalent the app may run, so it is refused rather than opening a
/// terminal that cannot work, and the interface hides the button.
fn install_offered(host: Host) -> bool {
    match host {
        Host::Linux => true,
        Host::MacOs => false,
    }
}

fn install_terminals(host: Host) -> impl Iterator<Item = (&'static str, PathBuf)> {
    let candidates = if install_offered(host)
        && which::which("pacman").is_ok()
        && which::which("sudo").is_ok()
    {
        INSTALL_TERMINALS
    } else {
        &[]
    };
    candidates.iter().copied().filter_map(|name| {
        let path = which::which(name).ok()?;
        // Mirror the current Omarchy wrapper. Its exec chain can fail after
        // spawn has already reported success.
        if name == OMARCHY_INSTALL_TERMINAL
            && ["setsid", "uwsm-app", "xdg-terminal-exec", "bash"]
                .iter()
                .any(|cmd| which::which(cmd).is_err())
        {
            return None;
        }
        Some((name, path))
    })
}

fn mock_installer_available(state: &crate::MockState) -> bool {
    install_offered(state.host) && state.package_installer_available
}

/// Checks one package.
fn package_status(
    binary: &str,
    name: &str,
    description: &str,
    required: bool,
) -> PackageStatusView {
    let installed_path = which::which(binary).ok();
    let installed = installed_path.is_some();
    let version = installed_path.and_then(|path| {
        Command::new(path)
            .arg("--version")
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
            .ok()
            .and_then(|output| String::from_utf8(output.stdout).ok())
            .map(|text| text.lines().next().unwrap_or_default().trim().to_string())
            .filter(|text| !text.is_empty())
    });
    PackageStatusView {
        name: name.to_string(),
        description: description.to_string(),
        required,
        installed,
        version,
        unsupported: None,
        policy_missing: false,
        status_note: None,
        can_register_policy: false,
    }
}

/// Package names eligible for the package-manager installer.
///
/// Excludes packages that are already installed, unsupported on this host, or
/// installed as a binary but awaiting policy registration (where reinstalling
/// `polkit` would be a no-op).
fn missing_package_names(packages: &[PackageStatusView]) -> Vec<String> {
    packages
        .iter()
        .filter(|package| {
            !package.installed && package.unsupported.is_none() && !package.policy_missing
        })
        .map(|package| package.name.clone())
        .collect()
}

/// The real dependency check.
fn real_dependencies() -> DependencyStatusView {
    let host = Host::current();
    let daemon_source = crate::daemon_source::view();
    let polkit = crate::polkit::probe_readiness(host);
    let keychain_readiness = crate::keychain::probe_readiness(host);
    let packages = dependency_rows(
        host,
        &PackageStatusView {
            name: "omawarden".to_string(),
            description: "Omawarden daemon".to_string(),
            required: true,
            installed: daemon_source.resolved_path.is_some(),
            version: daemon_source.resolved_version.clone(),
            unsupported: None,
            policy_missing: false,
            status_note: None,
            can_register_policy: false,
        },
        &polkit,
        &package_status,
    );
    let missing_packages = missing_package_names(&packages);
    let missing_required: Vec<String> = packages
        .iter()
        .filter(|package| package.required && !package.installed)
        .map(|package| package.name.clone())
        .collect();
    DependencyStatusView {
        all_required_installed: missing_required.is_empty(),
        install_available: InProcess.installer_available(),
        packages,
        missing_packages,
        missing_required,
        daemon_source,
        keychain_readiness,
    }
}

/// The dependency rows this host actually needs.
///
/// macOS uses native frameworks (`Security.framework`, pasteboard) and does not
/// support Linux-only packages (`secret-tool`, `wl-copy`, `libfido2`, `polkit`),
/// so macOS lists only the Omawarden daemon here alongside the macOS Keychain
/// Readiness card. Linux lists the daemon plus required and optional packages.
fn dependency_rows(
    host: Host,
    daemon: &PackageStatusView,
    polkit: &PolkitReadiness,
    probe: &dyn Fn(&str, &str, &str, bool) -> PackageStatusView,
) -> Vec<PackageStatusView> {
    let mut rows = vec![daemon.clone()];
    if host != Host::Linux {
        return rows;
    }

    rows.push(probe(
        "secret-tool",
        "libsecret",
        "Secret Service keyring bridge",
        true,
    ));
    rows.push(probe("wl-copy", "wl-clipboard", "Wayland clipboard", true));
    rows.push(probe(
        "fido2-token",
        "libfido2",
        "FIDO2 security keys (optional)",
        false,
    ));

    let mut polkit_row = probe(
        "pkcheck",
        "polkit",
        "Polkit system authentication for Quick Unlock (optional)",
        false,
    );
    match polkit.classify(host) {
        PolkitState::Unsupported => {
            polkit_row.installed = false;
            polkit_row.version = None;
            polkit_row.unsupported = Some(POLKIT_UNSUPPORTED_MACOS_REASON.to_string());
            polkit_row.policy_missing = false;
            polkit_row.status_note = None;
            polkit_row.can_register_policy = false;
        }
        PolkitState::PkcheckMissing => {
            polkit_row.installed = false;
            polkit_row.version = None;
            polkit_row.policy_missing = false;
            polkit_row.status_note = None;
            polkit_row.can_register_policy = false;
        }
        PolkitState::Ready => {
            polkit_row.installed = true;
            polkit_row.policy_missing = false;
            polkit_row.status_note = None;
            polkit_row.can_register_policy = false;
        }
        PolkitState::PolicyMissing { can_register } => {
            polkit_row.installed = false;
            polkit_row.policy_missing = true;
            polkit_row.can_register_policy = can_register;
            polkit_row.status_note = Some(if can_register {
                "Polkit is installed, but the Quick Unlock policy is not registered yet. Register the bundled policy below."
                    .to_string()
            } else {
                "Polkit is installed, but the Quick Unlock policy is not registered. Install omawarden-bin or register the policy manually."
                    .to_string()
            });
        }
    }
    rows.push(polkit_row);
    rows
}

/// The mock dependency check.
fn mock_dependencies(state: &crate::MockState) -> DependencyStatusView {
    let missing = &state.dependencies_missing;
    let daemon_missing = missing.iter().any(|entry| entry == "omawarden");
    let daemon_source = crate::daemon_source::mock_view(&state.daemon_source, daemon_missing);
    let daemon = PackageStatusView {
        name: "omawarden".to_string(),
        description: "Omawarden daemon".to_string(),
        required: true,
        installed: !daemon_missing,
        version: Some("mock".to_string()),
        unsupported: None,
        policy_missing: false,
        status_note: None,
        can_register_policy: false,
    };
    let packages = dependency_rows(
        state.host,
        &daemon,
        &crate::polkit::mock_readiness(state),
        &|_binary, name, description, required| PackageStatusView {
            name: name.to_string(),
            description: description.to_string(),
            required,
            installed: !missing.iter().any(|entry| entry == name),
            version: Some("mock".to_string()),
            unsupported: None,
            policy_missing: false,
            status_note: None,
            can_register_policy: false,
        },
    );
    let missing_packages = missing_package_names(&packages);
    let missing_required: Vec<String> = packages
        .iter()
        .filter(|package| package.required && !package.installed)
        .map(|package| package.name.clone())
        .collect();
    DependencyStatusView {
        all_required_installed: missing_required.is_empty(),
        install_available: mock_installer_available(state),
        packages,
        missing_packages,
        missing_required,
        daemon_source,
        keychain_readiness: crate::keychain::mock_readiness(state),
    }
}

/// The real health snapshot.
fn real_health() -> HealthSnapshotView {
    let host = Host::current();
    let config = load_config();
    let status = check_system_health(&config.server_url);
    let keychain_readiness = crate::keychain::probe_readiness(host);
    let system_auth_readiness = crate::system_auth::probe_readiness(host);
    let keyring_ok = keyring_health_ok(host, status.keyring_available, &keychain_readiness);
    let memory_locked = daemon(json!({ "action": "ping", "touch": false }))
        .and_then(|value| value.get("memory_locked").and_then(|value| value.as_bool()))
        .unwrap_or(false);
    let mut checks = vec![
        HealthCheckView {
            name: "Engine Installed".to_string(),
            ok: status.installed,
            detail: status
                .version
                .clone()
                .unwrap_or_else(|| "unknown".to_string()),
        },
        HealthCheckView {
            name: "Server Reachable".to_string(),
            ok: status.server_reachable,
            detail: sanitize_server_url(&status.server_url),
        },
    ];
    checks.extend(provider_rows(
        host,
        status.keyring_available,
        status.clipboard_available,
        &keychain_readiness,
        &system_auth_readiness,
    ));
    checks.push(HealthCheckView {
        name: "Memory Locked".to_string(),
        ok: memory_locked,
        detail: if memory_locked {
            "mlock is active".to_string()
        } else {
            "mlock is not active".to_string()
        },
    });
    HealthSnapshotView {
        engine_installed: status.installed,
        engine_version: status.version.unwrap_or_default(),
        server_reachable: status.server_reachable,
        keyring_available: keyring_ok,
        clipboard_available: status.clipboard_available,
        memory_locked,
        checks,
        error: status.error,
    }
}

/// Whether the host keyring is healthy for Settings → Diagnose.
///
/// Linux reports the engine's `keyring_available` verbatim. macOS combines
/// `Security.framework` availability with live `Keychain Readiness`.
fn keyring_health_ok(
    host: Host,
    keyring_available: bool,
    keychain_readiness: &KeychainReadinessView,
) -> bool {
    match host {
        Host::Linux => keyring_available,
        Host::MacOs => {
            keyring_available && keychain_readiness.state == KeychainReadinessStateView::Ready
        }
    }
}

/// Formats the macOS Keychain health row from live `Keychain Readiness`.
///
/// Matches `readiness.state` first because on real macOS `is_available()` is
/// derived from `probe_readiness().is_ready()`, which is `false` whenever the
/// Keychain is `Locked` or `InteractionNotAllowed`.
fn macos_keychain_health_row(
    keyring_available: bool,
    readiness: &KeychainReadinessView,
) -> HealthCheckView {
    match readiness.state {
        KeychainReadinessStateView::Ready => {
            if keyring_available {
                HealthCheckView {
                    name: "macOS Keychain".to_string(),
                    ok: true,
                    detail: format!("Ready — {}", readiness.detail),
                }
            } else {
                HealthCheckView {
                    name: "macOS Keychain".to_string(),
                    ok: false,
                    detail: "Security.framework did not answer".to_string(),
                }
            }
        }
        KeychainReadinessStateView::Locked => HealthCheckView {
            name: "macOS Keychain".to_string(),
            ok: false,
            detail: format!(
                "Locked — {}",
                crate::keychain::format_readiness_detail_with_os_status(readiness)
            ),
        },
        KeychainReadinessStateView::InteractionNotAllowed => HealthCheckView {
            name: "macOS Keychain".to_string(),
            ok: false,
            detail: format!(
                "Interaction not allowed — {}",
                crate::keychain::format_readiness_detail_with_os_status(readiness)
            ),
        },
        KeychainReadinessStateView::Unsupported => HealthCheckView {
            name: "macOS Keychain".to_string(),
            ok: false,
            detail: if keyring_available {
                readiness.detail.clone()
            } else {
                "Security.framework did not answer".to_string()
            },
        },
    }
}

/// The **System Auth (Quick Unlock)** diagnostic row for Settings → Diagnose.
fn system_auth_health_row(host: Host, readiness: &SystemAuthReadiness) -> HealthCheckView {
    let (ok, detail) = match (host, readiness.classify(host)) {
        (Host::Linux, SystemAuthState::Ready) => {
            (true, "Polkit (pkcheck) and policy are ready".to_string())
        }
        (Host::Linux, SystemAuthState::PkcheckMissing) => (false, "pkcheck is missing".to_string()),
        (Host::Linux, SystemAuthState::PolicyMissing { .. }) => {
            (false, "Polkit policy is not registered".to_string())
        }
        (Host::MacOs, SystemAuthState::Ready) => {
            (true, "Touch ID / macOS Password is ready".to_string())
        }
        (
            Host::MacOs,
            state @ (SystemAuthState::DaemonUpgradeRequired | SystemAuthState::Unavailable { .. }),
        ) => (
            false,
            state
                .macos_blocking_reason()
                .unwrap_or_else(|| "System authentication is unavailable".to_string()),
        ),
        _ => (false, "System authentication is unsupported".to_string()),
    };
    HealthCheckView {
        name: "System Auth (Quick Unlock)".to_string(),
        ok,
        detail,
    }
}

/// The keyring, clipboard, and system-auth rows, named for what this host really uses.
///
/// On Linux, the `ok` flags are the engine's values verbatim. On macOS, the
/// keyring row surfaces live `Keychain Readiness` (`ready`, `locked`,
/// `interactionNotAllowed`) with its `OSStatus` and actionable detail.
fn provider_rows(
    host: Host,
    keyring_available: bool,
    clipboard_available: bool,
    keychain_readiness: &KeychainReadinessView,
    system_auth_readiness: &SystemAuthReadiness,
) -> Vec<HealthCheckView> {
    let keyring_row = match host {
        Host::Linux => HealthCheckView {
            name: "Secret Service Keyring".to_string(),
            ok: keyring_available,
            detail: if keyring_available {
                "secret-tool is available"
            } else {
                "secret-tool is missing"
            }
            .to_string(),
        },
        Host::MacOs => macos_keychain_health_row(keyring_available, keychain_readiness),
    };
    let (clipboard_name, clipboard_present, clipboard_missing) = match host {
        Host::Linux => (
            "Wayland Clipboard",
            "wl-copy is available",
            "wl-copy is missing",
        ),
        Host::MacOs => (
            "Clipboard",
            "the pasteboard is available",
            "the pasteboard is unavailable",
        ),
    };
    vec![
        keyring_row,
        HealthCheckView {
            name: clipboard_name.to_string(),
            ok: clipboard_available,
            detail: if clipboard_available {
                clipboard_present
            } else {
                clipboard_missing
            }
            .to_string(),
        },
        system_auth_health_row(host, system_auth_readiness),
    ]
}

/// The mock health snapshot.
pub(crate) fn mock_health(
    host: Host,
    server_url: &str,
    keychain_readiness: &KeychainReadinessView,
    system_auth_readiness: &SystemAuthReadiness,
) -> HealthSnapshotView {
    let keyring_ok = keyring_health_ok(host, true, keychain_readiness);
    let mut checks = vec![
        HealthCheckView {
            name: "Engine Installed".to_string(),
            ok: true,
            detail: "omawarden engine is available".to_string(),
        },
        HealthCheckView {
            name: "Server Reachable".to_string(),
            ok: true,
            detail: sanitize_server_url(server_url),
        },
    ];
    checks.extend(provider_rows(
        host,
        true,
        true,
        keychain_readiness,
        system_auth_readiness,
    ));
    checks.push(HealthCheckView {
        name: "Memory Locked".to_string(),
        ok: true,
        detail: "mlock is active".to_string(),
    });
    HealthSnapshotView {
        engine_installed: true,
        engine_version: env!("CARGO_PKG_VERSION").to_string(),
        server_reachable: true,
        keyring_available: keyring_ok,
        clipboard_available: true,
        memory_locked: true,
        checks,
        error: None,
    }
}

const RELEASES_LATEST_URL: &str =
    "https://api.github.com/repos/omawarden/omawarden-app/releases/latest";

/// The real update check, using NSH's native `fetch` on the platform network stack.
async fn real_updates(force: bool) -> UpdateStatusView {
    let _ = force;
    let request =
        HttpRequest::get(RELEASES_LATEST_URL).header("Accept", "application/vnd.github+json");
    let fetched = match fetch(request).await {
        Ok(response) => parse_release_response(response.status(), &response.text(), None),
        Err(error) => parse_release_response(0, "", Some(&error.to_string())),
    };
    resolve_updates(env!("CARGO_PKG_VERSION").to_string(), fetched)
}

/// Turns a release fetch result into an [`UpdateStatusView`] and records the
/// outcome in the diagnostic log ring.
fn resolve_updates(
    current_version: String,
    fetched: Result<Option<Value>, String>,
) -> UpdateStatusView {
    match fetched {
        Ok(Some(release)) => {
            let tag = release
                .get("tag_name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim_start_matches(['v', 'V'])
                .to_string();
            if tag.is_empty() {
                push_log(
                    LogLevel::Warn,
                    "app:diagnostics",
                    "update check: the release response had no tag",
                );
                return UpdateStatusView {
                    checked: true,
                    available: false,
                    current_version,
                    latest_version: None,
                    release: None,
                    error: Some("No published release was found.".to_string()),
                };
            }
            let available = version_is_newer(&current_version, &tag);
            push_log(
                LogLevel::Info,
                "app:diagnostics",
                &format!(
                    "update check: current {current_version}, latest {tag}, available {available}"
                ),
            );
            let notes = ReleaseNotesView {
                version: tag.clone(),
                title: release
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Omawarden release")
                    .to_string(),
                notes: release
                    .get("body")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                url: release
                    .get("html_url")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                published_at: release
                    .get("published_at")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
            };
            UpdateStatusView {
                checked: true,
                available,
                current_version,
                latest_version: Some(tag),
                release: Some(notes),
                error: None,
            }
        }
        Ok(None) => {
            push_log(
                LogLevel::Info,
                "app:diagnostics",
                "update check: no published stable release yet",
            );
            UpdateStatusView {
                checked: true,
                available: false,
                current_version,
                latest_version: None,
                release: None,
                error: None,
            }
        }
        Err(error) => {
            push_log(
                LogLevel::Error,
                "app:diagnostics",
                &format!("update check failed: {error}"),
            );
            UpdateStatusView {
                checked: true,
                available: false,
                current_version,
                latest_version: None,
                release: None,
                error: Some(error),
            }
        }
    }
}

/// The mock update check.
fn mock_updates(update_available: bool) -> UpdateStatusView {
    let release = update_available.then(|| ReleaseNotesView {
        version: "0.6.0".to_string(),
        title: "Omawarden 0.6.0".to_string(),
        notes: "## What's new\n\n- Faster fuzzy search\n- Quick unlock improvements\n- SSH agent polish".to_string(),
        url: "https://github.com/omawarden/omawarden-app/releases/tag/v0.6.0".to_string(),
        published_at: "2026-10-01".to_string(),
    });
    UpdateStatusView {
        checked: true,
        available: update_available,
        current_version: env!("CARGO_PKG_VERSION").to_string(),
        latest_version: release.as_ref().map(|release| release.version.clone()),
        release,
        error: None,
    }
}

/// Log level for the app's in-process diagnostic ring.
/// Only three levels are exposed; the engine crate's `debug`/`trace` are not used.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LogLevel {
    Error,
    Warn,
    Info,
}

impl LogLevel {
    /// Returns the uppercase token used in log lines.
    fn as_token(&self) -> &'static str {
        match self {
            LogLevel::Error => "ERROR",
            LogLevel::Warn => "WARN",
            LogLevel::Info => "INFO",
        }
    }
}

/// How many lines the Log Viewer keeps. Oldest entries are dropped first.
pub(crate) const LOG_RING_CAPACITY: usize = 40;

/// A bounded, sanitized ring of recent app diagnostics.
static LOG_RING: OnceLock<Mutex<VecDeque<String>>> = OnceLock::new();

/// Empties the ring.
///
/// Tests take `crate::test_state::lock()`, which calls this so each one starts
/// from an empty ring instead of inheriting the lines the test before it left.
#[cfg(test)]
pub(crate) fn clear_log_ring() {
    let ring = LOG_RING.get_or_init(|| Mutex::new(VecDeque::new()));
    ring.lock()
        .unwrap_or_else(|error| error.into_inner())
        .clear();
}

static PRIVATE_IP_RE: OnceLock<regex::Regex> = OnceLock::new();
static LOCAL_PATH_RE: OnceLock<regex::Regex> = OnceLock::new();

/// Records a sanitized diagnostic line with level and source.
pub(crate) fn push_log(level: LogLevel, source: &str, message: &str) {
    let line = format_log_line(level, source, message);
    let ring = LOG_RING.get_or_init(|| Mutex::new(VecDeque::new()));
    if let Ok(mut guard) = ring.lock() {
        guard.push_back(line);
        while guard.len() > LOG_RING_CAPACITY {
            guard.pop_front();
        }
    }
}

/// Formats one Log Pipeline line: `[RFC3339] [LEVEL] [source] message`.
///
/// The app's sanitizer runs on top of the engine's: the engine redacts
/// tokens, passwords, secrets, codes and PEM keys, while the app also removes
/// private addresses and local paths, which must never reach a Diagnostic
/// Report.
pub(crate) fn format_log_line(level: LogLevel, source: &str, message: &str) -> String {
    format!(
        "[{}] [{}] [{}] {}",
        format_rfc3339_now(),
        level.as_token(),
        sanitize_source(source),
        sanitize_log_line(message),
    )
}

/// Keeps source labels to a single, parseable token.
fn sanitize_source(source: &str) -> String {
    source
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, ':' | '-' | '_' | '.') {
                character
            } else {
                '_'
            }
        })
        .collect()
}

/// Sanitizes a log message for the Log Viewer and the Diagnostic Report.
fn sanitize_log_line(message: &str) -> String {
    let secrets = sanitize_log_message(message);
    let no_ips = PRIVATE_IP_RE
        .get_or_init(|| {
            regex::Regex::new(
                r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b",
            )
            .unwrap()
        })
        .replace_all(&secrets, "<REDACTED IP>");
    LOCAL_PATH_RE
        .get_or_init(|| {
            regex::Regex::new(
                // `/Users` covers macOS home paths, but macOS's real temporary
                // directory is `/private/var/folders/…`, and a bundle's own
                // paths live under `/Applications`, `/Library` and `/Volumes`.
                // Without them a macOS path reaches the Log Viewer and the
                // Diagnostic Report intact.
                r#"(?:~/[^\s"'`]+|/(?:home|Users|private|Library|Applications|Volumes|root|tmp|var|run|mnt|media|srv|opt|usr|etc|lib|bin|sbin|proc|dev)/[^\s"'`]*)"#,
            )
            .unwrap()
        })
        .replace_all(&no_ips, "<REDACTED PATH>")
        .into_owned()
}

/// Returns the recent diagnostic lines, oldest first.
pub(crate) fn recent_logs() -> Vec<String> {
    LOG_RING
        .get()
        .and_then(|ring| {
            ring.lock()
                .ok()
                .map(|guard| guard.iter().cloned().collect())
        })
        .unwrap_or_default()
}

/// Formats the current UTC time as RFC3339 with millisecond precision.
fn format_rfc3339_now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// The process's resident set size in MiB.
pub(crate) fn process_rss_mb() -> f64 {
    process_rss_mb_for(Host::current())
}

/// The process's resident set size in MiB, read the way `host` provides it.
fn process_rss_mb_for(host: Host) -> f64 {
    match host {
        Host::Linux => rss_mb_from_proc(),
        Host::MacOs => rss_mb_from_ps(),
    }
}

/// Reads `/proc/self/statm`, where the second number is resident pages.
fn rss_mb_from_proc() -> f64 {
    let Ok(statm) = std::fs::read_to_string("/proc/self/statm") else {
        return 0.0;
    };
    let pages = rss_pages(&statm).unwrap_or(0);
    (pages.saturating_mul(4096) as f64) / (1024.0 * 1024.0)
}

/// Reads `ps -o rss= -p <pid>`, which reports KiB on macOS.
fn rss_mb_from_ps() -> f64 {
    let pid = std::process::id().to_string();
    let Ok(output) = Command::new("ps")
        .args(["-o", "rss=", "-p", &pid])
        .stdin(Stdio::null())
        .output()
    else {
        return 0.0;
    };
    if !output.status.success() {
        return 0.0;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let kib = parse_rss_kib(&text).unwrap_or(0);
    (kib as f64) / 1024.0
}

/// The resident pages in a `/proc/self/statm` line: total, then resident.
fn rss_pages(statm: &str) -> Option<u64> {
    statm.split_whitespace().nth(1)?.parse::<u64>().ok()
}

/// The KiB a `ps -o rss=` reading reports, or `None` when it is not a number.
fn parse_rss_kib(text: &str) -> Option<u64> {
    text.split_whitespace().next()?.parse::<u64>().ok()
}

/// Compares two dotted versions, ignoring a leading `v` and pre-release tags.
fn version_is_newer(current: &str, latest: &str) -> bool {
    fn parts(version: &str) -> Vec<u64> {
        version
            .trim()
            .trim_start_matches(['v', 'V'])
            .split(['-', '+'])
            .next()
            .unwrap_or_default()
            .split('.')
            .map(|part| part.parse::<u64>().unwrap_or(0))
            .collect()
    }
    let current = parts(current);
    let latest = parts(latest);
    let length = current.len().max(latest.len());
    for index in 0..length {
        let left = current.get(index).copied().unwrap_or(0);
        let right = latest.get(index).copied().unwrap_or(0);
        if right != left {
            return right > left;
        }
    }
    false
}

/// Interprets the HTTP status, response body, and optional transport error from
/// the GitHub Releases `/releases/latest` endpoint.
///
/// Returns `Ok(None)` when GitHub responds with HTTP 404, which is the normal
/// response for a public repository that has no published non-prerelease yet.
fn parse_release_response(
    status_code: u16,
    body: &str,
    transport_error: Option<&str>,
) -> Result<Option<Value>, String> {
    if let Some(error) = transport_error.map(str::trim).filter(|s| !s.is_empty()) {
        return Err(error.to_string());
    }
    match status_code {
        200 => serde_json::from_str::<Value>(body)
            .map(Some)
            .map_err(|error| format!("Could not read the release response: {error}")),
        404 => Ok(None),
        0 => Err("Could not reach GitHub to check for updates.".to_string()),
        status => {
            let api_message = serde_json::from_str::<Value>(body)
                .ok()
                .and_then(|json| {
                    json.get("message")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .filter(|msg| !msg.is_empty());
            Err(match api_message {
                Some(message) => format!("GitHub API returned HTTP {status}: {message}"),
                None => format!("GitHub API returned HTTP {status}"),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A probe that reports every binary as installed, so row composition can
    /// be asserted without touching the machine.
    fn all_installed(
        binary: &str,
        name: &str,
        description: &str,
        required: bool,
    ) -> PackageStatusView {
        PackageStatusView {
            name: name.to_string(),
            description: description.to_string(),
            required,
            installed: true,
            version: Some(binary.to_string()),
            unsupported: None,
            policy_missing: false,
            status_note: None,
            can_register_policy: false,
        }
    }

    fn polkit_ready() -> PolkitReadiness {
        PolkitReadiness {
            pkcheck_installed: true,
            policy_registered: true,
            bundled_policy: None,
        }
    }

    fn daemon_row() -> PackageStatusView {
        all_installed("omawarden", "omawarden", "Omawarden daemon", true)
    }

    fn row_names(rows: &[PackageStatusView]) -> Vec<&str> {
        rows.iter().map(|row| row.name.as_str()).collect()
    }

    #[test]
    fn linux_lists_both_runtime_packages_as_required() {
        let rows = dependency_rows(Host::Linux, &daemon_row(), &polkit_ready(), &all_installed);
        assert_eq!(
            row_names(&rows),
            vec![
                "omawarden",
                "libsecret",
                "wl-clipboard",
                "libfido2",
                "polkit"
            ]
        );
        assert!(
            rows.iter()
                .any(|row| row.name == "libsecret" && row.required)
        );
        assert!(
            rows.iter()
                .any(|row| row.name == "wl-clipboard" && row.required)
        );
    }

    #[test]
    fn macos_lists_only_the_daemon_and_omits_linux_only_packages() {
        let rows = dependency_rows(Host::MacOs, &daemon_row(), &polkit_ready(), &all_installed);
        assert_eq!(row_names(&rows), vec!["omawarden"]);
        assert!(!rows.iter().any(|row| row.name == "libsecret"));
        assert!(!rows.iter().any(|row| row.name == "wl-clipboard"));
        assert!(!rows.iter().any(|row| row.name == "libfido2"));
        assert!(!rows.iter().any(|row| row.name == "polkit"));
        assert!(missing_package_names(&rows).is_empty());
    }

    #[test]
    fn the_daemon_row_is_required_on_both_hosts() {
        for host in [Host::Linux, Host::MacOs] {
            let rows = dependency_rows(host, &daemon_row(), &polkit_ready(), &all_installed);
            let daemon = rows.iter().find(|row| row.name == "omawarden").unwrap();
            assert!(daemon.required, "{host:?} dropped the required daemon row");
        }
    }

    #[test]
    fn the_security_key_row_is_optional_on_linux_and_hidden_on_macos() {
        let linux_rows =
            dependency_rows(Host::Linux, &daemon_row(), &polkit_ready(), &all_installed);
        let key = linux_rows
            .iter()
            .find(|row| row.name == "libfido2")
            .unwrap();
        assert!(!key.required, "Linux made the optional row required");

        let macos_rows =
            dependency_rows(Host::MacOs, &daemon_row(), &polkit_ready(), &all_installed);
        assert!(!macos_rows.iter().any(|row| row.name == "libfido2"));
    }

    #[test]
    fn polkit_row_is_optional_on_linux_and_hidden_on_macos() {
        let linux_rows =
            dependency_rows(Host::Linux, &daemon_row(), &polkit_ready(), &all_installed);
        let polkit = linux_rows.iter().find(|row| row.name == "polkit").unwrap();
        assert!(!polkit.required, "Linux made polkit required");

        let macos_rows =
            dependency_rows(Host::MacOs, &daemon_row(), &polkit_ready(), &all_installed);
        assert!(!macos_rows.iter().any(|row| row.name == "polkit"));
    }

    #[test]
    fn linux_polkit_distinguishes_ready_missing_package_and_unregistered_policy() {
        // 1. Ready: pkcheck installed and policy registered.
        let ready_rows = dependency_rows(
            Host::Linux,
            &daemon_row(),
            &PolkitReadiness {
                pkcheck_installed: true,
                policy_registered: true,
                bundled_policy: None,
            },
            &all_installed,
        );
        let ready = ready_rows.iter().find(|row| row.name == "polkit").unwrap();
        assert!(ready.installed);
        assert!(ready.unsupported.is_none());
        assert!(!ready.policy_missing);
        assert!(ready.status_note.is_none());
        assert!(!ready.can_register_policy);
        assert!(missing_package_names(&ready_rows).is_empty());

        // 2. Missing package: pkcheck absent -> included in missing_packages.
        let missing_pkg_rows = dependency_rows(
            Host::Linux,
            &daemon_row(),
            &PolkitReadiness {
                pkcheck_installed: false,
                policy_registered: false,
                bundled_policy: Some(std::path::PathBuf::from("/opt/app/policy")),
            },
            &all_installed,
        );
        let missing_pkg = missing_pkg_rows
            .iter()
            .find(|row| row.name == "polkit")
            .unwrap();
        assert!(!missing_pkg.installed);
        assert!(missing_pkg.unsupported.is_none());
        assert!(!missing_pkg.policy_missing);
        assert!(missing_pkg.status_note.is_none());
        assert!(!missing_pkg.can_register_policy);
        assert_eq!(
            missing_package_names(&missing_pkg_rows),
            vec!["polkit".to_string()]
        );

        // 3a. pkcheck present, policy missing, bundled policy present -> excluded
        // from missing_packages with policy_missing, status_note, and one-click register enabled.
        let unregistered_bundled_rows = dependency_rows(
            Host::Linux,
            &daemon_row(),
            &PolkitReadiness {
                pkcheck_installed: true,
                policy_registered: false,
                bundled_policy: Some(std::path::PathBuf::from("/opt/app/policy")),
            },
            &all_installed,
        );
        let unregistered_bundled = unregistered_bundled_rows
            .iter()
            .find(|row| row.name == "polkit")
            .unwrap();
        assert!(!unregistered_bundled.installed);
        assert!(unregistered_bundled.unsupported.is_none());
        assert!(unregistered_bundled.policy_missing);
        assert!(
            unregistered_bundled
                .status_note
                .as_deref()
                .unwrap()
                .contains("policy is not registered")
        );
        assert!(unregistered_bundled.can_register_policy);
        assert!(missing_package_names(&unregistered_bundled_rows).is_empty());

        // 3b. pkcheck present, policy missing, no bundled policy -> excluded
        // from missing_packages, policy_missing + status_note present, no register button.
        let unregistered_no_bundle_rows = dependency_rows(
            Host::Linux,
            &daemon_row(),
            &PolkitReadiness {
                pkcheck_installed: true,
                policy_registered: false,
                bundled_policy: None,
            },
            &all_installed,
        );
        let unregistered_no_bundle = unregistered_no_bundle_rows
            .iter()
            .find(|row| row.name == "polkit")
            .unwrap();
        assert!(!unregistered_no_bundle.installed);
        assert!(unregistered_no_bundle.policy_missing);
        assert!(unregistered_no_bundle.status_note.is_some());
        assert!(!unregistered_no_bundle.can_register_policy);
        assert!(missing_package_names(&unregistered_no_bundle_rows).is_empty());
    }

    #[test]
    fn linux_leaves_the_security_key_row_supported() {
        let rows = dependency_rows(Host::Linux, &daemon_row(), &polkit_ready(), &all_installed);
        let key = rows.iter().find(|row| row.name == "libfido2").unwrap();
        assert!(
            key.unsupported.is_none(),
            "Linux wrongly marked an installable package unsupported"
        );
    }

    #[test]
    fn the_rows_carry_the_daemon_state_they_were_given() {
        let mut daemon = daemon_row();
        daemon.installed = false;
        daemon.version = None;
        let rows = dependency_rows(Host::MacOs, &daemon, &polkit_ready(), &all_installed);
        assert!(!rows[0].installed);
        assert_eq!(rows[0].version, None);
    }

    #[test]
    fn the_install_action_is_offered_on_linux_and_refused_on_macos() {
        assert!(install_offered(Host::Linux));
        assert!(!install_offered(Host::MacOs));
    }

    #[test]
    fn install_names_are_sanitized_on_every_host() {
        // The platform refusal does not replace the guard: a name that would
        // reach the install path is filtered on any host.
        let packages = sanitize_packages(vec![
            "libsecret; rm -rf /".to_string(),
            "--overwrite".to_string(),
            "..".to_string(),
            "wl-clipboard".to_string(),
            String::new(),
        ]);
        assert_eq!(packages, vec!["wl-clipboard".to_string()]);
    }

    fn keychain_ready() -> KeychainReadinessView {
        KeychainReadinessView {
            state: KeychainReadinessStateView::Ready,
            os_status: None,
            detail: crate::keychain::READY_DETAIL.to_string(),
            unlock_command: None,
        }
    }

    fn keychain_locked(os_status: Option<i32>) -> KeychainReadinessView {
        KeychainReadinessView {
            state: KeychainReadinessStateView::Locked,
            os_status,
            detail: crate::keychain::LOCKED_DETAIL.to_string(),
            unlock_command: Some(omawarden::keyring::MACOS_KEYCHAIN_UNLOCK_COMMAND.to_string()),
        }
    }

    fn keychain_interaction_not_allowed() -> KeychainReadinessView {
        KeychainReadinessView {
            state: KeychainReadinessStateView::InteractionNotAllowed,
            os_status: Some(omawarden::keyring::ERR_SEC_INTERACTION_NOT_ALLOWED),
            detail: crate::keychain::INTERACTION_NOT_ALLOWED_DETAIL.to_string(),
            unlock_command: Some(omawarden::keyring::MACOS_KEYCHAIN_UNLOCK_COMMAND.to_string()),
        }
    }

    fn system_auth_ready() -> SystemAuthReadiness {
        SystemAuthReadiness {
            polkit: PolkitReadiness {
                pkcheck_installed: true,
                policy_registered: true,
                bundled_policy: None,
            },
            macos: crate::system_auth::MacOsSystemAuthProbe {
                daemon_capable: true,
                local_auth_available: true,
                unavailable_reason: None,
            },
        }
    }

    #[test]
    fn each_host_names_its_own_keyring_and_clipboard() {
        let unsupported = crate::keychain::unsupported_view();
        let auth = system_auth_ready();
        let linux = provider_rows(Host::Linux, true, true, &unsupported, &auth);
        assert_eq!(linux[0].name, "Secret Service Keyring");
        assert_eq!(linux[0].detail, "secret-tool is available");
        assert_eq!(linux[1].name, "Wayland Clipboard");
        assert_eq!(linux[1].detail, "wl-copy is available");
        assert_eq!(linux[2].name, "System Auth (Quick Unlock)");
        assert!(linux[2].ok);

        let macos = provider_rows(Host::MacOs, true, true, &keychain_ready(), &auth);
        assert_eq!(macos[0].name, "macOS Keychain");
        assert!(macos[0].ok);
        assert!(macos[0].detail.contains("Ready"));
        assert!(macos[0].detail.contains("unlocked and ready"));
        assert_eq!(macos[1].name, "Clipboard");
        assert!(macos[1].detail.contains("pasteboard"));
        assert_eq!(macos[2].name, "System Auth (Quick Unlock)");
        assert!(macos[2].ok);
        assert!(macos[2].detail.contains("Touch ID"));
    }

    #[test]
    fn an_unavailable_provider_is_reported_in_the_hosts_own_words() {
        let unsupported = crate::keychain::unsupported_view();
        let auth = system_auth_ready();
        let linux = provider_rows(Host::Linux, false, false, &unsupported, &auth);
        assert_eq!(linux[0].detail, "secret-tool is missing");
        assert_eq!(linux[1].detail, "wl-copy is missing");

        let macos = provider_rows(Host::MacOs, false, false, &keychain_ready(), &auth);
        assert!(!macos[0].ok);
        assert!(!macos[0].detail.contains("secret-tool"));
        assert!(!macos[1].detail.contains("wl-copy"));
        assert!(macos[0].detail.contains("Security.framework"));
        assert!(macos[1].detail.contains("pasteboard"));
    }

    #[test]
    fn linux_ok_flag_is_the_engines_value_verbatim_regardless_of_keychain_readiness() {
        let locked = keychain_locked(Some(-128));
        let auth = system_auth_ready();
        for (keyring, clipboard) in [(true, true), (true, false), (false, true), (false, false)] {
            let rows = provider_rows(Host::Linux, keyring, clipboard, &locked, &auth);
            assert_eq!(rows[0].ok, keyring, "Linux re-derived the keyring flag");
            assert_eq!(rows[1].ok, clipboard, "Linux re-derived the clipboard flag");
            assert_eq!(rows[0].name, "Secret Service Keyring");
        }
    }

    #[test]
    fn macos_keychain_row_reports_live_readiness_and_os_status() {
        let auth = system_auth_ready();
        let ready = provider_rows(Host::MacOs, true, true, &keychain_ready(), &auth);
        assert!(ready[0].ok);
        assert!(ready[0].detail.contains("Ready"));

        let locked_no_code = provider_rows(Host::MacOs, true, true, &keychain_locked(None), &auth);
        assert!(!locked_no_code[0].ok);
        assert!(locked_no_code[0].detail.contains("Locked"));
        assert!(locked_no_code[0].detail.contains("Unlock it"));

        let locked_with_code = provider_rows(
            Host::MacOs,
            true,
            true,
            &keychain_locked(Some(omawarden::keyring::ERR_SEC_USER_CANCELED)),
            &auth,
        );
        assert!(!locked_with_code[0].ok);
        assert!(locked_with_code[0].detail.contains("Locked"));
        assert!(locked_with_code[0].detail.contains("OSStatus -128"));

        let blocked = provider_rows(
            Host::MacOs,
            true,
            true,
            &keychain_interaction_not_allowed(),
            &auth,
        );
        assert!(!blocked[0].ok);
        assert!(blocked[0].detail.contains("Interaction not allowed"));
        assert!(blocked[0].detail.contains("OSStatus -25308"));
    }

    #[test]
    fn macos_keychain_row_reports_live_readiness_when_keyring_available_is_false() {
        let auth = system_auth_ready();
        let locked_no_code = provider_rows(Host::MacOs, false, true, &keychain_locked(None), &auth);
        assert!(!locked_no_code[0].ok);
        assert!(locked_no_code[0].detail.contains("Locked"));
        assert!(locked_no_code[0].detail.contains("Unlock it"));
        assert!(!locked_no_code[0].detail.contains("did not answer"));

        let locked_with_code = provider_rows(
            Host::MacOs,
            false,
            true,
            &keychain_locked(Some(omawarden::keyring::ERR_SEC_USER_CANCELED)),
            &auth,
        );
        assert!(!locked_with_code[0].ok);
        assert!(locked_with_code[0].detail.contains("Locked"));
        assert!(locked_with_code[0].detail.contains("OSStatus -128"));
        assert!(!locked_with_code[0].detail.contains("did not answer"));

        let blocked = provider_rows(
            Host::MacOs,
            false,
            true,
            &keychain_interaction_not_allowed(),
            &auth,
        );
        assert!(!blocked[0].ok);
        assert!(blocked[0].detail.contains("Interaction not allowed"));
        assert!(blocked[0].detail.contains("OSStatus -25308"));
        assert!(!blocked[0].detail.contains("did not answer"));

        let unsupported = provider_rows(
            Host::MacOs,
            false,
            true,
            &crate::keychain::unsupported_view(),
            &auth,
        );
        assert!(!unsupported[0].ok);
        assert!(unsupported[0].detail.contains("Security.framework"));
    }

    #[test]
    fn macos_system_auth_health_row_reports_ready_upgrade_and_unavailable() {
        let upgrade = SystemAuthReadiness {
            polkit: PolkitReadiness {
                pkcheck_installed: false,
                policy_registered: false,
                bundled_policy: None,
            },
            macos: crate::system_auth::MacOsSystemAuthProbe {
                daemon_capable: false,
                local_auth_available: true,
                unavailable_reason: None,
            },
        };
        let row = system_auth_health_row(Host::MacOs, &upgrade);
        assert!(!row.ok);
        assert!(row.detail.contains("macos_quick_unlock"));

        let unavailable = SystemAuthReadiness {
            polkit: PolkitReadiness {
                pkcheck_installed: false,
                policy_registered: false,
                bundled_policy: None,
            },
            macos: crate::system_auth::MacOsSystemAuthProbe {
                daemon_capable: true,
                local_auth_available: false,
                unavailable_reason: Some("Background session (LAError -1004)".to_string()),
            },
        };
        let row = system_auth_health_row(Host::MacOs, &unavailable);
        assert!(!row.ok);
        assert!(row.detail.contains("LAError -1004"));
    }

    #[test]
    fn mock_health_reflects_live_macos_keychain_readiness_and_keeps_linux_unchanged() {
        let auth = system_auth_ready();
        let macos_blocked = mock_health(
            Host::MacOs,
            "https://vault.example.com",
            &keychain_interaction_not_allowed(),
            &auth,
        );
        assert!(!macos_blocked.keyring_available);
        let kc_row = macos_blocked
            .checks
            .iter()
            .find(|c| c.name == "macOS Keychain")
            .unwrap();
        assert!(!kc_row.ok);
        assert!(kc_row.detail.contains("OSStatus -25308"));

        let macos_ready = mock_health(
            Host::MacOs,
            "https://vault.example.com",
            &keychain_ready(),
            &auth,
        );
        assert!(macos_ready.keyring_available);
        let kc_row = macos_ready
            .checks
            .iter()
            .find(|c| c.name == "macOS Keychain")
            .unwrap();
        assert!(kc_row.ok);

        let linux = mock_health(
            Host::Linux,
            "https://vault.example.com",
            &keychain_interaction_not_allowed(),
            &auth,
        );
        assert!(linux.keyring_available);
        let linux_row = linux
            .checks
            .iter()
            .find(|c| c.name == "Secret Service Keyring")
            .unwrap();
        assert!(linux_row.ok);
        assert_eq!(linux_row.detail, "secret-tool is available");
    }

    #[test]
    fn the_proc_reading_parses_and_tolerates_garbage() {
        assert_eq!(rss_pages("1234 567 89 0 0 0 0"), Some(567));
        assert_eq!(rss_pages("not a statm line"), None);
        assert_eq!(rss_pages(""), None);
    }

    #[test]
    fn the_ps_reading_parses_and_tolerates_garbage() {
        assert_eq!(parse_rss_kib("  24680\n"), Some(24680));
        assert_eq!(parse_rss_kib("24680 extra"), Some(24680));
        assert_eq!(parse_rss_kib(""), None);
        assert_eq!(parse_rss_kib("garbage"), None);
    }

    #[test]
    fn a_zero_reading_never_panics() {
        assert_eq!(
            rss_pages("0 0 0 0 0 0 0").map(|pages| pages as f64),
            Some(0.0)
        );
        assert_eq!(parse_rss_kib("0").map(|kib| kib as f64), Some(0.0));
    }

    #[test]
    fn version_comparison_detects_newer_releases() {
        assert!(version_is_newer("1.0.0", "1.0.1"));
        assert!(version_is_newer("v1.2.3", "1.3.0"));
        assert!(version_is_newer("1.0", "1.0.1"));
        assert!(!version_is_newer("1.2.3", "1.2.3"));
        assert!(!version_is_newer("2.0.0", "1.9.9"));
        assert!(!version_is_newer("1.0.0", "1.0.0-beta.2"));
    }

    #[test]
    fn log_line_carries_a_timestamp_level_and_source() {
        let line = format_log_line(LogLevel::Warn, "app:vault", "sync failed");
        let shape = regex::Regex::new(
            r"^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\] \[WARN\] \[app:vault\] sync failed$",
        )
        .unwrap();
        assert!(shape.is_match(&line), "unexpected log line: {line}");
    }

    #[test]
    fn all_three_levels_have_distinct_tokens() {
        let error = format_log_line(LogLevel::Error, "app:auth", "failure");
        let warn = format_log_line(LogLevel::Warn, "app:auth", "warning");
        let info = format_log_line(LogLevel::Info, "app:auth", "success");
        assert!(error.contains("[ERROR]"));
        assert!(warn.contains("[WARN]"));
        assert!(info.contains("[INFO]"));
    }

    #[test]
    fn log_line_sanitizes_the_source_label() {
        let line = format_log_line(LogLevel::Info, "app:auth\n[ERROR] leaked", "ok");
        assert!(!line.contains('\n'));
        assert!(!line.contains("[ERROR]"));
        assert!(line.contains("[app:auth_"));
    }

    #[test]
    fn log_line_redacts_secrets_ips_and_absolute_paths() {
        let line = format_log_line(
            LogLevel::Error,
            "app:vault",
            "Bearer abc.def at 192.168.1.7 with {\"password\":\"hunter2\"} from /home/user/Downloads/notes.txt",
        );
        assert!(!line.contains("abc.def"));
        assert!(!line.contains("hunter2"));
        assert!(!line.contains("192.168.1.7"));
        assert!(!line.contains("/home/user/Downloads/notes.txt"));
        assert!(line.contains("Bearer <REDACTED>"));
        assert!(line.contains("<REDACTED IP>"));
        assert!(line.contains("<REDACTED PATH>"));
    }

    /// macOS paths do not start with `/home`, and its temporary directory is
    /// `/private/var/folders/…`, so a Linux-only prefix list redacts nothing.
    #[test]
    fn log_line_redacts_macos_paths() {
        for path in [
            "/Users/user/Library/Application Support/omawarden/config.json",
            "/private/var/folders/x9/abc123/T/omawarden-runtime-501/preview.pdf",
            "/Applications/Omawarden.app/Contents/MacOS/Omawarden",
            "/Volumes/External/vault-item.attachment",
        ] {
            let line = format_log_line(LogLevel::Error, "app:vault", &format!("failed at {path}"));
            assert!(!line.contains(path), "{path} survived redaction: {line}");
            assert!(line.contains("<REDACTED PATH>"), "{line}");
        }
    }

    #[test]
    fn ring_keeps_only_the_most_recent_lines_oldest_first() {
        let _guard = crate::test_state::lock();
        for index in 0..(LOG_RING_CAPACITY + 5) {
            push_log(LogLevel::Info, "app:diagnostics", &format!("line {index}"));
        }
        let logs = recent_logs();
        assert_eq!(logs.len(), LOG_RING_CAPACITY);
        assert!(logs[0].ends_with("line 5"), "oldest line: {}", logs[0]);
        assert!(
            logs[LOG_RING_CAPACITY - 1].ends_with(&format!("line {}", LOG_RING_CAPACITY + 4)),
            "newest line: {}",
            logs[LOG_RING_CAPACITY - 1]
        );
    }

    #[test]
    fn github_404_is_treated_as_no_published_release_without_error_log() {
        let _guard = crate::test_state::lock();
        clear_log_ring();

        let fetched =
            parse_release_response(404, r#"{"message":"Not Found","status":"404"}"#, None);
        assert_eq!(fetched, Ok(None));

        let status = resolve_updates("0.6.0".to_string(), fetched);
        assert!(status.checked);
        assert!(!status.available);
        assert_eq!(status.latest_version, None);
        assert!(status.release.is_none());
        assert_eq!(status.error, None);

        let logs = recent_logs();
        assert_eq!(logs.len(), 1);
        assert!(
            logs[0].contains("[INFO]"),
            "expected INFO log, got: {}",
            logs[0]
        );
        assert!(
            logs[0].contains("no published stable release yet"),
            "unexpected log: {}",
            logs[0]
        );
    }

    #[test]
    fn github_200_parses_newer_release_and_logs_info() {
        let _guard = crate::test_state::lock();
        clear_log_ring();

        let body = r#"{"tag_name":"v0.7.0","name":"Omawarden 0.7.0","body":"Notes","html_url":"https://github.com/omawarden/omawarden-app/releases/tag/v0.7.0","published_at":"2026-12-03T00:00:00Z"}"#;
        let fetched = parse_release_response(200, body, None);
        let status = resolve_updates("0.6.0".to_string(), fetched);

        assert!(status.checked);
        assert!(status.available);
        assert_eq!(status.latest_version.as_deref(), Some("0.7.0"));
        assert_eq!(status.error, None);
        let release = status.release.expect("release notes should be populated");
        assert_eq!(release.title, "Omawarden 0.7.0");

        let logs = recent_logs();
        assert_eq!(logs.len(), 1);
        assert!(
            logs[0].contains("[INFO]"),
            "expected INFO log, got: {}",
            logs[0]
        );
    }

    #[test]
    fn github_non_404_http_error_surfaces_message_and_logs_error() {
        let _guard = crate::test_state::lock();
        clear_log_ring();

        let fetched = parse_release_response(403, r#"{"message":"API rate limit exceeded"}"#, None);
        let status = resolve_updates("0.6.0".to_string(), fetched);

        assert!(status.checked);
        assert!(!status.available);
        assert_eq!(
            status.error.as_deref(),
            Some("GitHub API returned HTTP 403: API rate limit exceeded")
        );

        let logs = recent_logs();
        assert_eq!(logs.len(), 1);
        assert!(
            logs[0].contains("[ERROR]"),
            "expected ERROR log, got: {}",
            logs[0]
        );
        assert!(logs[0].contains("HTTP 403"), "unexpected log: {}", logs[0]);
    }

    #[test]
    fn transport_error_is_recorded_and_logged_as_error() {
        let _guard = crate::test_state::lock();
        clear_log_ring();

        let fetched = parse_release_response(0, "", Some("network offline"));
        let status = resolve_updates("0.6.0".to_string(), fetched);

        assert!(status.checked);
        assert!(!status.available);
        assert_eq!(status.error.as_deref(), Some("network offline"));

        let logs = recent_logs();
        assert_eq!(logs.len(), 1);
        assert!(
            logs[0].contains("[ERROR]"),
            "expected ERROR log, got: {}",
            logs[0]
        );
        assert!(
            logs[0].contains("network offline"),
            "unexpected log: {}",
            logs[0]
        );
    }
}
