//! macOS Keychain Readiness probing and explicit unlock boundary.
//!
//! Startup gating, Dependency Check, and Settings diagnostics share this module
//! so host readiness checks and native `SecKeychainUnlock` calls stay
//! consistent and deterministically testable on both Linux and macOS CI without
//! ever prompting the real Keychain during automated tests.

use omawarden::keyring::{
    ERR_SEC_AUTH_FAILED, ERR_SEC_INTERACTION_NOT_ALLOWED, ERR_SEC_USER_CANCELED, KeychainReadiness,
    KeychainReadinessState, MACOS_KEYCHAIN_UNLOCK_COMMAND, probe_macos_keychain_readiness,
    unlock_macos_keychain, unlock_macos_keychain_with_password,
};

use crate::diagnostics::{LogLevel, push_log};
use crate::host::Host;
use crate::{KeychainReadinessStateView, KeychainReadinessView, MockState, with_mock};

/// Default human-readable detail strings used by mock mode when a test does not
/// supply a custom `keychainDetail`.
pub(crate) const READY_DETAIL: &str = "macOS login Keychain is unlocked and ready.";
pub(crate) const LOCKED_DETAIL: &str = "The macOS login Keychain is locked. Unlock it before signing in so Omawarden can store session tokens securely.";
pub(crate) const INTERACTION_NOT_ALLOWED_DETAIL: &str = "macOS blocks Keychain unlock prompts in non-interactive background sessions (OSStatus -25308: User interaction is not allowed.). Unlock the login Keychain from a terminal, then click Re-check.";
pub(crate) const USER_CANCELED_DETAIL: &str = "macOS Keychain unlock was canceled (OSStatus -128). Unlock the login Keychain before signing in.";

/// The macOS Keychain adapter seam used by the bridge.
pub(crate) trait KeychainEngine {
    /// Passively probes Keychain Readiness without writing or prompting.
    fn readiness(&self) -> KeychainReadinessView;

    /// Triggers an explicit macOS Keychain unlock in an interactive `Aqua` session.
    fn unlock(&self) -> KeychainReadinessView;

    /// Unlocks the macOS login Keychain directly using the user's macOS login password
    /// (works in both `Aqua` and non-interactive `Background` sessions).
    fn unlock_with_password(&self, password: &str) -> KeychainReadinessView;
}

/// The real adapter backed by `omawarden::keyring`.
pub(crate) struct InProcess;

impl KeychainEngine for InProcess {
    fn readiness(&self) -> KeychainReadinessView {
        probe_readiness(Host::current())
    }

    fn unlock(&self) -> KeychainReadinessView {
        unlock_keychain(Host::current())
    }

    fn unlock_with_password(&self, password: &str) -> KeychainReadinessView {
        unlock_keychain_with_password(Host::current(), password)
    }
}

/// The mock adapter backed by process-wide mock state.
pub(crate) struct Mock;

impl KeychainEngine for Mock {
    fn readiness(&self) -> KeychainReadinessView {
        with_mock(|state| mock_readiness(state))
    }

    fn unlock(&self) -> KeychainReadinessView {
        with_mock(mock_unlock)
    }

    fn unlock_with_password(&self, password: &str) -> KeychainReadinessView {
        with_mock(|state| mock_unlock_with_password(state, password))
    }
}

/// Parses a JSON string into a [`KeychainReadinessStateView`].
pub(crate) fn parse_state(value: &str) -> Option<KeychainReadinessStateView> {
    match value {
        "ready" => Some(KeychainReadinessStateView::Ready),
        "locked" => Some(KeychainReadinessStateView::Locked),
        "interactionNotAllowed" | "interaction_not_allowed" => {
            Some(KeychainReadinessStateView::InteractionNotAllowed)
        }
        "unsupported" => Some(KeychainReadinessStateView::Unsupported),
        _ => None,
    }
}

