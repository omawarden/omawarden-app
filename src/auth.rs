//! Authentication: sign-in, two-factor, locking, and the master-password check.
//!
//! [`AuthEngine`] is the seam. [`InProcess`] drives the real auth manager and
//! the daemon; [`Mock`] drives the process-wide mock state through the same
//! transitions the UI tests assert on.

use serde_json::json;

use crate::diagnostics::{LogLevel, push_log};
use crate::host::Host;
use crate::{
    ActionOutcomeView, AppPhase, AuthActionInput, AuthKind, KeychainReadinessStateView,
    KeychainReadinessView, MockState, TwoFactorChallengeView, TwoFactorProviderView,
    VaultFilterInput, VaultSnapshotView, config_manager, daemon, default_two_factor_providers,
    ensure_app_daemon_running, load_config, vault, with_mock,
};

/// The authentication capabilities the bridge exposes.
pub(crate) trait AuthEngine {
    /// Signs in, unlocks, or answers a two-factor challenge.
    fn authenticate(&self, input: AuthActionInput) -> VaultSnapshotView;

    /// Sends a two-factor verification email.
    fn send_two_factor_email(&self, email: &str, password: &str) -> ActionOutcomeView;

    /// Locks the vault, or logs out of the session when `logout` is set.
    fn lock_or_logout(&self, logout: bool) -> VaultSnapshotView;

    /// Checks the master password without unlocking the daemon.
    fn verify_master_password(&self, password: &str) -> bool;
}

/// The real adapter: the auth manager, the daemon, and the engine's session.
pub(crate) struct InProcess;

impl AuthEngine for InProcess {
    fn authenticate(&self, input: AuthActionInput) -> VaultSnapshotView {
        real_authenticate(input)
    }

    fn send_two_factor_email(&self, email: &str, password: &str) -> ActionOutcomeView {
        real_send_two_factor_email(email, password)
    }

    fn lock_or_logout(&self, logout: bool) -> VaultSnapshotView {
        real_lock_or_logout(logout)
    }

    fn verify_master_password(&self, password: &str) -> bool {
        let storage_mgr = omawarden::storage::StorageManager::default();
        let storage = storage_mgr.load();
        if storage.enc_user_key.is_none() {
            return false;
        }
        storage_mgr.unlock_user_key(password, &storage).is_ok()
    }
}

/// The mock adapter: the process-wide mock state.
pub(crate) struct Mock;

impl AuthEngine for Mock {
    fn authenticate(&self, input: AuthActionInput) -> VaultSnapshotView {
        with_mock(|state| mock_authenticate(state, input))
    }

    fn send_two_factor_email(&self, email: &str, password: &str) -> ActionOutcomeView {
        with_mock(|state| mock_send_two_factor_email(state, email, password))
    }

    fn lock_or_logout(&self, logout: bool) -> VaultSnapshotView {
        with_mock(|state| mock_lock_or_logout(state, logout))
    }

    fn verify_master_password(&self, password: &str) -> bool {
        with_mock(|state| password == state.master_password)
    }
}

