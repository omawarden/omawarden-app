//! Passive device discovery only. The linked engine owns the assertion and
//! its user-presence timeout. Its synchronous discovery API has no deadline.

use std::io;
use std::time::Duration;

use async_io::Timer;
use async_process::{Command, Stdio};
use futures_lite::{AsyncReadExt, future};
use omawarden::webauthn::Fido2Status;

pub(crate) async fn check() -> Fido2Status {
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

    // Bound both the device list and the wait for EOF. Dropping a timed-out
    // check kills and reaps just this probe, even if a pipe stays open.
    let enumerate = async {
        const LIMIT: u64 = 64 * 1024;
        let mut bytes = Vec::new();
        let Some(stdout) = child.stdout.take() else {
            return Fido2Status::OtherError;
        };
        if stdout
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .await
            .is_err()
            || bytes.len() as u64 > LIMIT
            || !child.status().await.is_ok_and(|status| status.success())
        {
            return Fido2Status::OtherError;
        }
        // Match the pinned engine's hidraw device filter.
        if String::from_utf8_lossy(&bytes).lines().any(|line| {
            line.trim()
                .split_once(':')
                .is_some_and(|(path, _)| path.starts_with("/dev/hidraw"))
        }) {
            Fido2Status::Available
        } else {
            Fido2Status::NoDevice
        }
    };
    future::or(enumerate, async {
        Timer::after(timeout).await;
        Fido2Status::OtherError
    })
    .await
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
    fn fido2_deadline_rejects_partial_results() {
        let command = shell("echo '/dev/hidraw0: key'; exec /bin/sleep 10");
        let status = future::block_on(probe(command, Duration::from_millis(50)));
        assert_eq!(status, Fido2Status::OtherError);
    }
}
