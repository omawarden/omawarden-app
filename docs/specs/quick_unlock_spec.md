# Omawarden App: Optional Polkit Quick Unlock Specification

> **Target Repository**: `omawarden/omawarden-app`
> **Parent Spec**: `omawarden/home#27`
> **Status**: Implemented
> **Primary Goal**: Deliver Polkit Quick Unlock as a complete, optional Linux
> capability with live daemon sync, honest security disclosure, dependency
> diagnostics, just-in-time `pkexec` policy registration, and aligned packaging.

---

## Problem Statement

With desktop UI investment consolidated on Omawarden App (ADR-0042), users
expect Quick Unlock with Polkit system authentication (ADR-0025) to work
reliably as an optional Linux capability without manual CLI steps or hard
packaging requirements.

Previously, Omawarden App only carried a partial skeleton:

1. Toggling Quick Unlock in Settings wrote `config.json` but never notified the
   running daemon, so enabling did not take effect until a daemon restart and
   disabling did not immediately zeroize any retained user key.
2. Standalone tarball users on Linux had no guided way to register the bundled
   `.policy` file; when the policy was missing, Quick Unlock silently never
   appeared.
3. Dependency Check did not report Polkit (`pkcheck`) or policy registration
   status, while the AUR PKGBUILD declared `polkit` in `depends` instead of
   `optdepends`.
4. Settings displayed a bare toggle with no security trade-off disclosure,
   showed the Linux-only toggle on macOS, and gave no inline readiness feedback.
5. A redundant `quick_unlock_usable` field was threaded through the app bridge
   instead of relying solely on the daemon-advertised `quick_unlock_ready` flag.

## Solution

Complete Quick Unlock end to end across the bridge, Settings, Dependency Check,
packaging, and documentation:

- **Single source of truth**: Remove `quick_unlock_usable` so the unlock screen
  relies exclusively on `quick_unlock_ready` from the daemon status response.
- **Live daemon synchronization**: Saving a `quick_unlock` change in Settings
  dispatches `{"action": "set_quick_unlock", "enabled": <bool>}` over the daemon
  Unix socket so enabling applies on the next Soft Lock and disabling wipes any
  retained key immediately.
- **Shared Polkit readiness & registration boundary (`src/polkit.rs`)**: Probe
  `pkcheck`, `omawarden::polkit::policy_registered`, and a bundled `.policy`
  beside the executable; register via direct-argv `pkexec install -Dm644` into
  `/usr/local/share/polkit-1/actions/` without shell interpolation.
- **Optional dependency diagnostics**: Add an optional `polkit` row to
  Dependency Check with distinct Linux states (ready, missing `pkcheck`, policy
  missing with optional one-click registration) and macOS `unsupported` status.
- **Platform-appropriate Settings UX**: Show the honest security trade-off
  disclosure and inline readiness notice on Linux, hide the section on macOS,
  and gate `false -> true` enablement on successful policy registration.
- **Optional AUR packaging & tarball fallback**: Move `polkit` to `optdepends`
  in `packaging/generate-aur-pkgbuild.sh`, assert the contract in
  `scripts/check_aur_pkgbuild.sh`, keep the `.policy` file in release tarballs,
  and document the manual registration fallback in `README.md`.

## Implementation Decisions

### 1. Single source of truth for unlock readiness

`quick_unlock_usable` is removed from `VaultSnapshotView`, `MockState`, and the
frontend store (`src/types.rs`, `src/vault.rs`, `src/projection.rs`,
`src/lib.rs`, `store/appStore.ts`). The unlock view relies solely on
`quick_unlock_ready` advertised by the daemon, which already accounts for both
key retention and Polkit policy availability.

### 2. Live daemon synchronization on Settings save

In `src/settings.rs`, `real_update` compares `input.quick_unlock` against the
previously persisted value before writing `config.json` and passes the changed
value (`Option<bool>`) to `apply_daemon_side_effects`. When `quick_unlock`
actually changed, it dispatches:

```json
{ "action": "set_quick_unlock", "enabled": true }
```

Unrelated settings saves (including full-draft saves where `quick_unlock` is
unchanged) send no `set_quick_unlock` message. If the daemon is unreachable or
does not return `{"ok": true}`, a warning is recorded in the diagnostic log ring
while the saved config remains intact for the next daemon start.

### 3. Polkit readiness and `pkexec` registration seam (`src/polkit.rs`)

`src/polkit.rs` defines the `PolkitEngine` trait (`InProcess` and `Mock`
adapters) exposed via `OmawardenBridge.registerPolkitPolicy()`.

- `probe_readiness(host)` checks `which::which("pkcheck")`,
  `omawarden::polkit::policy_registered(POLKIT_ACTION_ID)`, and whether
  `org.omarchy.plugin.icyleaf.omarchy-bitwarden.policy` sits beside
  `std::env::current_exe()`. On macOS it returns an all-false readiness snapshot.
- `ensure_policy_registered_with(host, readiness, run_pkexec)` enforces the
  pre-checks (Linux host, `pkcheck` present, not already registered, bundled
  policy present) before invoking the injected runner with target path
  `/usr/local/share/polkit-1/actions/org.omarchy.plugin.icyleaf.omarchy-bitwarden.policy`.
- Installing into `/usr/local/share/polkit-1/actions/` avoids package-manager
  file conflicts with `/usr/share/polkit-1/actions/` (owned by `omawarden-bin`)
  while remaining in `polkitd`'s and `omawarden::polkit::POLKIT_ACTION_DIRS`'s
  search paths.