/// Converts an engine [`KeychainReadiness`] into the bridge view for `host`.
pub(crate) fn from_engine(host: Host, readiness: KeychainReadiness) -> KeychainReadinessView {
    if host != Host::MacOs {
        return unsupported_view();
    }
    let state = match readiness.state {
        KeychainReadinessState::Ready => KeychainReadinessStateView::Ready,
        KeychainReadinessState::Locked => KeychainReadinessStateView::Locked,
        KeychainReadinessState::InteractionNotAllowed => {
            KeychainReadinessStateView::InteractionNotAllowed
        }
        KeychainReadinessState::Unsupported => KeychainReadinessStateView::Unsupported,
    };
    let unlock_command = matches!(
        state,
        KeychainReadinessStateView::Locked | KeychainReadinessStateView::InteractionNotAllowed
    )
    .then(|| MACOS_KEYCHAIN_UNLOCK_COMMAND.to_string());
    KeychainReadinessView {
        state,
        os_status: readiness.os_status,
        detail: readiness.detail,
        unlock_command,
    }
}

/// Returns the canonical `unsupported` view for non-macOS hosts.
pub(crate) fn unsupported_view() -> KeychainReadinessView {
    KeychainReadinessView {
        state: KeychainReadinessStateView::Unsupported,
        os_status: None,
        detail: KeychainReadiness::unsupported().detail,
        unlock_command: None,
    }
}

/// Returns `readiness.detail`, appending the formatted `OSStatus` when one is
/// applicable (defaulting to `-25308` for `InteractionNotAllowed`) and not
/// already present in `detail`.
pub(crate) fn format_readiness_detail_with_os_status(readiness: &KeychainReadinessView) -> String {
    let code = match readiness.state {
        KeychainReadinessStateView::InteractionNotAllowed => readiness
            .os_status
            .or(Some(ERR_SEC_INTERACTION_NOT_ALLOWED)),
        _ => readiness.os_status,
    };
    match code {
        Some(status) if !readiness.detail.contains(&format!("OSStatus {status}")) => format!(
            "{} ({})",
            readiness.detail,
            omawarden::keyring::format_os_status(status)
        ),
        _ => readiness.detail.clone(),
    }
}

/// Whether startup must pause on the Dependency Check gate for `host` and `readiness`.
///
/// Only macOS `locked` and `interactionNotAllowed` states gate startup.
/// macOS `ready` and Linux `unsupported` proceed immediately with zero prompts or delay.
pub(crate) fn should_gate_startup(host: Host, readiness: &KeychainReadinessView) -> bool {
    host == Host::MacOs
        && matches!(
            readiness.state,
            KeychainReadinessStateView::Locked | KeychainReadinessStateView::InteractionNotAllowed
        )
}

/// Passively probes Keychain Readiness using an injectable engine probe.
pub(crate) fn probe_readiness_with<F>(host: Host, probe: F) -> KeychainReadinessView
where
    F: FnOnce() -> KeychainReadiness,
{
    if host != Host::MacOs {
        return unsupported_view();
    }
    from_engine(host, probe())
}

/// Passively probes Keychain Readiness on `host`.
pub(crate) fn probe_readiness(host: Host) -> KeychainReadinessView {
    probe_readiness_with(host, probe_macos_keychain_readiness)
}

/// Attempts an explicit Keychain unlock using an injectable engine unlock function.
pub(crate) fn unlock_with<F>(host: Host, unlock: F) -> KeychainReadinessView
where
    F: FnOnce() -> KeychainReadiness,
{
    if host != Host::MacOs {
        return unsupported_view();
    }
    from_engine(host, unlock())
}

/// Attempts an explicit macOS Keychain unlock and logs non-ready outcomes.
pub(crate) fn unlock_keychain(host: Host) -> KeychainReadinessView {
    log_unlock_outcome(unlock_with(host, unlock_macos_keychain))
}

