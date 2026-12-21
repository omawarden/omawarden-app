//! Passive device discovery only. The linked engine owns the assertion and
//! its user-presence timeout. Its synchronous discovery API has no deadline.

use std::io;
use std::sync::Mutex;
use std::time::Duration;

use async_io::Timer;
use async_process::{Child, Command, Stdio};
use futures_lite::{AsyncReadExt, future};
use omawarden::webauthn::Fido2Status;

// Normally the probe is reaped before its promise resolves. If the OS delays
// exit even after kill, retain the handle so neither a retry nor the engine
// can use the device until we can confirm exit without blocking the UI.
static RETIRING: Mutex<Option<Child>> = Mutex::new(None);

pub(crate) fn previous_probe_exited() -> bool {
    reap_if_exited(&mut RETIRING.lock().unwrap_or_else(|e| e.into_inner()))
}

fn reap_if_exited(pending: &mut Option<Child>) -> bool {
    if let Some(child) = pending {
        if !matches!(child.try_status(), Ok(Some(_))) {
            return false;
        }
        *pending = None;
    }
    true
}

pub(crate) async fn check() -> Fido2Status {
    if !previous_probe_exited() {
        return Fido2Status::OtherError;
    }
    let mut command = Command::new("fido2-token");
    command.arg("-L");
    probe(command, Duration::from_secs(2)).await
}

async fn probe(mut command: Command, timeout: Duration) -> Fido2Status {
    let mut child = match command
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
    {
        Ok(child) => child,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Fido2Status::ToolNotFound,
        Err(_) => return Fido2Status::OtherError,
    };

    match collect_probe(&mut child, timeout).await {
        Some(status) => status,
        None => {
            *RETIRING.lock().unwrap_or_else(|e| e.into_inner()) = Some(child);
            Fido2Status::OtherError
        }
    }
}

/// None means the child may still own the device.
async fn collect_probe(child: &mut Child, timeout: Duration) -> Option<Fido2Status> {
    let enumerate = async {
        const LIMIT: u64 = 64 * 1024;
        let mut bytes = Vec::new();
        let mut output = child.stdout.take()?.take(LIMIT + 1);
        output.read_to_end(&mut bytes).await.ok()?;
        if bytes.len() as u64 > LIMIT {
            return None;
        }
        if !child.status().await.ok()?.success() {
            return Some(Fido2Status::OtherError);
        }
        // Match the pinned engine's hidraw device filter.
        let found = String::from_utf8_lossy(&bytes).lines().any(|line| {
            line.trim()
                .split_once(':')
                .is_some_and(|(path, _)| path.starts_with("/dev/hidraw"))
        });
        Some(if found {
            Fido2Status::Available
        } else {
            Fido2Status::NoDevice
        })
    };
    if let Some(status) = future::or(enumerate, deadline(timeout)).await {
        return Some(status);
    }

    // A timeout or a failed/oversized read can leave the process live.
    // kill_on_drop alone can resolve the native promise before exit.
    // The child may have exited between the read and the kill. In either
    // case only the exit status confirms it has released its handles.
    let _ = child.kill();
    future::or(
        async { child.status().await.ok().map(|_| Fido2Status::OtherError) },
        deadline(Duration::from_millis(250)),
    )
    .await
}

async fn deadline(timeout: Duration) -> Option<Fido2Status> {
    Timer::after(timeout).await;
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shell(script: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]);
        command
    }

    #[test]
    fn fido2_requires_success_and_a_hidraw_record() {
        use Fido2Status::*;
        for (command, expected) in [
            (
                Command::new("/nonexistent/omawarden-test/fido2-token"),
                ToolNotFound,
            ),
            (shell("echo '/dev/other: token'"), NoDevice),
            (shell("echo '/dev/hidraw0'"), NoDevice),
            (shell("echo '  /dev/hidraw0: key'"), Available),
            (shell("echo '/dev/hidraw0: key'; exit 1"), OtherError),
            (shell("printf '%070000d' 0"), OtherError),
        ] {
            assert_eq!(
                future::block_on(probe(command, Duration::from_secs(3))),
                expected
            );
        }
    }

    #[test]
    fn retiring_probe_blocks_only_logins_that_can_assert() {
        use crate::{AuthActionInput, AuthKind, OmawardenBridge};

        let _guard = crate::test_state::lock();
        OmawardenBridge::set_mock_mode(true);
        let submit = |kind, provider| {
            OmawardenBridge::authenticate(AuthActionInput {
                kind,
                provider,
                email: "user@example.com".into(),
                password: "test password".into(),
                client_id: String::new(),
                client_secret: String::new(),
                code: String::new(),
                remember_email: None,
                new_device_otp: None,
            })
            .is_some()
        };

        let child = shell("exec /bin/sleep 10")
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        *RETIRING.lock().unwrap() = Some(child);
        let attempts = [
            (AuthKind::Password, None),
            (AuthKind::TwoFactor, Some(7)),
            (AuthKind::TwoFactor, Some(0)),
            (AuthKind::TwoFactor, Some(1)),
            (AuthKind::TwoFactor, Some(3)),
            (AuthKind::NewDevice, Some(0)),
            (AuthKind::ApiKey, None),
            (AuthKind::Unlock, None),
            (AuthKind::QuickUnlock, None),
        ];
        let blocked: Vec<_> = attempts
            .into_iter()
            .filter(|&(kind, provider)| !submit(kind, provider))
            .collect();
        let mut child = RETIRING.lock().unwrap().take().unwrap();
        child.kill().unwrap();
        future::block_on(child.status()).unwrap();

        assert_eq!(
            blocked,
            [(AuthKind::Password, None), (AuthKind::TwoFactor, Some(7))]
        );
        assert!(submit(AuthKind::TwoFactor, Some(7)));
    }

    #[test]
    fn fido2_defers_reuse_until_a_retiring_child_exits() {
        let mut pending = Some(
            shell("exec /bin/sleep 10")
                .kill_on_drop(true)
                .spawn()
                .unwrap(),
        );
        assert!(!reap_if_exited(&mut pending));
        let child = pending.as_mut().unwrap();
        child.kill().unwrap();
        future::block_on(child.status()).unwrap();
        assert!(reap_if_exited(&mut pending));
        assert!(pending.is_none());
    }

    #[test]
    fn fido2_reaps_incomplete_probes_before_returning() {
        for (script, timeout) in [
            (
                "echo '/dev/hidraw0: key'; exec /bin/sleep 10",
                Duration::from_millis(50),
            ),
            (
                "printf '%065537d' 0; exec /bin/sleep 10",
                Duration::from_secs(3),
            ),
        ] {
            let mut child = shell(script)
                .stdout(Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let status = future::block_on(collect_probe(&mut child, timeout));
            assert_eq!(status, Some(Fido2Status::OtherError), "{script}");
            assert!(
                child.try_status().unwrap().is_some(),
                "probe still running: {script}"
            );
        }
    }
}
