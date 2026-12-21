//! Settings: the configuration snapshot and the update path.
//!
//! [`SettingsEngine`] is the seam. [`InProcess`] reads and writes the real
//! config file; [`Mock`] serves the headless UI tests from the process-wide
//! mock state.

use omawarden::config::ConfigUpdateOptions;
use omawarden::keyring::KeyringManager;
use omawarden::storage::StorageManager;

use nsh_core::prelude::*;

use crate::diagnostics::{process_rss_mb, recent_logs};
use crate::host::Host;
use crate::polkit::{PolicyRegisterOutcome, mock_ensure_policy_registered, register_policy};
use crate::system_auth::{
    SystemAuthReadiness, SystemAuthState, mock_readiness as mock_system_auth_readiness,
    probe_readiness as probe_system_auth_readiness,
};
use crate::{
    DiagnosticsView, HealthSnapshotView, MockState, SshAgentPolicy, config_manager, load_config,
    sanitize_server_url, validate_server_url, with_mock,
};

/// The configuration shown in settings.
#[derive(Clone, Debug, JsObject)]
pub struct SettingsView {
    /// The server URL.
    pub server_url: String,
    /// The identity URL.
    pub identity_url: String,
    /// The download directory.
    pub download_dir: String,
    /// The auto-lock timeout in minutes.
    pub auto_lock_minutes: i64,
    /// The clipboard clear timeout in seconds.
    pub clipboard_clear_seconds: i64,
    /// The remembered email.
    pub email: String,
    /// Whether the email is remembered.
    pub remember_email: bool,
    /// Whether update checks are enabled.
    pub check_updates: bool,
    /// Whether website icons are shown.
    pub show_website_icons: bool,
    /// Whether the last search is remembered.
    pub remember_last_search: bool,
    /// The maximum attachment size in MB.
    pub max_attachment_size_mb: u64,
    /// Whether the SSH agent is enabled.
    pub ssh_agent_enabled: bool,
    /// The SSH agent confirmation policy.
    pub ssh_agent_confirm: SshAgentPolicy,
    /// Whether quick unlock is enabled.
    pub quick_unlock: bool,
    /// The client certificate path.
    pub client_cert_path: String,
    /// The client key path.
    pub client_key_path: String,
}

const LINUX_QUICK_UNLOCK_LABEL: &str = "Polkit Quick Unlock";
const LINUX_QUICK_UNLOCK_DISCLOSURE: &str = "After a screen lock or idle timeout, unlocking asks for your login password or fingerprint via Polkit instead of your master password. The vault key stays in locked memory only: suspend, logout, and three denied prompts wipe it. Requires a registered Polkit policy.";

const MACOS_QUICK_UNLOCK_LABEL: &str = "Touch ID & macOS Password";
const MACOS_QUICK_UNLOCK_DISCLOSURE: &str = "After a screen lock or idle timeout, unlocking asks for Touch ID, Apple Watch, or your macOS login password instead of your master password. The vault key stays in locked memory only: sleep, logout, and three denied prompts wipe it.";

/// Host **System Auth** readiness shown alongside the Quick Unlock setting.
#[derive(Clone, Debug, JsObject)]
pub struct QuickUnlockStatusView {
    /// Whether this host supports Quick Unlock (`true` on Linux and macOS).
    pub supported: bool,
    /// Whether Quick Unlock can currently be enabled on this host.
    pub can_enable: bool,
    /// Platform-native toggle label (Polkit on Linux, Touch ID & macOS Password on macOS).
    pub provider_label: String,
    /// Platform-native disclosure text explaining the Quick Unlock security model.
    pub disclosure: String,
    /// Whether `pkcheck` is available on the host (Linux only).
    pub pkcheck_installed: bool,
    /// Whether `POLKIT_ACTION_ID` is registered in a Polkit actions directory (Linux only).
    pub policy_registered: bool,
    /// Whether a one-click "Register Polkit Policy" button can be offered
    /// (Linux only, `pkcheck` installed, policy unregistered, bundled policy present).
    pub can_register_policy: bool,
    /// Inline readiness notice when system authentication needs setup or is unavailable;
    /// `None` when ready or unsupported.
    pub status_message: Option<String>,
}

/// Derives the Settings Quick Unlock readiness view from host + **System Auth** probe.
fn quick_unlock_status_from(host: Host, readiness: &SystemAuthReadiness) -> QuickUnlockStatusView {
    let (provider_label, disclosure) = match host {
        Host::Linux => (
            LINUX_QUICK_UNLOCK_LABEL.to_string(),
            LINUX_QUICK_UNLOCK_DISCLOSURE.to_string(),
        ),
        Host::MacOs => (
            MACOS_QUICK_UNLOCK_LABEL.to_string(),
            MACOS_QUICK_UNLOCK_DISCLOSURE.to_string(),
        ),
    };
    match readiness.classify(host) {
        SystemAuthState::Unsupported => QuickUnlockStatusView {
            supported: false,
            can_enable: false,
            provider_label,
            disclosure,
            pkcheck_installed: false,
            policy_registered: false,
            can_register_policy: false,
            status_message: None,
        },
        SystemAuthState::Ready => QuickUnlockStatusView {
            supported: true,
            can_enable: true,
            provider_label,
            disclosure,
            pkcheck_installed: host == Host::Linux,
            policy_registered: host == Host::Linux,
            can_register_policy: false,
            status_message: None,
        },
        SystemAuthState::PkcheckMissing => QuickUnlockStatusView {
            supported: true,
            can_enable: false,
            provider_label,
            disclosure,
            pkcheck_installed: false,
            policy_registered: false,
            can_register_policy: false,
            status_message: Some(
                "Polkit (pkcheck) is not installed. Install the polkit package to use Quick Unlock."
                    .to_string(),
            ),
        },
        SystemAuthState::PolicyMissing { can_register } => QuickUnlockStatusView {
            supported: true,
            can_enable: can_register,
            provider_label,
            disclosure,
            pkcheck_installed: true,
            policy_registered: false,
            can_register_policy: can_register,
            status_message: Some(if can_register {
                "Polkit policy is not registered yet. Register it below or save with Quick Unlock enabled."
                    .to_string()
            } else {
                "Polkit policy is not registered and no bundled policy file was found beside the app binary. Install omawarden-bin or register the policy manually."
                    .to_string()
            }),
        },
        state @ (SystemAuthState::DaemonUpgradeRequired | SystemAuthState::Unavailable { .. }) => {
            QuickUnlockStatusView {
                supported: true,
                can_enable: false,
                provider_label,
                disclosure,
                pkcheck_installed: false,
                policy_registered: false,
                can_register_policy: false,
                status_message: state.macos_blocking_reason(),
            }
        }
    }
}