/// Trims an optional user-entered code and treats blank input as absent.
///
/// The engine treats `Some("")` as a present new-device code and then omits
/// the two-factor token from the login request, which silently breaks FIDO2.
pub(crate) fn normalize_optional_code(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

/// The auth manager for the current configuration.
pub(crate) fn auth_manager() -> omawarden::auth::AuthManager {
    let config = load_config();
    omawarden::auth::AuthManager::with_config(
        &config.server_url,
        config.identity_url.as_deref(),
        None,
        None,
        Some(config_manager()),
    )
}

/// Persists the user's remember-email choice after a successful sign-in.
fn apply_remember_email(input: &AuthActionInput) {
    let Some(remember) = input.remember_email else {
        return;
    };
    if !matches!(
        input.kind,
        AuthKind::Password | AuthKind::TwoFactor | AuthKind::NewDevice
    ) {
        return;
    }
    let manager = config_manager();
    let mut config = manager.load();
    config.remember_email = remember;
    if remember {
        config.email = input.email.trim().to_lowercase();
    } else {
        config.email.clear();
    }
    let _ = manager.save(&config);
}

/// Why security keys cannot work on `host`, when they cannot.
///
/// The engine discovers a key by parsing `fido2-token -L` and requiring the
/// device node to start with `/dev/hidraw`. macOS has no such node and would
/// need IOKit's HID manager instead, so on macOS `fido2_status` can never leave
/// `tool_not_found` no matter what the user installs. Linux reaches the same
/// status by simply not having libfido2, where installing it does help — which
/// is why the two need saying apart.
pub(crate) fn fido2_unsupported(host: Host) -> Option<String> {
    match host {
        Host::Linux => None,
        Host::MacOs => Some(
            "Security keys need /dev/hidraw, which macOS does not have. Use another method."
                .to_string(),
        ),
    }
}

/// Builds one provider row for the two-factor screen.
///
/// `available` says whether *this host* can complete the provider, not whether
/// the server offers it. FIDO2 is the only one that varies: the engine's device
/// discovery is `/dev/hidraw`-based, so on macOS the row exists but cannot be
/// used, and marking it available there put a dead end in front of the second
/// factor.
pub(crate) fn two_factor_provider_view(id: i32, host: Host) -> TwoFactorProviderView {
    TwoFactorProviderView {
        id: id.max(0) as u32,
        name: match id {
            0 => "authenticator".to_string(),
            1 => "email".to_string(),
            3 => "yubikey".to_string(),
            7 => "fido2".to_string(),
            other => format!("provider-{other}"),
        },
        label: match id {
            0 => "Authenticator App".to_string(),
            1 => "Email".to_string(),
            3 => "YubiKey OTP".to_string(),
            7 => "FIDO2 Security Key".to_string(),
            other => format!("Provider {other}"),
        },
        available: !(id == 7 && fido2_unsupported(host).is_some()),
    }
}

/// Builds the vault snapshot from the in-process authentication result.
fn snapshot_from_auth_result(
    result: &omawarden::auth::AuthResult,
    email: &str,
) -> VaultSnapshotView {
    let two_factor_required = result.two_factor_required.unwrap_or(false);
    let new_device = result.new_device_verification_required.unwrap_or(false);
    let providers = result.two_factor_providers.clone().unwrap_or_default();
    let selected_provider = result
        .two_factor_provider
        .filter(|id| *id >= 0)
        .map(|id| id as u32);

    let mut snapshot = vault::real_snapshot(VaultFilterInput::default());
    if let Some(error) = result.error.clone() {
        snapshot.error = Some(error);
    }
    if two_factor_required {
        snapshot.phase = AppPhase::TwoFactor;
        snapshot.two_factor = Some(TwoFactorChallengeView {
            email: if email.is_empty() {
                snapshot.email.clone()
            } else {
                email.to_string()
            },
            providers: providers
                .into_iter()
                .map(|id| two_factor_provider_view(id, Host::current()))
                .collect(),
            selected_provider: selected_provider.unwrap_or(0),
            fido2_status: result.fido2_status.clone(),
            fido2_unsupported: fido2_unsupported(Host::current()),
            new_device,
        });
    } else if result.ok {
        match result.status.as_deref() {
            Some("locked") => snapshot.phase = AppPhase::Locked,
            Some("unlocked") if snapshot.phase != AppPhase::Unlocked => {
                snapshot.phase = AppPhase::Locked;
                snapshot.error = Some(
                    "The vault was unlocked, but the Omawarden daemon did not start. Try unlocking again."
                        .to_string(),
                );
            }
            _ => {}
        }
    }
    snapshot
}

/// Builds an actionable macOS Keychain sign-in error when `readiness` is
/// `Locked` or `InteractionNotAllowed`. Returns `None` on Linux or when ready.
fn macos_keychain_sign_in_error(host: Host, readiness: &KeychainReadinessView) -> Option<String> {
    if host != Host::MacOs {
        return None;
    }
    match readiness.state {
        KeychainReadinessStateView::Ready | KeychainReadinessStateView::Unsupported => None,
        KeychainReadinessStateView::Locked | KeychainReadinessStateView::InteractionNotAllowed => {
            let detail = crate::keychain::format_readiness_detail_with_os_status(readiness);
            let cmd_hint = match (readiness.state, &readiness.unlock_command) {
                (KeychainReadinessStateView::InteractionNotAllowed, Some(cmd))
                    if !detail.contains(cmd) =>
                {
                    format!(" Unlock it in a terminal with: {cmd}")
                }
                _ => String::new(),
            };
            Some(format!(
                "Failed to store access token in system keyring. {detail}{cmd_hint}"
            ))
        }
    }
}

/// Preserves an engine-provided macOS Keychain explanation verbatim, and
/// enriches a bare generic keyring failure on macOS with live `Keychain Readiness`
/// detail and `OSStatus`. Linux errors pass through unchanged.
fn enrich_macos_keychain_auth_error(
    host: Host,
    error: String,
    readiness: &KeychainReadinessView,
) -> String {
    if host != Host::MacOs {
        return error;
    }
    if error.contains("macOS Keychain") || error.contains("OSStatus") {
        return error;
    }
    if !error.to_ascii_lowercase().contains("keyring") {
        return error;
    }
    macos_keychain_sign_in_error(host, readiness).unwrap_or(error)
}

/// Signs in through the real auth manager, starting the daemon first.
fn real_authenticate(input: AuthActionInput) -> VaultSnapshotView {
    // The engine maps a launch failure into the authentication error, so the
    // screenshot here is only a head start, never the failure path.
    let _ = ensure_app_daemon_running();

    let auth = auth_manager();
    let mut result = match input.kind {
        AuthKind::Password | AuthKind::TwoFactor | AuthKind::NewDevice => {
            let code = input.code.trim();
            auth.login_password(
                &input.email,
                &input.password,
                (!code.is_empty()).then_some(code),
                input.provider.map(|id| id as i32),
                input.new_device_otp.as_deref(),
            )
        }
        AuthKind::ApiKey => auth.login_apikey(&input.client_id, &input.client_secret),
        AuthKind::Unlock => auth.unlock(&input.password),
        AuthKind::QuickUnlock => {
            // The engine keeps quick unlock on the daemon: the polkit
            // check and the retained key live in the daemon state, not in
            // `AuthManager`.
            let response = daemon(json!({ "action": "quick_unlock" })).unwrap_or_else(|| {
                json!({
                    "ok": false,
                    "status": "locked",
                    "error": "The Omawarden daemon is not running. Try again.",
                })
            });
            serde_json::from_value::<omawarden::auth::AuthResult>(response).unwrap_or_else(|_| {
                omawarden::auth::AuthResult {
                    ok: false,
                    status: Some("locked".to_string()),
                    error: Some(
                        "The Omawarden daemon returned an unreadable response.".to_string(),
                    ),
                    ..Default::default()
                }
            })
        }
    };

    if result.ok {
        apply_remember_email(&input);
        let message = match input.kind {
            AuthKind::Unlock | AuthKind::QuickUnlock => "vault unlocked".to_string(),
            kind => format!("authentication succeeded: {kind:?}"),
        };
        push_log(LogLevel::Info, "app:auth", &message);
    } else {
        if let Some(error) = result.error.take() {
            let host = Host::current();
            let enriched = if host == Host::MacOs {
                let readiness = crate::keychain::probe_readiness(host);
                enrich_macos_keychain_auth_error(host, error, &readiness)
            } else {
                error
            };
            result.error = Some(enriched);
        }
        push_log(
            LogLevel::Error,
            "app:auth",
            &format!(
                "authentication failed: {}",
                result.error.as_deref().unwrap_or("unknown error")
            ),
        );
    }
    snapshot_from_auth_result(&result, &input.email)
}

/// Sends a two-factor verification email through the real auth manager.
fn real_send_two_factor_email(email: &str, password: &str) -> ActionOutcomeView {
    match auth_manager().send_two_factor_email(email, password) {
        Ok(()) => ActionOutcomeView {
            ok: true,
            message: "Verification email sent.".to_string(),
            error: None,
        },
        Err(error) => ActionOutcomeView {
            ok: false,
            message: "Could not send the verification email.".to_string(),
            error: Some(error.to_string()),
        },
    }
}

/// Locks or logs out of the real session and purges derived state.
fn real_lock_or_logout(logout: bool) -> VaultSnapshotView {
    let auth = auth_manager();
    let result = if logout { auth.logout() } else { auth.lock() };
    if logout && result.ok {
        vault::clear_pending_item_refreshes();
    }
    push_log(
        LogLevel::Info,
        "app:auth",
        if logout { "signed out" } else { "vault locked" },
    );
    vault::clear_session_state();
    crate::engine::attachments().clean_previews(None);
    vault::real_snapshot(VaultFilterInput::default())
}

/// Finishes a mock sign-in transition, surfacing a macOS Keychain error when
/// the Keychain is locked or non-interactive instead of unlocking the vault.
fn complete_mock_sign_in(state: &mut MockState, on_ready: impl FnOnce(&mut MockState)) {
    if let Some(keychain_error) =
        macos_keychain_sign_in_error(state.host, &crate::keychain::mock_readiness(state))
    {
        state.error = Some(keychain_error);
    } else {
        on_ready(state);
    }
}

/// Applies the mock's sign-in transitions.
fn mock_authenticate(state: &mut MockState, input: AuthActionInput) -> VaultSnapshotView {
    state.error = None;
    match input.kind {
        AuthKind::Password => {
            if input.email.trim().is_empty() || input.password.is_empty() {
                state.error = Some("Email and master password are required.".to_string());
            } else if state.two_factor_required {
                state.email = input.email.clone();
                state.phase = AppPhase::TwoFactor;
                if state.two_factor.is_none() {
                    state.two_factor = Some(TwoFactorChallengeView {
                        email: input.email.clone(),
                        providers: default_two_factor_providers(),
                        selected_provider: 0,
                        fido2_status: None,
                        fido2_unsupported: fido2_unsupported(Host::current()),
                        new_device: false,
                    });
                }
            } else {
                complete_mock_sign_in(state, |state| {
                    state.email = input.email.clone();
                    state.phase = AppPhase::Unlocked;
                    state.settings.email = input.email.clone();
                });
            }
        }
        AuthKind::ApiKey => {
            if input.client_id.trim().is_empty() || input.client_secret.is_empty() {
                state.error = Some("Client ID and client secret are required.".to_string());
            } else if state.two_factor_required {
                state.phase = AppPhase::TwoFactor;
            } else {
                complete_mock_sign_in(state, |state| {
                    state.phase = AppPhase::Unlocked;
                });
            }
        }
        AuthKind::TwoFactor | AuthKind::NewDevice => {
            // Provider 7 is FIDO2: the engine performs the key
            // assertion itself, so no typed code is required.
            let fido2 = input.provider == Some(7);
            if fido2 && input.new_device_otp.is_some() {
                // Mirrors the engine's `newDeviceOtp` branch, which
                // shadows the two-factor token when it is present.
                state.error = Some(
                    "Security key error: the new-device code shadowed the assertion.".to_string(),
                );
            } else if !fido2 && input.code.trim().is_empty() && input.new_device_otp.is_none() {
                state.error = Some("Enter a verification code.".to_string());
            } else {
                complete_mock_sign_in(state, |state| {
                    state.phase = AppPhase::Unlocked;
                    state.two_factor = None;
                });
            }
        }
        AuthKind::Unlock => {
            if input.password.is_empty() {
                state.error = Some("Master password is required.".to_string());
            } else {
                state.phase = AppPhase::Unlocked;
            }
        }
        AuthKind::QuickUnlock => {
            if !state.quick_unlock_ready {
                state.error =
                    Some("Quick unlock is not available. Use your master password.".to_string());
            } else {
                match state.quick_unlock_outcome.as_deref() {
                    Some("denied") => {
                        state.quick_unlock_strikes += 1;
                        if state.quick_unlock_strikes >= 3 {
                            state.quick_unlock_ready = false;
                            state.quick_unlock_strikes = 0;
                        }
                        state.error = Some("System authentication was denied.".to_string());
                    }
                    Some("unavailable") => {
                        state.error =
                            Some("System authentication is unavailable right now.".to_string());
                    }
                    _ => {
                        state.quick_unlock_strikes = 0;
                        state.phase = AppPhase::Unlocked;
                    }
                }
            }
        }
    }
    let outcome = state.error.clone();
    match outcome {
        Some(error) => state.record_log(
            LogLevel::Error,
            "app:auth",
            &format!("authentication failed: {error}"),
        ),
        None => {
            let message = match input.kind {
                AuthKind::Unlock | AuthKind::QuickUnlock => "vault unlocked",
                _ => "authentication succeeded",
            };
            state.record_log(LogLevel::Info, "app:auth", message);
        }
    }
    state.snapshot()
}

/// Answers the mock's two-factor email request.
fn mock_send_two_factor_email(
    _state: &mut MockState,
    email: &str,
    _password: &str,
) -> ActionOutcomeView {
    if email.trim().is_empty() {
        return ActionOutcomeView {
            ok: false,
            message: "Email is required.".to_string(),
            error: Some("Email is required.".to_string()),
        };
    }
    ActionOutcomeView {
        ok: true,
        message: "Verification email sent.".to_string(),
        error: None,
    }
}

/// Applies the mock's lock or logout transition.
fn mock_lock_or_logout(state: &mut MockState, logout: bool) -> VaultSnapshotView {
    state.phase = if logout {
        AppPhase::Login
    } else {
        AppPhase::Locked
    };
    state.selected_cipher_id = None;
    state.ssh_prompt = None;
    state.two_factor = None;
    state.error = None;
    state.trash_details.clear();
    if logout {
        state.email.clear();
        state.items.clear();
        state.last_sync = None;
    }
    state.record_log(
        LogLevel::Info,
        "app:auth",
        if logout { "signed out" } else { "vault locked" },
    );
    state.snapshot()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{KeychainReadinessStateView, KeychainReadinessView};

    fn password_input() -> AuthActionInput {
        AuthActionInput {
            kind: AuthKind::Password,
            email: "user@example.com".to_string(),
            password: "correct horse battery staple".to_string(),
            client_id: String::new(),
            client_secret: String::new(),
            code: String::new(),
            provider: None,
            new_device_otp: None,
            remember_email: None,
        }
    }

    fn locked_view(os_status: Option<i32>) -> KeychainReadinessView {
        KeychainReadinessView {
            state: KeychainReadinessStateView::Locked,
            os_status,
            detail: crate::keychain::LOCKED_DETAIL.to_string(),
            unlock_command: Some(omawarden::keyring::MACOS_KEYCHAIN_UNLOCK_COMMAND.to_string()),
        }
    }

    fn interaction_not_allowed_view() -> KeychainReadinessView {
        KeychainReadinessView {
            state: KeychainReadinessStateView::InteractionNotAllowed,
            os_status: Some(omawarden::keyring::ERR_SEC_INTERACTION_NOT_ALLOWED),
            detail: crate::keychain::INTERACTION_NOT_ALLOWED_DETAIL.to_string(),
            unlock_command: Some(omawarden::keyring::MACOS_KEYCHAIN_UNLOCK_COMMAND.to_string()),
        }
    }

    #[test]
    fn enrich_preserves_engine_actionable_error_and_leaves_linux_unchanged() {
        let engine_msg = "Failed to store access token in system keyring. macOS Keychain cannot prompt in a non-interactive background session (OSStatus -25308: User interaction is not allowed.). Unlock it in a terminal with: security unlock-keychain ~/Library/Keychains/login.keychain-db";
        assert_eq!(
            enrich_macos_keychain_auth_error(
                Host::MacOs,
                engine_msg.to_string(),
                &interaction_not_allowed_view(),
            ),
            engine_msg
        );

        let generic = "Failed to store access token in system keyring.";
        assert_eq!(
            enrich_macos_keychain_auth_error(
                Host::Linux,
                generic.to_string(),
                &interaction_not_allowed_view(),
            ),
            generic
        );

        let enriched_blocked = enrich_macos_keychain_auth_error(
            Host::MacOs,
            generic.to_string(),
            &interaction_not_allowed_view(),
        );
        assert!(enriched_blocked.contains("OSStatus -25308"));
        assert!(enriched_blocked.contains("non-interactive"));
        assert!(enriched_blocked.contains(omawarden::keyring::MACOS_KEYCHAIN_UNLOCK_COMMAND));

        let enriched_locked = enrich_macos_keychain_auth_error(
            Host::MacOs,
            generic.to_string(),
            &locked_view(Some(omawarden::keyring::ERR_SEC_USER_CANCELED)),
        );
        assert!(enriched_locked.contains("locked"));
        assert!(enriched_locked.contains("OSStatus -128"));
    }

    #[test]
    fn mock_macos_sign_in_fails_with_actionable_error_and_sanitized_log_when_keychain_locked() {
        let mut state = MockState {
            host: Host::MacOs,
            phase: AppPhase::Login,
            keychain_readiness: Some(KeychainReadinessStateView::Locked),
            keychain_os_status: Some(omawarden::keyring::ERR_SEC_USER_CANCELED),
            ..Default::default()
        };

        let snapshot = mock_authenticate(&mut state, password_input());
        assert_eq!(snapshot.phase, AppPhase::Login);
        let error = snapshot.error.expect("expected locked keychain error");
        assert!(error.contains("locked"));
        assert!(error.contains("OSStatus -128"));
        assert!(!error.contains("-25308"));
        assert!(state.logs.iter().any(|line| {
            line.contains("[ERROR]")
                && line.contains("[app:auth]")
                && line.contains("OSStatus -128")
        }));
    }

    #[test]
    fn mock_macos_sign_in_fails_with_25308_and_sanitized_log_in_background_session() {
        let mut state = MockState {
            host: Host::MacOs,
            phase: AppPhase::Login,
            keychain_readiness: Some(KeychainReadinessStateView::InteractionNotAllowed),
            ..Default::default()
        };

        let snapshot = mock_authenticate(&mut state, password_input());
        assert_eq!(snapshot.phase, AppPhase::Login);
        let error = snapshot.error.expect("expected -25308 keychain error");
        assert!(error.contains("OSStatus -25308"));
        assert!(error.contains("non-interactive"));
        assert!(error.contains(omawarden::keyring::MACOS_KEYCHAIN_UNLOCK_COMMAND));
        assert!(state.logs.iter().any(|line| {
            line.contains("[ERROR]")
                && line.contains("[app:auth]")
                && line.contains("OSStatus -25308")
                && !line.contains("~/Library/")
        }));
    }

    #[test]
    fn mock_linux_sign_in_is_unchanged_regardless_of_keychain_readiness() {
        let mut state = MockState {
            host: Host::Linux,
            phase: AppPhase::Login,
            keychain_readiness: Some(KeychainReadinessStateView::InteractionNotAllowed),
            ..Default::default()
        };

        let snapshot = mock_authenticate(&mut state, password_input());
        assert_eq!(snapshot.phase, AppPhase::Unlocked);
        assert_eq!(snapshot.error, None);
    }
}