- `install_policy_args` builds direct argv (`install`, `-Dm644`, `<src>`,
  `<dest>`) with zero shell interpolation. Exit code `126` from `pkexec` maps
  to `PolicyExecError::Cancelled`, and exit code `127` maps to
  `PolicyExecError::Failed` (authorization failed or denied).

### 4. Just-in-time registration on `false -> true` enablement

In `src/settings.rs`, both `real_update` and `mock_update` check whether
`quick_unlock` transitions from `false` to `true` **before** persisting the
config file:

- `AlreadyRegistered` or `Registered`: proceed to write `config.json` and notify
  the daemon.
- `Cancelled` or `Failed`: do not persist `quick_unlock: true`, do not notify
  the daemon, and return the refreshed `SettingsSnapshotView` with `error` set
  so the UI rolls back and displays the actionable reason.

### 5. Optional `polkit` row in Dependency Check

`src/diagnostics.rs` appends an optional `polkit` row (`pkcheck`) in
`dependency_rows`:

| Host & State | `installed` | `unsupported` | `status_note` | `can_register_policy` | In `missing_packages` |
| --- | --- | --- | --- | --- | --- |
| macOS | `false` | macOS reason | `None` | `false` | No |
| Linux, `pkcheck` missing | `false` | `None` | `None` | `false` | Yes |
| Linux, `pkcheck` + policy ready | `true` | `None` | `None` | `false` | No |
| Linux, `pkcheck` present, policy missing (bundled file present) | `false` | `None` | Register below | `true` | No |
| Linux, `pkcheck` present, policy missing (no bundled file) | `false` | `None` | Install `omawarden-bin` or register manually | `false` | No |

`missing_package_names` excludes rows with `policy_missing == true` so the
package installer does not offer to reinstall `polkit` when only the policy is
unregistered. `components/DependencyCheckView.tsx` checks `pkg().policyMissing`
to render `! Policy Missing` and a one-click **Register Polkit Policy** action
when `canRegisterPolicy` is true.

### 6. Platform-appropriate Settings UX

`SettingsSnapshotView` carries `quick_unlock_status: QuickUnlockStatusView`
(`supported`, `pkcheck_installed`, `policy_registered`, `can_register_policy`,
`status_message`). In `components/SettingsModal.tsx` (Security tab):

- The Quick Unlock section is rendered only when `quickUnlockStatus.supported`
  is `true` (hidden on macOS).
- Below the toggle, the honest security trade-off disclosure explains that Quick
  Unlock uses the login password or fingerprint via Polkit after a screen lock
  or idle timeout, retains the vault key in locked memory only, wipes it on
  suspend, logout, or three denied prompts, and requires a registered Polkit
  policy.
- When `statusMessage` is present, an inline warning notice is shown, paired
  with a one-click **Register Polkit Policy** button when `canRegisterPolicy` is
  `true`.

### 7. Packaging and documentation contract

- `packaging/generate-aur-pkgbuild.sh` declares `polkit` in `optdepends`
  (`'polkit: Quick Unlock with system authentication'`) instead of `depends`,
  and never installs files under `/usr/share/polkit-1/actions/` (owned by
  `omawarden-bin`).
- `scripts/check_aur_pkgbuild.sh` verifies that `polkit` is present in
  `optdepends`, absent from `depends`, and that no `polkit-1/actions` path
  appears in the generated `PKGBUILD`.
- `.github/workflows/release-dev.yml` continues to bundle
  `packaging/org.omarchy.plugin.icyleaf.omarchy-bitwarden.policy` in standalone
  release tarballs.
- `README.md` documents `polkit` as optional and provides both the in-app
  registration flow and the manual `sudo install -Dm644` fallback.

## Testing & Verification

- **Rust unit tests (`cargo test`)**:
  - `src/settings.rs`: config persistence and `daemon::test_seam` closure-seam
    dispatch for `set_quick_unlock` (including no-op when `quick_unlock` is
    unchanged or unrelated settings are saved); injected `polkit::test_seam`
    registration outcomes on `false -> true` transitions.
  - `src/polkit.rs`: bundled policy detection, direct-argv `pkexec` args, and
    `ensure_policy_registered_with` across Linux/macOS and success/cancel/error
    paths.
  - `src/diagnostics.rs`: `dependency_rows` and `missing_package_names` across
    all Linux Polkit states and macOS `unsupported`.
- **Headless UI tests (`nsh test` / `App.test.tsx`)**:
  - Settings disclosure text, macOS hiding, inline readiness status, `false ->
    true` registration success and rollback on failure, and one-click
    registration button.
  - Dependency Check `polkit` row rendering across Linux states and macOS.
- **Packaging contract check (`bash scripts/check_aur_pkgbuild.sh`)**:
  - Asserts `polkit` is in `optdepends`, absent from `depends`, and no
    `polkit-1/actions` file is installed by the app package.

## Out of Scope

- Renaming the Polkit action ID (`org.omarchy.plugin.icyleaf.omarchy-bitwarden.unlock`)
  or migrating existing policy filenames.
- Implementing macOS native system authentication (Touch ID /
  LocalAuthentication) for Quick Unlock.
- Modifying Omawarden Engine's Quick Unlock cryptography, locked-memory
  retention, Soft Lock / Hard Lock triggers, or 3-strike wipe rules (ADR-0025).
- Adding features or UI changes to Overlay (`omawarden/omarchy-bitwarden-plugin`).