/// The full settings snapshot.
#[derive(Clone, Debug, JsObject)]
pub struct SettingsSnapshotView {
    /// The configuration.
    pub config: SettingsView,
    /// The health snapshot.
    pub health: HealthSnapshotView,
    /// The diagnostic report.
    pub diagnostics: DiagnosticsView,
    /// Host Polkit readiness for Quick Unlock.
    pub quick_unlock_status: QuickUnlockStatusView,
    /// The error, when loading failed.
    pub error: Option<String>,
}

/// The settings update.
#[derive(Clone, Debug, JsObject)]
pub struct SettingsUpdateInput {
    /// The server URL.
    pub server_url: Option<String>,
    /// The identity URL.
    pub identity_url: Option<String>,
    /// The download directory.
    pub download_dir: Option<String>,
    /// The auto-lock timeout in minutes.
    pub auto_lock_minutes: Option<i64>,
    /// The clipboard clear timeout in seconds.
    pub clipboard_clear_seconds: Option<i64>,
    /// The remembered email.
    pub email: Option<String>,
    /// Whether the email is remembered.
    pub remember_email: Option<bool>,
    /// Whether update checks are enabled.
    pub check_updates: Option<bool>,
    /// Whether website icons are shown.
    pub show_website_icons: Option<bool>,
    /// Whether the last search is remembered.
    pub remember_last_search: Option<bool>,
    /// The maximum attachment size in MB.
    pub max_attachment_size_mb: Option<u64>,
    /// Whether the SSH agent is enabled.
    pub ssh_agent_enabled: Option<bool>,
    /// The SSH agent confirmation policy.
    pub ssh_agent_confirm: Option<SshAgentPolicy>,
    /// Whether quick unlock is enabled.
    pub quick_unlock: Option<bool>,
    /// The client certificate path.
    pub client_cert_path: Option<String>,
    /// The client key path.
    pub client_key_path: Option<String>,
}

/// The settings capabilities the bridge exposes.
pub(crate) trait SettingsEngine {
    /// Loads the configuration, health, and diagnostics.
    fn snapshot(&self) -> SettingsSnapshotView;

    /// Applies `input`, validating URL schemes and refreshing daemon state.
    fn update(&self, input: SettingsUpdateInput) -> SettingsSnapshotView;
}

/// The real adapter: the config file, the engine, and the daemon.
pub(crate) struct InProcess;

impl SettingsEngine for InProcess {
    fn snapshot(&self) -> SettingsSnapshotView {
        real_settings()
    }

    fn update(&self, input: SettingsUpdateInput) -> SettingsSnapshotView {
        real_update(input)
    }
}

/// The mock adapter: the process-wide mock state.
pub(crate) struct Mock;

impl SettingsEngine for Mock {
    fn snapshot(&self) -> SettingsSnapshotView {
        with_mock(|state| mock_snapshot(state))
    }

    fn update(&self, input: SettingsUpdateInput) -> SettingsSnapshotView {
        with_mock(|state| mock_update(state, input))
    }
}