/// Attempts a password-based macOS Keychain unlock and logs non-ready outcomes without
/// ever recording the supplied password.
pub(crate) fn unlock_keychain_with_password(host: Host, password: &str) -> KeychainReadinessView {
    log_unlock_outcome(unlock_with(host, || {
        unlock_macos_keychain_with_password(password)
    }))
}

fn log_unlock_outcome(view: KeychainReadinessView) -> KeychainReadinessView {
    match view.state {
        KeychainReadinessStateView::Ready => {
            push_log(LogLevel::Info, "app:keychain", "macOS Keychain unlocked");
        }
        KeychainReadinessStateView::Locked | KeychainReadinessStateView::InteractionNotAllowed => {
            let status_suffix = view
                .os_status
                .map(|code| format!(" (OSStatus {code})"))
                .unwrap_or_default();
            push_log(
                LogLevel::Warn,
                "app:keychain",
                &format!(
                    "macOS Keychain unlock did not reach ready{status_suffix}: {}",
                    view.detail
                ),
            );
        }
        KeychainReadinessStateView::Unsupported => {}
    }
    view
}

/// Derives mock [`KeychainReadinessView`] from [`MockState`].
pub(crate) fn mock_readiness(state: &MockState) -> KeychainReadinessView {
    if state.host != Host::MacOs {
        return unsupported_view();
    }
    let resolved = state
        .keychain_readiness
        .unwrap_or(KeychainReadinessStateView::Ready);
    build_mock_view(
        resolved,
        state.keychain_os_status,
        state.keychain_detail.as_deref(),
    )
}

/// Simulates an explicit macOS Keychain unlock against [`MockState`].
pub(crate) fn mock_unlock(state: &mut MockState) -> KeychainReadinessView {
    if state.host != Host::MacOs {
        return unsupported_view();
    }
    let current = state
        .keychain_readiness
        .unwrap_or(KeychainReadinessStateView::Ready);
    match current {
        KeychainReadinessStateView::Ready => build_mock_view(
            KeychainReadinessStateView::Ready,
            None,
            state.keychain_detail.as_deref(),
        ),
        KeychainReadinessStateView::InteractionNotAllowed => build_mock_view(
            KeychainReadinessStateView::InteractionNotAllowed,
            state
                .keychain_os_status
                .or(Some(ERR_SEC_INTERACTION_NOT_ALLOWED)),
            state.keychain_detail.as_deref(),
        ),
        KeychainReadinessStateView::Unsupported => unsupported_view(),
        KeychainReadinessStateView::Locked => {
            let next = state
                .keychain_unlock_result
                .unwrap_or(KeychainReadinessStateView::Ready);
            state.keychain_readiness = Some(next);
            match next {
                KeychainReadinessStateView::Ready => {
                    state.keychain_os_status = None;
                    state.keychain_detail = None;
                    state.record_log(LogLevel::Info, "app:keychain", "macOS Keychain unlocked");
                    build_mock_view(KeychainReadinessStateView::Ready, None, None)
                }
                KeychainReadinessStateView::Locked => {
                    let code = state.keychain_os_status.unwrap_or(ERR_SEC_USER_CANCELED);
                    let detail = state
                        .keychain_detail
                        .clone()
                        .unwrap_or_else(|| USER_CANCELED_DETAIL.to_string());
                    state.keychain_os_status = Some(code);
                    state.keychain_detail = Some(detail.clone());
                    state.record_log(
                        LogLevel::Warn,
                        "app:keychain",
                        &format!("macOS Keychain unlock canceled (OSStatus {code})"),
                    );
                    build_mock_view(
                        KeychainReadinessStateView::Locked,
                        Some(code),
                        Some(&detail),
                    )
                }
                KeychainReadinessStateView::InteractionNotAllowed => {
                    let code = state
                        .keychain_os_status
                        .unwrap_or(ERR_SEC_INTERACTION_NOT_ALLOWED);
                    state.keychain_os_status = Some(code);
                    state.record_log(
                        LogLevel::Warn,
                        "app:keychain",
                        &format!(
                            "macOS Keychain unlock blocked in background session (OSStatus {code})"
                        ),
                    );
                    build_mock_view(
                        KeychainReadinessStateView::InteractionNotAllowed,
                        Some(code),
                        state.keychain_detail.as_deref(),
                    )
                }
                KeychainReadinessStateView::Unsupported => unsupported_view(),
            }
        }
    }
}

