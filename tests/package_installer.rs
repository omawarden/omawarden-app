#![cfg(target_os = "linux")]

use std::env;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use nsh_app_omawarden_app::OmawardenBridge;

const STUB: &str = "#!/bin/sh\nexit 1\n";
const TERMINAL: &str = r#"#!/bin/sh
printf '%s\n' "$0" "$@" > "$OMA_TEST_INSTALLER_TRACE"
echo "$$" > "$OMA_TEST_INSTALLER_TRACE.pid"
"#;

fn assert_launcher_reaped(trace: &Path) {
    // Keep the actual parent alive until the launcher exits and is reaped.
    let pid_file = trace.with_extension("pid");
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(pid) = fs::read_to_string(&pid_file)
            .ok()
            .and_then(|s| s.trim().parse::<u32>().ok())
            && !Path::new(&format!("/proc/{pid}")).exists()
        {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "launcher did not exit and get reaped"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn inherited_availability_flag_does_not_launch_an_installer() {
    let dir = tempfile::tempdir().unwrap();
    for name in ["pacman", "sudo", "foot"] {
        let stub = dir.path().join(name);
        fs::write(&stub, "#!/bin/sh\necho called > invoked\n").unwrap();
        fs::set_permissions(stub, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let run = Command::new(env::current_exe().unwrap())
        .args(["--exact", "package_installer_uses_an_eligible_terminal"])
        .current_dir(dir.path())
        .env_clear()
        .env("PATH", dir.path())
        .env("OMA_TEST_INSTALLER_AVAILABLE", "true")
        .output()
        .unwrap();
    assert!(
        !dir.path().join("invoked").exists(),
        "called an inherited terminal"
    );
    assert!(!run.status.success());
}

#[test]
fn package_installer_uses_an_eligible_terminal() {
    const WRAPPER: &str = "omarchy-launch-floating-terminal-with-presentation";
    const COMMAND: &[&str] = &[
        "sudo",
        "pacman",
        "-S",
        "--noconfirm",
        "--",
        "wl-clipboard",
        "libsecret",
    ];

    // Give each real bridge call a private PATH without changing the parent test process.
    if let Ok(expected) = env::var("OMA_TEST_INSTALLER_AVAILABLE") {
        // An inherited test flag must never dispatch through the user's PATH.
        let trace =
            PathBuf::from(env::var_os("OMA_TEST_INSTALLER_TRACE").expect("missing fixture"));
        let dir = trace.parent().unwrap();
        assert!(dir.is_absolute() && trace == dir.join("argv"));
        assert!(env::split_paths(&env::var_os("PATH").unwrap()).eq([dir]));
        for entry in fs::read_dir(dir).unwrap() {
            let script = fs::read_to_string(entry.unwrap().path()).unwrap();
            assert!(matches!(script.as_str(), STUB | TERMINAL));
        }
        let packages = vec!["wl-clipboard".to_owned(), "libsecret".to_owned()];
        let available = expected.parse::<bool>().unwrap();
        assert_eq!(OmawardenBridge::package_installer_available(), available);
        assert_eq!(
            OmawardenBridge::install_missing_dependencies(packages),
            available
        );
        if available {
            assert_launcher_reaped(&trace);
        }
        return;
    }

    let cases: &[(&[&str], Option<&str>)] = &[
        (&[], Some(WRAPPER)),
        (&[WRAPPER], Some("alacritty")),
        (&["uwsm-app", "alacritty"], Some("foot")),
        (&["xdg-terminal-exec", "alacritty", "foot"], Some("kitty")),
        (&["setsid"], Some("alacritty")),
        (&["bash"], Some("alacritty")),
        (&["uwsm-app", "alacritty", "foot", "kitty"], Some("ghostty")),
        (&[WRAPPER, "alacritty", "foot", "kitty", "ghostty"], None),
        (&["sudo"], None),
        (&["pacman"], None),
    ];
    for &(missing, expected) in cases {
        let dir = tempfile::tempdir().unwrap();
        let trace = dir.path().join("argv");
        for name in [
            WRAPPER,
            "alacritty",
            "foot",
            "kitty",
            "ghostty",
            "sudo",
            "pacman",
            "setsid",
            "uwsm-app",
            "xdg-terminal-exec",
            "bash",
        ] {
            if missing.contains(&name) {
                continue;
            }
            let path = dir.path().join(name);
            let script = if matches!(name, WRAPPER | "alacritty" | "foot" | "kitty" | "ghostty") {
                TERMINAL
            } else {
                STUB
            };
            fs::write(&path, script).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let run = Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "package_installer_uses_an_eligible_terminal",
                "--nocapture",
            ])
            .env_clear()
            .env("PATH", dir.path())
            .env("OMA_TEST_INSTALLER_TRACE", &trace)
            .env(
                "OMA_TEST_INSTALLER_AVAILABLE",
                expected.is_some().to_string(),
            )
            .output()
            .unwrap();
        assert!(
            run.status.success(),
            "missing {missing:?}: {}",
            String::from_utf8_lossy(&run.stderr)
        );
        if let Some(name) = expected {
            let mut argv = vec![dir.path().join(name).display().to_string()];
            if name == WRAPPER {
                argv.push(COMMAND.join(" "));
            } else {
                argv.push("-e".to_owned());
                argv.extend(COMMAND.iter().map(|s| (*s).to_owned()));
            }
            assert_eq!(
                fs::read_to_string(&trace)
                    .unwrap()
                    .lines()
                    .collect::<Vec<_>>(),
                argv,
                "missing {missing:?}"
            );
        } else {
            assert!(
                !trace.exists(),
                "unexpected launch with {missing:?} missing"
            );
        }
    }
}