/// The real settings snapshot.
fn real_settings() -> SettingsSnapshotView {
    let config = load_config();
    let health = crate::engine::diagnostics().health();
    let engine_version = health.engine_version.clone();
    let host = Host::current();
    let quick_unlock_status = quick_unlock_status_from(host, &probe_system_auth_readiness(host));
    SettingsSnapshotView {
        config: SettingsView {
            server_url: config.server_url.clone(),
            identity_url: config.identity_url.clone().unwrap_or_default(),
            download_dir: config.download_dir.clone(),
            auto_lock_minutes: config.auto_lock_minutes,
            clipboard_clear_seconds: config.clipboard_clear_seconds,
            email: config.email.clone(),
            remember_email: config.remember_email,
            check_updates: config.check_updates,
            show_website_icons: config.show_website_icons,
            remember_last_search: config.remember_last_search,
            max_attachment_size_mb: config.max_attachment_size_mb,
            ssh_agent_enabled: config.ssh_agent_enabled,
            ssh_agent_confirm: match config.ssh_agent_confirm.as_str() {
                "always" => SshAgentPolicy::Always,
                "never" => SshAgentPolicy::Never,
                _ => SshAgentPolicy::FirstUse,
            },
            quick_unlock: config.quick_unlock,
            client_cert_path: config.client_cert_path.clone().unwrap_or_default(),
            client_key_path: config.client_key_path.clone().unwrap_or_default(),
        },
        health,
        diagnostics: DiagnosticsView {
            server_url_sanitized: sanitize_server_url(&config.server_url),
            logs: recent_logs(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            engine_version,
            git_commit: option_env!("GIT_HASH").unwrap_or("unknown").to_string(),
            build_date: option_env!("BUILD_DATE").unwrap_or("unknown").to_string(),
            memory_rss_mb: process_rss_mb(),
        },
        quick_unlock_status,
        error: None,
    }
}

/// Ensures the Polkit policy is registered before enabling Quick Unlock
/// (`false -> true`). Returns `Err(reason)` when registration is cancelled or
/// fails so callers abort before persisting config or notifying the daemon.
fn gate_quick_unlock_enablement<F>(
    previous: bool,
    requested: Option<bool>,
    register: F,
) -> Result<(), String>
where
    F: FnOnce() -> PolicyRegisterOutcome,
{
    if !previous && requested == Some(true) {
        match register() {
            PolicyRegisterOutcome::AlreadyRegistered | PolicyRegisterOutcome::Registered => Ok(()),
            PolicyRegisterOutcome::Cancelled(reason) | PolicyRegisterOutcome::Failed(reason) => {
                Err(reason)
            }
        }
    } else {
        Ok(())
    }
}

/// Ensures macOS **System Auth** readiness before enabling Quick Unlock
/// (`false -> true`), failing closed when the daemon lacks `"macos_quick_unlock"`
/// or `LocalAuthentication` is unavailable in the current session.
fn gate_macos_quick_unlock_enablement(
    previous: bool,
    requested: Option<bool>,
    readiness: &SystemAuthReadiness,
) -> Result<(), String> {
    if !previous && requested == Some(true) {
        let state = readiness.classify(Host::MacOs);
        if state == SystemAuthState::Ready {
            Ok(())
        } else {
            Err(state
                .macos_blocking_reason()
                .unwrap_or_else(|| "Quick Unlock is not available on this host.".to_string()))
        }
    } else {
        Ok(())
    }
}

/// Host-aware Quick Unlock enablement gate shared by real and mock updates.
fn gate_quick_unlock_for_host<F, R>(
    host: Host,
    previous: bool,
    requested: Option<bool>,
    register_linux_policy: F,
    macos_readiness: R,
) -> Result<(), String>
where
    F: FnOnce() -> PolicyRegisterOutcome,
    R: FnOnce() -> SystemAuthReadiness,
{
    match host {
        Host::Linux => gate_quick_unlock_enablement(previous, requested, register_linux_policy),
        Host::MacOs => gate_macos_quick_unlock_enablement(previous, requested, &macos_readiness()),
    }
}

/// Applies `input` to the real config for the current host and returns the refreshed snapshot.
fn real_update(input: SettingsUpdateInput) -> SettingsSnapshotView {
    real_update_for_host(Host::current(), input)
}

/// Applies `input` to the real config using `host`'s Quick Unlock enablement gate.
fn real_update_for_host(host: Host, input: SettingsUpdateInput) -> SettingsSnapshotView {
    let previous_quick_unlock = load_config().quick_unlock;
    if let Err(reason) = gate_quick_unlock_for_host(
        host,
        previous_quick_unlock,
        input.quick_unlock,
        register_policy,
        || probe_system_auth_readiness(Host::MacOs),
    ) {
        let mut snapshot = real_settings();
        snapshot.error = Some(reason);
        return snapshot;
    }

    // Captured before `input` is moved into `ConfigUpdateOptions`: the daemon
    // has to be told about these, and `ConfigManager::update_config` only
    // writes `config.json`. Reading them here keeps the values available after
    // the move.
    let auto_lock_minutes = input.auto_lock_minutes;
    let ssh_agent_changed = input.ssh_agent_enabled.is_some() || input.ssh_agent_confirm.is_some();
    let quick_unlock_changed = input
        .quick_unlock
        .filter(|&value| value != previous_quick_unlock);
    let options = ConfigUpdateOptions {
        server_url: input.server_url,
        identity_url: input.identity_url,
        download_dir: input.download_dir,
        auto_lock_minutes: input.auto_lock_minutes,
        clipboard_clear_seconds: input.clipboard_clear_seconds,
        email: input.email,
        remember_email: input.remember_email,
        check_updates: input.check_updates,
        log_level: None,
        show_website_icons: input.show_website_icons,
        remember_last_search: input.remember_last_search,
        max_attachment_size_mb: input.max_attachment_size_mb,
        client_cert_path: input.client_cert_path,
        client_key_path: input.client_key_path,
        ssh_agent_enabled: input.ssh_agent_enabled,
        ssh_agent_confirm: input.ssh_agent_confirm.map(|policy| match policy {
            SshAgentPolicy::FirstUse => "first-use".to_string(),
            SshAgentPolicy::Always => "always".to_string(),
            SshAgentPolicy::Never => "never".to_string(),
        }),
        quick_unlock: input.quick_unlock,
    };
    let result = config_manager().update_config(
        options,
        &StorageManager::default(),
        &KeyringManager::default(),
    );
    match result {
        Ok(_) => {
            apply_daemon_side_effects(auto_lock_minutes, ssh_agent_changed, quick_unlock_changed);
            real_settings()
        }
        Err(error) => {
            let mut snapshot = real_settings();
            snapshot.error = Some(error.to_string());
            snapshot
        }
    }
}

/// Dispatches one daemon notification and logs a warning if not accepted.
fn notify_daemon(action: serde_json::Value, require_ok: bool, warning: &str) {
    let response = crate::daemon::daemon(action);
    let accepted = if require_ok {
        response.and_then(|resp| resp.get("ok").and_then(serde_json::Value::as_bool)) == Some(true)
    } else {
        response.is_some()
    };
    if !accepted {
        crate::diagnostics::push_log(crate::diagnostics::LogLevel::Warn, "app:settings", warning);
    }
}

/// Tells the running daemon about the settings it caches.
///
/// `ConfigManager::update_config` writes `config.json` and sends nothing, so a
/// saved auto-lock timeout, SSH-agent toggle, or Quick Unlock toggle would not
/// take effect until the next daemon restart (and disabling Quick Unlock would
/// not immediately zeroize any retained user key). This dispatches the same
/// daemon protocol actions as the engine's CLI (`set_auto_lock`,
/// `ssh_agent_apply`, `set_quick_unlock`).
///
/// A dispatch failure is logged rather than surfaced: the config file already
/// holds the new value, so the user's intent is recorded and the daemon picks
/// it up on its next start. Reporting success for a policy the daemon is not
/// yet running would be worse, hence the log.
fn apply_daemon_side_effects(
    auto_lock_minutes: Option<i64>,
    ssh_agent_changed: bool,
    quick_unlock: Option<bool>,
) {
    if let Some(minutes) = auto_lock_minutes {
        notify_daemon(
            serde_json::json!({
                "action": "set_auto_lock",
                "auto_lock_minutes": minutes,
            }),
            false,
            "The auto-lock timeout was saved but the daemon did not take it; it will apply on the next daemon start.",
        );
    }
    if ssh_agent_changed {
        notify_daemon(
            serde_json::json!({ "action": "ssh_agent_apply" }),
            false,
            "The SSH-agent setting was saved but the daemon did not take it; it will apply on the next daemon start.",
        );
    }
    if let Some(enabled) = quick_unlock {
        notify_daemon(
            serde_json::json!({
                "action": "set_quick_unlock",
                "enabled": enabled,
            }),
            true,
            "The Quick Unlock setting was saved but the daemon did not acknowledge it; it will apply on the next daemon start.",
        );
    }
}

/// The mock settings snapshot.
fn mock_snapshot(state: &MockState) -> SettingsSnapshotView {
    let settings = &state.settings;
    let config = SettingsView {
        server_url: settings.server_url.clone(),
        identity_url: settings.identity_url.clone(),
        download_dir: settings.download_dir.clone(),
        auto_lock_minutes: settings.auto_lock_minutes,
        clipboard_clear_seconds: settings.clipboard_clear_seconds,
        email: settings.email.clone(),
        remember_email: settings.remember_email,
        check_updates: settings.check_updates,
        show_website_icons: settings.show_website_icons,
        remember_last_search: settings.remember_last_search,
        max_attachment_size_mb: settings.max_attachment_size_mb,
        ssh_agent_enabled: settings.ssh_agent_enabled,
        ssh_agent_confirm: settings.ssh_agent_confirm,
        quick_unlock: settings.quick_unlock,
        client_cert_path: settings.client_cert_path.clone(),
        client_key_path: settings.client_key_path.clone(),
    };
    let system_auth_readiness = mock_system_auth_readiness(state);
    let quick_unlock_status = quick_unlock_status_from(state.host, &system_auth_readiness);
    let keychain_readiness = crate::keychain::mock_readiness(state);
    SettingsSnapshotView {
        config,
        health: crate::diagnostics::mock_health(
            state.host,
            &settings.server_url,
            &keychain_readiness,
            &system_auth_readiness,
        ),
        diagnostics: DiagnosticsView {
            server_url_sanitized: sanitize_server_url(&settings.server_url),
            logs: state.logs.clone(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            engine_version: env!("CARGO_PKG_VERSION").to_string(),
            git_commit: "mock".to_string(),
            build_date: "mock".to_string(),
            memory_rss_mb: 0.0,
        },
        quick_unlock_status,
        error: None,
    }
}

/// Applies `input` to the mock state and returns the refreshed snapshot.
fn mock_update(state: &mut MockState, input: SettingsUpdateInput) -> SettingsSnapshotView {
    let host = state.host;
    let previous = state.settings.quick_unlock;
    let macos_readiness = mock_system_auth_readiness(state);
    if let Err(reason) = gate_quick_unlock_for_host(
        host,
        previous,
        input.quick_unlock,
        || mock_ensure_policy_registered(state),
        || macos_readiness,
    ) {
        let mut snapshot = mock_snapshot(state);
        snapshot.error = Some(reason);
        return snapshot;
    }
    let mut error = None;
    if let Some(server_url) = &input.server_url {
        match validate_server_url(server_url, "server URL") {
            Ok(value) => {
                state.settings.server_url = value.clone();
                state.server_url = value;
            }
            Err(message) => error = Some(message),
        }
    }
    if let Some(identity_url) = &input.identity_url {
        if identity_url.trim().is_empty() {
            state.settings.identity_url.clear();
            state.identity_url = None;
        } else {
            match validate_server_url(identity_url, "identity URL") {
                Ok(value) => {
                    state.settings.identity_url = value.clone();
                    state.identity_url = Some(value);
                }
                Err(message) => error = Some(message),
            }
        }
    }
    if let Some(value) = &input.download_dir {
        state.settings.download_dir = value.clone();
    }
    if let Some(value) = input.auto_lock_minutes {
        state.settings.auto_lock_minutes = value;
    }
    if let Some(value) = input.clipboard_clear_seconds {
        state.settings.clipboard_clear_seconds = value;
    }
    if let Some(value) = &input.email {
        state.settings.email = value.clone();
        state.email = value.clone();
    }
    if let Some(value) = input.remember_email {
        state.settings.remember_email = value;
    }
    if let Some(value) = input.check_updates {
        state.settings.check_updates = value;
    }
    if let Some(value) = input.show_website_icons {
        state.settings.show_website_icons = value;
    }
    if let Some(value) = input.remember_last_search {
        state.settings.remember_last_search = value;
    }
    if let Some(value) = input.max_attachment_size_mb {
        state.settings.max_attachment_size_mb = value;
    }
    if let Some(value) = input.ssh_agent_enabled {
        state.settings.ssh_agent_enabled = value;
    }
    if let Some(value) = input.ssh_agent_confirm {
        state.settings.ssh_agent_confirm = value;
    }
    if let Some(value) = input.quick_unlock {
        state.settings.quick_unlock = value;
    }
    if let Some(value) = &input.client_cert_path {
        state.settings.client_cert_path = value.clone();
    }
    if let Some(value) = &input.client_key_path {
        state.settings.client_key_path = value.clone();
    }
    let mut snapshot = mock_snapshot(state);
    snapshot.error = error;
    snapshot
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    /// A config directory of its own, restored on drop.
    ///
    /// `settings::InProcess::update` writes the real config file, so a test that
    /// calls it must not touch the developer's own configuration.
    struct ConfigHome {
        xdg: Option<std::ffi::OsString>,
        config_dir: Option<std::ffi::OsString>,
        _guard: std::sync::MutexGuard<'static, ()>,
    }

    impl ConfigHome {
        fn new(path: &std::path::Path) -> Self {
            let _guard = crate::test_state::lock();
            let xdg = std::env::var_os("XDG_CONFIG_HOME");
            let config_dir = std::env::var_os("OMAWARDEN_CONFIG_DIR");
            // SAFETY: `test_state::lock()` keeps every test that touches these
            // variables from running at the same time.
            unsafe {
                std::env::set_var("XDG_CONFIG_HOME", path);
                std::env::remove_var("OMAWARDEN_CONFIG_DIR");
            }
            Self {
                xdg,
                config_dir,
                _guard,
            }
        }
    }

    impl Drop for ConfigHome {
        fn drop(&mut self) {
            // SAFETY: see `ConfigHome::new`.
            unsafe {
                match &self.xdg {
                    Some(value) => std::env::set_var("XDG_CONFIG_HOME", value),
                    None => std::env::remove_var("XDG_CONFIG_HOME"),
                }
                match &self.config_dir {
                    Some(value) => std::env::set_var("OMAWARDEN_CONFIG_DIR", value),
                    None => std::env::remove_var("OMAWARDEN_CONFIG_DIR"),
                }
            }
        }
    }

    fn base_input() -> SettingsUpdateInput {
        SettingsUpdateInput {
            server_url: None,
            identity_url: None,
            download_dir: None,
            auto_lock_minutes: None,
            clipboard_clear_seconds: None,
            email: None,
            remember_email: None,
            check_updates: None,
            show_website_icons: None,
            remember_last_search: None,
            max_attachment_size_mb: None,
            ssh_agent_enabled: None,
            ssh_agent_confirm: None,
            quick_unlock: None,
            client_cert_path: None,
            client_key_path: None,
        }
    }

    /// The daemon must be told, not just the config file written.
    ///
    /// `ConfigManager::update_config` persists `config.json` and sends nothing;
    /// the engine's own CLI dispatches `set_auto_lock` and `ssh_agent_apply`
    /// afterwards. Without those the setting appears to save and the running
    /// daemon keeps the old policy until it restarts.
    #[test]
    fn saving_the_auto_lock_notifies_the_daemon() {
        let home = tempfile::tempdir().unwrap();
        let _config = ConfigHome::new(home.path());

        let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Value>::new()));
        let recorder = seen.clone();
        let _seam = crate::daemon::test_seam::set(move |action: Value| {
            recorder.borrow_mut().push(action.clone());
            Some(json!({ "ok": true }))
        });

        let mut input = base_input();
        input.auto_lock_minutes = Some(30);
        let snapshot = InProcess.update(input);
        assert!(snapshot.error.is_none(), "the config write must succeed");

        let sent = seen.borrow();
        let auto_lock = sent
            .iter()
            .find(|action| action["action"] == "set_auto_lock")
            .expect("set_auto_lock must be sent after the config write");
        assert_eq!(
            auto_lock["auto_lock_minutes"], 30,
            "the daemon is sent the setting in the unit the config stores it in"
        );
    }

    /// Enabling or disabling the SSH agent must reach the agent, too.
    #[test]
    fn saving_the_ssh_agent_notifies_the_daemon() {
        let home = tempfile::tempdir().unwrap();
        let _config = ConfigHome::new(home.path());

        let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Value>::new()));
        let recorder = seen.clone();
        let _seam = crate::daemon::test_seam::set(move |action: Value| {
            recorder.borrow_mut().push(action.clone());
            Some(json!({ "ok": true }))
        });

        let mut input = base_input();
        input.ssh_agent_enabled = Some(true);
        let snapshot = InProcess.update(input);
        assert!(snapshot.error.is_none());

        assert!(
            seen.borrow()
                .iter()
                .any(|action| action["action"] == "ssh_agent_apply"),
            "ssh_agent_apply must be sent when the agent toggle changes"
        );
    }

    /// A setting the daemon does not police must not wake it.
    #[test]
    fn saving_an_unrelated_setting_sends_nothing() {
        let home = tempfile::tempdir().unwrap();
        let _config = ConfigHome::new(home.path());

        let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Value>::new()));
        let recorder = seen.clone();
        let _seam = crate::daemon::test_seam::set(move |action: Value| {
            recorder.borrow_mut().push(action.clone());
            Some(json!({ "ok": true }))
        });

        let mut input = base_input();
        input.clipboard_clear_seconds = Some(45);
        let snapshot = InProcess.update(input);
        assert!(snapshot.error.is_none());

        let sent = seen.borrow();
        assert!(
            sent.iter().all(|action| action["action"] != "set_auto_lock"
                && action["action"] != "ssh_agent_apply"
                && action["action"] != "set_quick_unlock"),
            "clipboard_clear_seconds needs no daemon action, got {sent:?}"
        );
    }

    fn ready_system_auth() -> SystemAuthReadiness {
        SystemAuthReadiness {
            polkit: crate::polkit::PolkitReadiness {
                pkcheck_installed: true,
                policy_registered: true,
                bundled_policy: Some(std::path::PathBuf::from("/opt/app/bundled.policy")),
            },
            macos: crate::system_auth::MacOsSystemAuthProbe {
                daemon_capable: true,
                local_auth_available: true,
                unavailable_reason: None,
            },
        }
    }

    /// Toggling Quick Unlock must notify the running daemon immediately so
    /// enabling takes effect for the next Soft Lock and disabling wipes any
    /// retained user key.
    #[test]
    fn saving_quick_unlock_notifies_the_daemon() {
        let home = tempfile::tempdir().unwrap();
        let _config = ConfigHome::new(home.path());
        let _polkit = crate::polkit::test_seam::set(|| {
            crate::polkit::PolicyRegisterOutcome::AlreadyRegistered
        });
        let _system_auth = crate::system_auth::test_seam::set(|_| ready_system_auth());

        let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Value>::new()));
        let recorder = seen.clone();
        let _seam = crate::daemon::test_seam::set(move |action: Value| {
            recorder.borrow_mut().push(action.clone());
            Some(json!({ "ok": true }))
        });

        let mut enable = base_input();
        enable.quick_unlock = Some(true);
        let snapshot = InProcess.update(enable);
        assert!(
            snapshot.error.is_none(),
            "enabling quick_unlock must succeed"
        );
        assert!(snapshot.config.quick_unlock);

        let mut disable = base_input();
        disable.quick_unlock = Some(false);
        let snapshot = InProcess.update(disable);
        assert!(
            snapshot.error.is_none(),
            "disabling quick_unlock must succeed"
        );
        assert!(!snapshot.config.quick_unlock);

        let sent = seen.borrow();
        let quick_unlock_actions: Vec<&Value> = sent
            .iter()
            .filter(|action| action["action"] == "set_quick_unlock")
            .collect();
        assert_eq!(
            quick_unlock_actions.len(),
            2,
            "expected two set_quick_unlock dispatches, got {sent:?}"
        );
        assert_eq!(quick_unlock_actions[0]["enabled"], true);
        assert_eq!(quick_unlock_actions[1]["enabled"], false);
    }

    /// When the daemon is stopped or rejects `set_quick_unlock`, the setting
    /// still persists to disk and a warning is recorded in diagnostics logs.
    #[test]
    fn saving_quick_unlock_persists_and_warns_when_daemon_fails() {
        let home = tempfile::tempdir().unwrap();
        let _config = ConfigHome::new(home.path());
        let _polkit = crate::polkit::test_seam::set(|| {
            crate::polkit::PolicyRegisterOutcome::AlreadyRegistered
        });
        let _system_auth = crate::system_auth::test_seam::set(|_| ready_system_auth());

        let count_warnings = |logs: &[String]| {
            logs.iter()
                .filter(|line| {
                    line.contains("[WARN]")
                        && line.contains("[app:settings]")
                        && line.contains("Quick Unlock")
                })
                .count()
        };

        let before_stopped = count_warnings(&crate::diagnostics::recent_logs());
        {
            let _seam = crate::daemon::test_seam::set(|_action: Value| None);
            let mut input = base_input();
            input.quick_unlock = Some(true);
            let snapshot = InProcess.update(input);
            assert!(snapshot.error.is_none());
            assert!(snapshot.config.quick_unlock);
            assert_eq!(
                count_warnings(&snapshot.diagnostics.logs),
                before_stopped + 1,
                "expected warning log when daemon is stopped"
            );
        }

        let before_rejected = count_warnings(&crate::diagnostics::recent_logs());
        {
            let _seam = crate::daemon::test_seam::set(|action: Value| {
                if action["action"] == "set_quick_unlock" {
                    Some(json!({ "ok": false, "error": "vault locked" }))
                } else {
                    Some(json!({ "ok": true }))
                }
            });
            let mut input = base_input();
            input.quick_unlock = Some(false);
            let snapshot = InProcess.update(input);
            assert!(snapshot.error.is_none());
            assert!(!snapshot.config.quick_unlock);
            assert_eq!(
                count_warnings(&snapshot.diagnostics.logs),
                before_rejected + 1,
                "expected warning log when daemon rejects set_quick_unlock"
            );
        }
    }

    #[test]
    fn enabling_quick_unlock_when_policy_already_registered_persists_without_pkexec() {
        let home = tempfile::tempdir().unwrap();
        let _config = ConfigHome::new(home.path());

        let pkexec_called = std::rc::Rc::new(std::cell::Cell::new(false));
        let pkexec_flag = pkexec_called.clone();
        let _polkit = crate::polkit::test_seam::set(move || {
            let readiness = crate::polkit::PolkitReadiness {
                pkcheck_installed: true,
                policy_registered: true,
                bundled_policy: Some(std::path::PathBuf::from("/opt/app/bundled.policy")),
            };
            crate::polkit::ensure_policy_registered_with(
                crate::host::Host::Linux,
                &readiness,
                |_, _| {
                    pkexec_flag.set(true);
                    Ok(())
                },
            )
        });

        let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Value>::new()));
        let recorder = seen.clone();
        let _daemon = crate::daemon::test_seam::set(move |action: Value| {
            recorder.borrow_mut().push(action);
            Some(json!({ "ok": true }))
        });

        let mut input = base_input();
        input.quick_unlock = Some(true);
        let snapshot = real_update_for_host(Host::Linux, input);

        assert!(snapshot.error.is_none());
        assert!(snapshot.config.quick_unlock);
        assert!(
            !pkexec_called.get(),
            "pkexec must not run when already registered"
        );
        assert!(
            seen.borrow()
                .iter()
                .any(|action| action["action"] == "set_quick_unlock" && action["enabled"] == true)
        );
    }

    #[test]
    fn enabling_quick_unlock_invokes_pkexec_and_persists_on_authorization() {
        let home = tempfile::tempdir().unwrap();
        let _config = ConfigHome::new(home.path());

        let pkexec_called = std::rc::Rc::new(std::cell::Cell::new(false));
        let pkexec_flag = pkexec_called.clone();
        let _polkit = crate::polkit::test_seam::set(move || {
            let readiness = crate::polkit::PolkitReadiness {
                pkcheck_installed: true,
                policy_registered: false,
                bundled_policy: Some(std::path::PathBuf::from("/opt/app/bundled.policy")),
            };
            crate::polkit::ensure_policy_registered_with(
                crate::host::Host::Linux,
                &readiness,
                |_, _| {
                    pkexec_flag.set(true);
                    Ok(())
                },
            )
        });

        let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Value>::new()));
        let recorder = seen.clone();
        let _daemon = crate::daemon::test_seam::set(move |action: Value| {
            recorder.borrow_mut().push(action);
            Some(json!({ "ok": true }))
        });

        let mut input = base_input();
        input.quick_unlock = Some(true);
        let snapshot = real_update_for_host(Host::Linux, input);

        assert!(snapshot.error.is_none());
        assert!(snapshot.config.quick_unlock);
        assert!(
            pkexec_called.get(),
            "pkexec must run on false -> true when policy is missing"
        );
        assert!(
            seen.borrow()
                .iter()
                .any(|action| action["action"] == "set_quick_unlock" && action["enabled"] == true)
        );
    }

    #[test]
    fn enabling_quick_unlock_refuses_to_persist_when_pkexec_cancelled_or_failed() {
        let home = tempfile::tempdir().unwrap();
        let _config = ConfigHome::new(home.path());

        let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Value>::new()));
        let recorder = seen.clone();
        let _daemon = crate::daemon::test_seam::set(move |action: Value| {
            recorder.borrow_mut().push(action);
            Some(json!({ "ok": true }))
        });

        {
            let _polkit = crate::polkit::test_seam::set(|| {
                let readiness = crate::polkit::PolkitReadiness {
                    pkcheck_installed: true,
                    policy_registered: false,
                    bundled_policy: Some(std::path::PathBuf::from("/opt/app/bundled.policy")),
                };
                crate::polkit::ensure_policy_registered_with(
                    crate::host::Host::Linux,
                    &readiness,
                    |_, _| Err(crate::polkit::PolicyExecError::Cancelled),
                )
            });

            let mut input = base_input();
            input.quick_unlock = Some(true);
            let snapshot = real_update_for_host(Host::Linux, input);

            assert!(
                snapshot
                    .error
                    .as_deref()
                    .unwrap_or_default()
                    .contains("cancelled"),
                "expected cancellation error, got {:?}",
                snapshot.error
            );
            assert!(
                !snapshot.config.quick_unlock,
                "cancelled pkexec must refuse to persist quick_unlock: true"
            );
            assert!(
                !load_config().quick_unlock,
                "config on disk must remain false after cancelled pkexec"
            );
        }

        {
            let _polkit = crate::polkit::test_seam::set(|| {
                let readiness = crate::polkit::PolkitReadiness {
                    pkcheck_installed: true,
                    policy_registered: false,
                    bundled_policy: Some(std::path::PathBuf::from("/opt/app/bundled.policy")),
                };
                crate::polkit::ensure_policy_registered_with(
                    crate::host::Host::Linux,
                    &readiness,
                    |_, _| {
                        Err(crate::polkit::PolicyExecError::Failed(
                            "authorization denied".to_string(),
                        ))
                    },
                )
            });

            let mut input = base_input();
            input.quick_unlock = Some(true);
            let snapshot = real_update_for_host(Host::Linux, input);

            assert_eq!(snapshot.error.as_deref(), Some("authorization denied"));
            assert!(!snapshot.config.quick_unlock);
            assert!(!load_config().quick_unlock);
        }

        assert!(
            seen.borrow()
                .iter()
                .all(|action| action["action"] != "set_quick_unlock"),
            "failed/cancelled registration must not dispatch set_quick_unlock"
        );
    }

    #[test]
    fn enabling_quick_unlock_refuses_to_persist_when_prerequisites_missing() {
        let home = tempfile::tempdir().unwrap();
        let _config = ConfigHome::new(home.path());

        let pkexec_called = std::rc::Rc::new(std::cell::Cell::new(false));
        let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Value>::new()));
        let recorder = seen.clone();
        let _daemon = crate::daemon::test_seam::set(move |action: Value| {
            recorder.borrow_mut().push(action);
            Some(json!({ "ok": true }))
        });

        for readiness in [
            crate::polkit::PolkitReadiness {
                pkcheck_installed: false,
                policy_registered: false,
                bundled_policy: Some(std::path::PathBuf::from("/opt/app/bundled.policy")),
            },
            crate::polkit::PolkitReadiness {
                pkcheck_installed: true,
                policy_registered: false,
                bundled_policy: None,
            },
        ] {
            let flag = pkexec_called.clone();
            let _polkit = crate::polkit::test_seam::set(move || {
                crate::polkit::ensure_policy_registered_with(
                    crate::host::Host::Linux,
                    &readiness,
                    |_, _| {
                        flag.set(true);
                        Ok(())
                    },
                )
            });

            let mut input = base_input();
            input.quick_unlock = Some(true);
            let snapshot = real_update_for_host(Host::Linux, input);

            assert!(snapshot.error.is_some());
            assert!(!snapshot.config.quick_unlock);
            assert!(!load_config().quick_unlock);
        }

        assert!(!pkexec_called.get());
        assert!(
            seen.borrow()
                .iter()
                .all(|action| action["action"] != "set_quick_unlock")
        );
    }

    #[test]
    fn saving_settings_when_quick_unlock_already_enabled_does_not_invoke_pkexec() {
        let home = tempfile::tempdir().unwrap();
        let _config = ConfigHome::new(home.path());
        let _daemon = crate::daemon::test_seam::set(|_action: Value| Some(json!({ "ok": true })));

        // First persist quick_unlock = true while registered.
        {
            let _polkit = crate::polkit::test_seam::set(|| {
                crate::polkit::PolicyRegisterOutcome::AlreadyRegistered
            });
            let mut input = base_input();
            input.quick_unlock = Some(true);
            let snapshot = real_update_for_host(Host::Linux, input);
            assert!(snapshot.error.is_none());
            assert!(snapshot.config.quick_unlock);
        }

        // Now simulate missing policy: saving settings again (even with quick_unlock: Some(true))
        // is not a false -> true transition and must not invoke pkexec.
        let registration_called = std::rc::Rc::new(std::cell::Cell::new(false));
        let flag = registration_called.clone();
        let _polkit = crate::polkit::test_seam::set(move || {
            flag.set(true);
            crate::polkit::PolicyRegisterOutcome::Cancelled("unexpected prompt".to_string())
        });

        let mut input = base_input();
        input.quick_unlock = Some(true);
        input.clipboard_clear_seconds = Some(60);
        let snapshot = real_update_for_host(Host::Linux, input);

        assert!(snapshot.error.is_none());
        assert!(snapshot.config.quick_unlock);
        assert_eq!(snapshot.config.clipboard_clear_seconds, 60);
        assert!(
            !registration_called.get(),
            "already-enabled quick_unlock must not trigger pkexec on save"
        );
    }

    /// `SettingsModal` always submits the full draft, including the current
    /// `quick_unlock` value. Saving an unrelated setting when `quick_unlock`
    /// has not changed must not dispatch `set_quick_unlock` to the daemon.
    #[test]
    fn saving_unchanged_quick_unlock_does_not_notify_daemon() {
        let home = tempfile::tempdir().unwrap();
        let _config = ConfigHome::new(home.path());
        let _polkit = crate::polkit::test_seam::set(|| {
            crate::polkit::PolicyRegisterOutcome::AlreadyRegistered
        });
        let _system_auth = crate::system_auth::test_seam::set(|_| ready_system_auth());

        let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Value>::new()));
        let recorder = seen.clone();
        let _seam = crate::daemon::test_seam::set(move |action: Value| {
            recorder.borrow_mut().push(action);
            Some(json!({ "ok": true }))
        });

        // Current value is `false`: sending `quick_unlock = Some(false)` with
        // an unrelated change must not dispatch `set_quick_unlock`.
        let mut unchanged_false = base_input();
        unchanged_false.quick_unlock = Some(false);
        unchanged_false.clipboard_clear_seconds = Some(45);
        let snapshot = InProcess.update(unchanged_false);
        assert!(snapshot.error.is_none());
        assert!(!snapshot.config.quick_unlock);
        assert!(
            seen.borrow()
                .iter()
                .all(|action| action["action"] != "set_quick_unlock"),
            "unchanged quick_unlock=false must not dispatch set_quick_unlock, got {:?}",
            seen.borrow()
        );

        // Enable quick_unlock (`false -> true`), which dispatches once.
        let mut enable = base_input();
        enable.quick_unlock = Some(true);
        let snapshot = InProcess.update(enable);
        assert!(snapshot.error.is_none());
        assert!(snapshot.config.quick_unlock);
        seen.borrow_mut().clear();

        // Current value is `true`: sending `quick_unlock = Some(true)` with
        // an unrelated change must not dispatch `set_quick_unlock`.
        let mut unchanged_true = base_input();
        unchanged_true.quick_unlock = Some(true);
        unchanged_true.clipboard_clear_seconds = Some(60);
        let snapshot = InProcess.update(unchanged_true);
        assert!(snapshot.error.is_none());
        assert!(snapshot.config.quick_unlock);
        assert_eq!(snapshot.config.clipboard_clear_seconds, 60);
        assert!(
            seen.borrow()
                .iter()
                .all(|action| action["action"] != "set_quick_unlock"),
            "unchanged quick_unlock=true must not dispatch set_quick_unlock, got {:?}",
            seen.borrow()
        );
    }

    #[test]
    fn macos_quick_unlock_gate_allows_ready_and_rejects_upgrade_or_unavailable() {
        let ready = SystemAuthReadiness {
            polkit: crate::polkit::PolkitReadiness {
                pkcheck_installed: false,
                policy_registered: false,
                bundled_policy: None,
            },
            macos: crate::system_auth::MacOsSystemAuthProbe {
                daemon_capable: true,
                local_auth_available: true,
                unavailable_reason: None,
            },
        };
        assert!(gate_macos_quick_unlock_enablement(false, Some(true), &ready).is_ok());

        let upgrade = SystemAuthReadiness {
            polkit: ready.polkit.clone(),
            macos: crate::system_auth::MacOsSystemAuthProbe {
                daemon_capable: false,
                local_auth_available: true,
                unavailable_reason: None,
            },
        };
        let err = gate_macos_quick_unlock_enablement(false, Some(true), &upgrade).unwrap_err();
        assert!(err.contains("macos_quick_unlock"));
        // Turning Quick Unlock OFF must always be permitted even on an older daemon.
        assert!(gate_macos_quick_unlock_enablement(true, Some(false), &upgrade).is_ok());

        let unavailable = SystemAuthReadiness {
            polkit: ready.polkit.clone(),
            macos: crate::system_auth::MacOsSystemAuthProbe {
                daemon_capable: true,
                local_auth_available: false,
                unavailable_reason: Some("Background session (LAError -1004)".to_string()),
            },
        };
        let err = gate_macos_quick_unlock_enablement(false, Some(true), &unavailable).unwrap_err();
        assert!(err.contains("LAError -1004"));
    }

    #[test]
    fn real_update_on_macos_gates_quick_unlock_on_system_auth_readiness() {
        let home = tempfile::tempdir().unwrap();
        let _config = ConfigHome::new(home.path());

        let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Value>::new()));
        let recorder = seen.clone();
        let _daemon = crate::daemon::test_seam::set(move |action: Value| {
            recorder.borrow_mut().push(action);
            Some(json!({ "ok": true }))
        });

        {
            let _system_auth = crate::system_auth::test_seam::set(|_| SystemAuthReadiness {
                polkit: crate::polkit::PolkitReadiness {
                    pkcheck_installed: false,
                    policy_registered: false,
                    bundled_policy: None,
                },
                macos: crate::system_auth::MacOsSystemAuthProbe {
                    daemon_capable: false,
                    local_auth_available: true,
                    unavailable_reason: None,
                },
            });

            let mut enable = base_input();
            enable.quick_unlock = Some(true);
            let snapshot = real_update_for_host(Host::MacOs, enable);
            assert!(
                snapshot
                    .error
                    .as_deref()
                    .unwrap_or_default()
                    .contains("macos_quick_unlock"),
                "expected capability error, got {:?}",
                snapshot.error
            );
            assert!(!snapshot.config.quick_unlock);
            assert!(!load_config().quick_unlock);
            assert!(
                seen.borrow()
                    .iter()
                    .all(|action| action["action"] != "set_quick_unlock"),
                "blocked macOS Quick Unlock must not notify daemon"
            );
        }

        {
            let _system_auth = crate::system_auth::test_seam::set(|_| ready_system_auth());

            let mut enable = base_input();
            enable.quick_unlock = Some(true);
            let snapshot = real_update_for_host(Host::MacOs, enable);
            assert!(snapshot.error.is_none());
            assert!(snapshot.config.quick_unlock);
            assert!(load_config().quick_unlock);
            assert!(
                seen.borrow()
                    .iter()
                    .any(|action| action["action"] == "set_quick_unlock"
                        && action["enabled"] == true)
            );
        }
    }
}