/// Simulates a password-based macOS Keychain unlock against [`MockState`].
pub(crate) fn mock_unlock_with_password(
    state: &mut MockState,
    password: &str,
) -> KeychainReadinessView {
    if state.host != Host::MacOs {
        return unsupported_view();
    }
    let current = state
        .keychain_readiness
        .unwrap_or(KeychainReadinessStateView::Ready);
    match current {
        KeychainReadinessStateView::Ready => build_mock_view(
            KeychainReadinessStateView::Ready,
            None,
            state.keychain_detail.as_deref(),
        ),
        KeychainReadinessStateView::Unsupported => unsupported_view(),
        KeychainReadinessStateView::Locked | KeychainReadinessStateView::InteractionNotAllowed => {
            if password.is_empty() {
                let detail = "Enter your macOS login password to unlock the login Keychain.";
                state.keychain_detail = Some(detail.to_string());
                return build_mock_view(current, state.keychain_os_status, Some(detail));
            }
            let next = state
                .keychain_unlock_result
                .unwrap_or(KeychainReadinessStateView::Ready);
            if next == KeychainReadinessStateView::Ready {
                state.keychain_readiness = Some(KeychainReadinessStateView::Ready);
                state.keychain_os_status = None;
                state.keychain_detail = None;
                state.record_log(LogLevel::Info, "app:keychain", "macOS Keychain unlocked");
                build_mock_view(KeychainReadinessStateView::Ready, None, None)
            } else {
                let code = state.keychain_os_status.unwrap_or(ERR_SEC_AUTH_FAILED);
                let detail = state.keychain_detail.clone().unwrap_or_else(|| {
                    format!(
                        "Incorrect macOS login password (OSStatus {code}). Try again to unlock the login Keychain."
                    )
                });
                state.keychain_os_status = Some(code);
                state.keychain_detail = Some(detail.clone());
                state.record_log(
                    LogLevel::Warn,
                    "app:keychain",
                    &format!("macOS Keychain password unlock failed (OSStatus {code})"),
                );
                build_mock_view(current, Some(code), Some(&detail))
            }
        }
    }
}

fn build_mock_view(
    state: KeychainReadinessStateView,
    os_status: Option<i32>,
    custom_detail: Option<&str>,
) -> KeychainReadinessView {
    match state {
        KeychainReadinessStateView::Ready => KeychainReadinessView {
            state,
            os_status: None,
            detail: custom_detail.unwrap_or(READY_DETAIL).to_string(),
            unlock_command: None,
        },
        KeychainReadinessStateView::Locked => KeychainReadinessView {
            state,
            os_status,
            detail: custom_detail.unwrap_or(LOCKED_DETAIL).to_string(),
            unlock_command: Some(MACOS_KEYCHAIN_UNLOCK_COMMAND.to_string()),
        },
        KeychainReadinessStateView::InteractionNotAllowed => KeychainReadinessView {
            state,
            os_status: os_status.or(Some(ERR_SEC_INTERACTION_NOT_ALLOWED)),
            detail: custom_detail
                .unwrap_or(INTERACTION_NOT_ALLOWED_DETAIL)
                .to_string(),
            unlock_command: Some(MACOS_KEYCHAIN_UNLOCK_COMMAND.to_string()),
        },
        KeychainReadinessStateView::Unsupported => unsupported_view(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn from_engine_maps_all_four_states_and_unlock_command() {
        let ready = from_engine(Host::MacOs, KeychainReadiness::ready("Unlocked"));
        assert_eq!(ready.state, KeychainReadinessStateView::Ready);
        assert_eq!(ready.os_status, None);
        assert_eq!(ready.unlock_command, None);
        assert!(!should_gate_startup(Host::MacOs, &ready));

        let locked = from_engine(Host::MacOs, KeychainReadiness::locked(None, "Locked"));
        assert_eq!(locked.state, KeychainReadinessStateView::Locked);
        assert_eq!(locked.os_status, None);
        assert_eq!(
            locked.unlock_command.as_deref(),
            Some(MACOS_KEYCHAIN_UNLOCK_COMMAND)
        );
        assert!(should_gate_startup(Host::MacOs, &locked));

        let blocked = from_engine(
            Host::MacOs,
            KeychainReadiness::interaction_not_allowed(
                Some(ERR_SEC_INTERACTION_NOT_ALLOWED),
                "Background session",
            ),
        );
        assert_eq!(
            blocked.state,
            KeychainReadinessStateView::InteractionNotAllowed
        );
        assert_eq!(blocked.os_status, Some(ERR_SEC_INTERACTION_NOT_ALLOWED));
        assert_eq!(
            blocked.unlock_command.as_deref(),
            Some(MACOS_KEYCHAIN_UNLOCK_COMMAND)
        );
        assert!(should_gate_startup(Host::MacOs, &blocked));

        let linux = from_engine(Host::Linux, KeychainReadiness::locked(None, "Locked"));
        assert_eq!(linux.state, KeychainReadinessStateView::Unsupported);
        assert_eq!(linux.os_status, None);
        assert_eq!(linux.unlock_command, None);
        assert!(!should_gate_startup(Host::Linux, &linux));
    }

    #[test]
    fn linux_never_invokes_macos_probe_or_unlock() {
        let called = Cell::new(false);
        let probe_view = probe_readiness_with(Host::Linux, || {
            called.set(true);
            KeychainReadiness::ready("should not run")
        });
        assert_eq!(probe_view.state, KeychainReadinessStateView::Unsupported);
        assert!(!called.get());

        let unlock_view = unlock_with(Host::Linux, || {
            called.set(true);
            KeychainReadiness::ready("should not run")
        });
        assert_eq!(unlock_view.state, KeychainReadinessStateView::Unsupported);
        assert!(!called.get());
    }

    #[test]
    fn mock_unlock_transitions_locked_to_ready_or_stays_locked_on_cancel() {
        let mut state = MockState {
            host: Host::MacOs,
            keychain_readiness: Some(KeychainReadinessStateView::Locked),
            ..Default::default()
        };

        let unlocked = mock_unlock(&mut state);
        assert_eq!(unlocked.state, KeychainReadinessStateView::Ready);
        assert_eq!(
            mock_readiness(&state).state,
            KeychainReadinessStateView::Ready
        );

        // Simulate user canceling the native macOS unlock dialog.
        state.keychain_readiness = Some(KeychainReadinessStateView::Locked);
        state.keychain_unlock_result = Some(KeychainReadinessStateView::Locked);
        let canceled = mock_unlock(&mut state);
        assert_eq!(canceled.state, KeychainReadinessStateView::Locked);
        assert_eq!(canceled.os_status, Some(ERR_SEC_USER_CANCELED));
        assert_eq!(
            mock_readiness(&state).state,
            KeychainReadinessStateView::Locked
        );
    }

    #[test]
    fn mock_unlock_never_prompts_or_transitions_when_interaction_not_allowed() {
        let mut state = MockState {
            host: Host::MacOs,
            keychain_readiness: Some(KeychainReadinessStateView::InteractionNotAllowed),
            ..Default::default()
        };

        let result = mock_unlock(&mut state);
        assert_eq!(
            result.state,
            KeychainReadinessStateView::InteractionNotAllowed
        );
        assert_eq!(result.os_status, Some(ERR_SEC_INTERACTION_NOT_ALLOWED));
        assert_eq!(
            result.unlock_command.as_deref(),
            Some(MACOS_KEYCHAIN_UNLOCK_COMMAND)
        );
    }
}
