# Omawarden App (`omawarden-app`) — Architecture & Implementation Specification

## 1. Overview & Repository Role

`omawarden-app` (GitHub: `https://github.com/omawarden/omawarden-app`) is the standalone cross-platform Native Shell (`nsh` `0.11.1`) frontend for the `@omawarden` ecosystem:

1. **`omawarden-engine`** (sibling checkout `../omawarden`): The Rust cryptographic engine, keyring bridge, SSH agent, and Unix socket daemon. The resident `omawarden` binary is the `omawarden-cli` member.
2. **`omawarden-app`** (this repository): a 100% **TSX + Tailwind + `nsh/base`** UI backed by a thin Rust native module (`#[native_module("omawarden-app/native")]`) that links directly against the `omawarden-engine` crate, renamed to `omawarden` in `Cargo.toml` (`path = "../omawarden/omawarden-engine"`).
3. **`omarchy-bitwarden-plugin`** is the Quickshell-based Omarchy Overlay. Omarchy can also launch the standalone app directly.

### Toolchain Paths
- `nsh` binary: `~/.local/share/mise/installs/github-longbridge-nsh/latest/bin/nsh` (version `0.11.1`, installed via `mise`).
- Primary desktop target: Linux GTK 4 (`--target linux`). GPUI is a development and embedding backend (`nsh run --target gpui`), not a package target; the web build uses `--target web`.
- Reference implementation for 1:1 behavioral parity: `../omarchy-bitwarden/OmarchyBitwarden.qml` and `../omarchy-bitwarden/components/*.qml`.

---

## 2. Architectural Seam: `omawarden-app/native` (`OmawardenBridge`)

Following deep-module design principles ("Design It Twice" Hybrid Design 3 + Design 2):
- **Callers (TSX UI & Store)** never spawn child processes (`process.spawn`), never parse raw CLI stdout/stderr, never construct Unix socket JSON envelopes, and never perform fuzzy scoring or card/URI string parsing in JS.
- **Rust Native Module (`src/lib.rs`)** exposes `#[native_module("omawarden-app/native")]` with `#[module] pub struct OmawardenBridge` and strongly-typed `#[derive(Clone, Debug, JsObject)]` DTOs and `#[derive(Clone, Copy, Debug, PartialEq, Eq, PropEnum)]` enums.
- **IMPORTANT `nsh` Rule**: Every `pub` struct, enum, variant, field, module, and method in `#[native_module]` **MUST have a `///` doc comment**, otherwise `nsh check` emits missing-documentation warnings when generating `.nsh/types/omawarden-app/native.d.ts`.

### 2.1 Execution Routing Inside `OmawardenBridge` (In-Process Engine, Shared Daemon)
1. **Daemon Readiness (`ensure_app_daemon_running`)**:
   - The app never hosts the daemon. It pings the shared socket first and, only when nothing answers, launches one through the engine's `DaemonLaunchStrategy::Explicit`. The executable comes from the app's `Daemon Source`: the daemon shipped beside the app binary (default), a `system` binary the user picked from `PATH`, or a `custom` path. `OMA_DAEMON_BIN` still overrides all three, and a development build falls back to the sibling checkout's `target/`.
   - The app launches a daemon but never supervises it: no status badge, no PID, no start/stop/restart control, no `stop` request. A daemon that already answers is kept, whichever build and whichever source it came from; the engine's protocol handshake judges compatibility.
   - **Why the app must not host the daemon**: a daemon hosted on a Rust thread inside the app runs in the GUI process, so a `stop` — from the Overlay, the CLI, or a config change that restarts it — takes the window down with it. A separate daemon lets the app, the Overlay, and the CLI share one vault session, and keeps that session alive when the window closes.
   - The app **MUST NOT** send `stop` to take the socket. The answering daemon may be serving the Overlay, and the engine denies `stop` to non-owners: an in-process daemon rejects all external stops, a standalone one requires explicit `admin: true`.
   - `ensure_app_daemon_running()` returns `Result<(), String>`, and callers surface a launch failure (`real_sync` reports it, `real_authenticate` lets the engine map it into the authentication error) instead of continuing against a missing daemon.
   - Regression test: `locked_daemon_from_another_build_is_kept` binds a socket that answers `ping` with a foreign `commit` and `unlocked: false`, then asserts the app leaves that daemon answering.
2. **100% In-Process Authentication (`omawarden::auth::AuthManager`)**:
   - **Prohibition on CLI Subcommands**: `src/lib.rs` **MUST NOT** spawn `Command::new("omawarden")` for authentication, status checks, or capability probing. Remove `run_omawarden_cli`, `cli_auth_args`, `cli_auth_payload`, `cli_supports_quick_unlock`, and `cli_failure_message`.
   - Before invoking `AuthManager::login_password`, `AuthManager::login_apikey`, `AuthManager::unlock`, or `AuthManager::quick_unlock`, call `ensure_app_daemon_running()`.
   - Execute authentication directly in-process via `auth_manager()`:
     - `AuthKind::Password` / `AuthKind::TwoFactor` / `AuthKind::NewDevice` -> `auth_manager().login_password(&email, &password, code_ref, provider, remember_email, otp_ref)`
     - `AuthKind::ApiKey` -> `auth_manager().login_apikey(&client_id, &client_secret)`
     - `AuthKind::Unlock` -> `auth_manager().unlock(&password)`
     - `AuthKind::QuickUnlock` -> `auth_manager().quick_unlock()`
   - Convert the returned `omawarden::auth::AuthResult` directly into `VaultSnapshotView` in-process.
   - In `real_snapshot()`, when the daemon is not yet unlocked or running, also query `auth_manager().get_status(false)` in-process so `locked` vs `login` state, `email`, `server_url`, and `quick_unlock` readiness are always accurate even before the daemon starts.
3. **In-Process Clipboard Guard (`clipboard_copy`)**:
   - `omawarden::clipboard::ClipboardManager::copy_with_expiry` spawns `std::env::current_exe().arg("clipboard-holder")` when `clear_seconds > 0`.
   - To avoid spawning the NSH GUI binary as `clipboard-holder`, `clipboard_copy(text, sensitive)` **MUST**:
     1. Call `ClipboardManager::default().copy(text, sensitive, 0)`, which copies through the engine's resolved Clipboard Provider (Wayland's `wl-copy` on Linux, the pasteboard on macOS) without spawning `current_exe()`.
     2. If `sensitive && config.clipboard_clear_seconds > 0`, take the next value of a global `AtomicU64` generation counter and spawn an in-process Rust timer thread that sleeps for `clipboard_clear_seconds` and then clears the clipboard through `ClipboardManager::default().clear()` if the generation counter has not changed. The clear MUST go through the engine rather than an external command, so the resolved provider decides how to clear instead of the app hardcoding a Linux command. Where a provider offers takeover protection it now applies: the macOS pasteboard provider compares the `changeCount` it recorded at copy time and declines to wipe a selection another application took over. (At this engine revision the Linux providers still clear unconditionally, so their behaviour is unchanged there.) Whether a scheduled clear is still the newest is a pure function of the counter, so tests exercise both answers without sleeping.
4. **Stateful Vault & SSH Agent Operations**: Talk to the Unix socket daemon (`omawarden::daemon::send_request`) using the existing IPC actions (`ping`, `status`, `unlock`, `quick_unlock`, `wipe_quick_unlock`, `set_quick_unlock`, `lock`, `sync`, `list`, `search`, `ssh_key_create`, `get_item`, `get_ssh_key`, `attachment_download`, `attachment_upload`, `attachment_delete`, `totp`, `ssh_agent_apply`, `ssh_agent_status`, `ssh_agent_pending`, `ssh_agent_reply`).
   - Background status/ping polls **MUST** pass `"touch": false` so daemon idle auto-lock is never reset by background UI timers.
5. **Stateless Operations**: Call `omawarden` Rust library functions directly in-process:
   - `omawarden::generator::{generate_password, generate_passphrase, PasswordOptions, PassphraseOptions}`
   - `omawarden::config::{ConfigManager, ConfigUpdateOptions}`
   - `omawarden::totp::generate_totp`
   - `omawarden::health::check_system_health`
   - `omawarden::ssh::{generate_keypair, parse_private_key, write_keypair_files_named, SshAlgorithm}`
   - `omawarden::attachment::{get_attachment, clean_previews}` (calling `ensure_app_daemon_running()` beforehand)
6. **Deterministic Headless Test / Mock Mode**:
   - `OmawardenBridge` **MUST** include an in-memory mock/test mode (`set_mock_mode(enabled: bool)`) so `nsh test` (`App.test.tsx`) can deterministically test every view state (`dependency_check`, `login`, `two_factor`, `unlock`, `search`, `ssh_approval`) and every modal without touching the host user's real keyring, filesystem config, or live daemon socket.

### 2.2 Required `OmawardenBridge` Methods (`src/lib.rs`)

```rust
#[native_module("omawarden-app/native")]
pub mod native {
    use nsh_core::prelude::*;
    // ... all DTO structs with #[derive(Clone, Debug, JsObject)] and /// doc comments ...

    /// Native bridge connecting the Omawarden NSH frontend to the omawarden Rust engine and daemon.
    #[module]
    pub struct OmawardenBridge;

    #[module]
    impl OmawardenBridge {
        /// Enable or disable deterministic in-memory mock mode for headless UI tests.
        pub fn set_mock_mode(enabled: bool) -> bool;

        /// Seed mock state (phase, quick_unlock_ready, dependencies_missing, ssh_prompt, etc.) for tests.
        pub fn configure_mock_state(state_json: String) -> VaultSnapshotView;

        /// Initialize the app or handle an external summon payload (e.g. `{"view":"ssh-approval","id":1}`).
        pub fn boot(payload_json: Option<String>) -> VaultSnapshotView;

        /// Re-check this host's system dependencies (the daemon, plus libsecret/secret-tool, wl-clipboard/wl-copy and optional libfido2 on Linux).
        pub fn check_dependencies() -> DependencyStatusView;

        /// Check for a usable pacman installer without running the other diagnostics.
        pub fn package_installer_available() -> bool;

        /// Return true when the terminal launch request has been dispatched.
        pub fn install_missing_dependencies(packages: Vec<String>) -> bool;

        /// Authenticate or unlock the vault with a password, API key, 2FA or device OTP.
        /// None means the probe is still stopping and no login was attempted.
        pub fn authenticate(input: AuthActionInput) -> Option<VaultSnapshotView>;

        /// Run the system authentication prompt off the UI thread.
        pub async fn quick_unlock(input: AuthActionInput) -> VaultSnapshotView;

        /// Send two-factor verification email.
        pub fn send_two_factor_email(email: String, password: String) -> ActionOutcomeView;

        /// Lock or log out of the current vault session, purging sensitive state and preview files.
        pub fn lock_or_logout(logout: bool) -> VaultSnapshotView;

        /// Query, fuzzy-score, and filter the unlocked vault by search text, scope, folder, and category.
        pub fn query_vault(filter: VaultFilterInput) -> VaultSnapshotView;

        /// Synchronize the vault with the Bitwarden server and return the updated snapshot.
        pub fn sync_vault(filter: VaultFilterInput) -> VaultSnapshotView;

        /// Query the Trash: the soft-deleted ciphers, newest deletion first.
        pub fn query_trash(filter: VaultFilterInput) -> VaultSnapshotView;

        /// Restore a soft-deleted cipher from the Trash.
        pub fn restore_cipher(id: String) -> CipherMutationOutcomeView;

        /// Permanently delete a cipher that is in the Trash.
        pub fn delete_trash_cipher(id: String) -> CipherMutationOutcomeView;

        /// Inspect a specific cipher item, computing masked/revealed fields, TOTP state, and available actions.
        pub fn inspect_cipher(cipher_id: String, reveal: RevealStateInput) -> InspectorView;

        /// Compute live TOTP code and remaining TTL for a cipher item.
        pub fn refresh_totp(cipher_id: String) -> TotpLiveView;

        /// Copy a specific field of a cipher item to the platform clipboard with Clipboard Guard TTL.
        pub fn copy_cipher_field(cipher_id: String, field: String, custom_index: Option<u32>) -> CopyOutcomeView;

        /// Copy arbitrary text to the clipboard with optional sensitivity flag.
        pub fn copy_text(text: String, label: String, sensitive: bool) -> CopyOutcomeView;

        /// Preview or download an encrypted attachment (`0600` permissions in `$XDG_RUNTIME_DIR`).
        pub fn open_attachment(cipher_id: String, attachment_id: String, mode: String) -> AttachmentOutcomeView;

        /// Clean up temporary decrypted attachment previews.
        pub fn clean_attachment_previews(cipher_id: Option<String>) -> bool;

        /// Generate a random password with strict range validation (5..=128) and entropy calculation.
        pub fn generate_password(input: PasswordGenInput) -> GeneratedSecretView;

        /// Generate an EFF Diceware passphrase with strict word count validation (3..=20) and entropy calculation.
        pub fn generate_passphrase(input: PassphraseGenInput) -> GeneratedSecretView;

        /// Generate or import an SSH keypair without saving yet (for live preview in SshKeyModal).
        pub fn preview_ssh_key(mode: String, algorithm: String, comment: String, private_key_pem: String) -> SshKeyPreviewView;

        /// Save a generated or imported SSH key to the Bitwarden vault or export it to `~/.ssh`.
        pub fn save_ssh_key(input: SshKeySaveInput, filter: VaultFilterInput) -> SshKeySaveOutcomeView;

        /// Poll background daemon status (`touch: false`), pending SSH approval prompts, and active TOTP.
        pub fn poll_daemon_tick(active_cipher_id: Option<String>) -> DaemonTickView;

        /// Approve or deny a pending SSH agent signing request.
        pub fn resolve_ssh_prompt(prompt_id: u64, approve: bool) -> DaemonTickView;

        /// Load current configuration, health status, and diagnostic logs.
        pub fn get_settings() -> SettingsSnapshotView;

        /// Update configuration settings (validating URL scheme security and refreshing daemon state).
        pub fn update_settings(input: SettingsUpdateInput) -> SettingsSnapshotView;

        /// Load the interface preferences (theme and text size).
        pub fn get_ui_prefs() -> UiPrefsView;

        /// Update the interface preferences and return the stored snapshot.
        pub fn update_ui_prefs(input: UiPrefsUpdateInput) -> UiPrefsView;

        /// Run system health diagnostics.
        pub fn refresh_health() -> HealthSnapshotView;

        /// Check for engine/plugin updates.
        pub fn check_updates(force: bool) -> UpdateStatusView;

        /// Safely open an `http://` or `https://` URL through the host launcher (`xdg-open` on Linux, `open` on macOS; rejecting all other schemes).
        pub fn launch_url(raw_url: String) -> bool;
    }
}
```

### 2.3 Cold Path vs Hot Path (`VaultSnapshot` vs `FilterProjection`)

- **`VaultSnapshotView` is the cold-path contract.** It is produced by
  `real_snapshot()` after `boot`, `authenticate`, `sync`, and `lock_or_logout`,
  and includes `all_items` (every `CipherRowView` before filtering) alongside
  the filtered `items`, counts, scopes, and folders. Producing it may read the
  encrypted vault and the system keyring.
- **`CachedVault` is the hot-path source of truth.** `real_snapshot()` stores
  the unlocked account fields, `VaultItem`s, and rows in a process-global
  `OnceLock<Mutex<Option<CachedVault>>>`. `query_vault`, `inspect_cipher`,
  `refresh_totp`, and `copy_cipher_field` serve cache hits directly and fall
  back to the daemon only on a miss. `lock_or_logout`, `sync_vault`,
  `save_ssh_key`, and a locked `poll_daemon_tick` clear the cache.
  `query_trash` reads the daemon's `list` with `{"trash": true}` and borrows
  the cache for its account context only: the deleted rows never enter
  `CachedVault`, which stays active-only.
- **`FilterProjection` is the TSX hot path.** `store/appStore.ts` keeps
  `rawItems` (from `snapshot.allItems`), fine-grained `category`, `scopeId`,
  `folderId`, and `search` signals, and derives `filteredItems()` with the same
  pure-TS subsequence scorer as the Rust engine. `query()`, `setSearch()`,
  `setCategory()`, `setScope()`, and `setFolder()` never call
  `OmawardenBridge.queryVault` and never call `snapshot.set()` — except for the
  single `leaveTrash()` path, which re-reads the active vault once when the user
  returns from the Trash after a restore or purge. The loaded
  Trash rows live in their own `trashItems` signal; `viewRows()` picks the
  rows of the current view, and `filterTrashRows()` narrows them locally.
- **Trash mutations refresh one view at a time.** `restore_cipher` goes through
  `CipherEngine` to the daemon's `cipher_restore` action. On success the store
  stays in the Trash, calls `reloadTrash()` so the row disappears, and sets
  `activeRowsStale` instead of re-reading the active vault from inside the
  Trash; `leaveTrash()` — the single way back used by `closeTrash()`,
  `setScope()`, `setFolder()` and `selectCipherById()` — applies that one
  `queryVault` when the user returns, so no cold path gains a second request.
  A failure only toasts the daemon's error. A delete — soft or Trash purge —
  runs the blocking daemon call through the same `defer()` as the form save:
  the dialog paints `Deleting…` with its buttons disabled first, so the window
  never freezes without an acknowledgement. Lock and logout clear the loaded
  Trash rows, the pending refresh and the in-flight restore and delete flags.
- **Trash details come from the list reply, not a trash-aware `get_item` (#43).**
  `query_trash` keeps the reply's `VaultItem`s in a Trash-owned map beside the
  rows, so the inspector renders a deleted cipher's fields without a second
  request. The map never enters `CachedVault` and is cleared with the loaded
  Trash rows. `get_item`, `get_ssh_key`, `totp` and `attachment_download` stay
  active-only: widening one of them would move a state flag into the read every
  other feature depends on, and would turn row selection into a daemon request.
  The live TOTP code is computed locally from the in-memory seed, because the
  daemon's `totp` action is trash-blind.
- **`<If>` preserves mounted views.** Top-level phase and modal switches use
  `<If when={…}>` instead of bare JSX ternaries, which compile to unmemoized
  reactive effects that destroy and recreate their subtree. With `<If>`, the
  `<VaultWorkspace />` widget tree (header, tabs, rows, inspector, footer) stays
  mounted while filters change; only the row bindings update.
- **Build and GPU settings stay outside the UI.** `.cargo/config.toml` pins the
  size-optimized profiles for every `.nsh/rust/*` workspace root, and
  `configure_linux_renderer()` pins GTK/wgpu to one Mesa Vulkan ICD and one EGL
  vendor library. Both are described in Section 6.

---

## 3. Security & Domain Invariants (Mandatory)

1. **No Silent Input Clamping (`docs/agents/contracts.md` & `security.md`)**:
   - Password generator length MUST be strictly validated in `5..=128`. Values outside this range (or non-numeric) must return an explicit, actionable error (`"Password length must be between 5 and 128 characters. Use 14 or more characters for a strong password."`) and NEVER be silently clamped.
   - Passphrase generator word count MUST be strictly validated in `3..=20`. Values outside this range must return `"Passphrase word count must be between 3 and 20 words."` and NEVER be silently clamped.
2. **No Plaintext Secret Leakage**:
   - Clipboard copies of passwords, TOTPs, CVVs, private keys, and hidden custom fields MUST pass `sensitive = true` (the provider marks the copy sensitive where it can, and the Clipboard Guard auto-clears after `clipboard_clear_seconds`).
   - Diagnostic logs and server URLs in the Logs tab must redact tokens, passwords, private IPs, **absolute paths, and local filenames** (`sanitize_log` / `sanitize_server_url`).
3. **Strict URL Scheme Validation**:
   - `launch_url` must parse with `url::Url::parse` and only allow `http` or `https` schemes.
   - `server_url` / `identity_url` only allow `http://` on loopback (`localhost`, `127.0.0.1`, `[::1]`); remote hosts require `https://`.
4. **Idle Auto-Lock Integrity**:
   - `poll_daemon_tick` MUST query the daemon with `"touch": false` so background polling never resets the idle inactivity timer.
5. **GUI Vault Cache Memory Hygiene**:
   - The GUI process holds a full plaintext copy of the unlocked vault in
     `CachedVault` (`src/vault.rs`), mirroring the engine daemon's
     `decrypted_items`. This is intentional: the UI must render decrypted
     items, and the engine daemon already carries the same plaintext under
     its own `mlock`/`PR_SET_DUMPABLE` protections (upstream ADR 0009).
   - The GUI host process does **not** run `mlock` or `PR_SET_DUMPABLE`.
     Defense against same-user memory scraping therefore relies on the OS
     process boundary plus scrubbing the plaintext before it is freed.
   - `clear_cached_vault()` must zero every `String` and `serde_json::Value`
     leaf — passwords, TOTP seeds, card numbers, CVV, identity SSNs, SSH
     private keys and passphrases — before dropping the `CachedVault`. Neither
     `String` nor `serde_json::Value` implements `Zeroize`, so the app scrubs
     them in place via `scrub_vault_item()` rather than trusting the allocator
     to overwrite the freed heap.
   - `TrashDetails` holds a second plaintext copy of the trashed ciphers for
     the duration of the loaded Trash. `store_trash_details()` and
     `clear_trash_details()` scrub the outgoing items the same way, so a
     re-read or a session end leaves no plaintext behind either.

**Known Deviation (Resolved)**: `src/attachments.rs:379` previously pushed an absolute download path into the in-memory log ring. The line was changed to log only `"attachment saved"` and the destination path is no longer recorded. The logging boundary invariant (no absolute paths / local filenames in log lines) now holds without exception.

---

## 4. Theme & WCAG 2.1 Contrast System (ADR 0026)

Create `theme/palette.ts`:
- **Single Source of Hex Colors**: All hex color literals MUST live exclusively in `theme/palette.ts`. Component files (`App.tsx`, `components/*.tsx`) must have **zero hardcoded `#RRGGBB` literals**.
- **Surface Roles**:
  - `menu`: `{ background, text, border, selectedBackground, selectedText }`
  - `popups`: `{ background, text, border, selectedBackground, selectedText }`
  - `muted`: string
- **Presets**:
  - **Dark (`Tokyo Night`)**:
    - `menu`: `{ background: "#1a1b26", text: "#c0caf5", border: "#292e42", selectedBackground: "#283457", selectedText: "#7aa2f7" }`
    - `popups`: `{ background: "#16161e", text: "#c0caf5", border: "#292e42", selectedBackground: "#283457", selectedText: "#7aa2f7" }`
    - `muted`: "#565f89"
  - **Light (`Catppuccin Latte`)**:
    - `menu`: `{ background: "#eff1f5", text: "#4c4f69", border: "#ccd0da", selectedBackground: "#dce0e8", selectedText: "#1e66f5" }`
    - `popups`: `{ background: "#e6e9ef", text: "#4c4f69", border: "#ccd0da", selectedBackground: "#dce0e8", selectedText: "#1e66f5" }`
    - `muted`: "#8c8fa1"
- **Semantic Status Palette & WCAG 2.1 Contrast Helpers**:
  - Semantic tokens (dark / light adaptive based on surface luminance `isLightSurface(menu.background)`):
    - `success` (`#10b981` / `#059669`), `warning` (`#f59e0b` / `#d97706`), `danger` (`#ef4444` / `#dc2626`), `info` (`#3b82f6` / `#2563eb`), `purple` (`#a855f7` / `#7c3aed`)
  - Contrast functions:
    - `relativeLuminance(hex)` & `contrastRatio(hex1, hex2)` (WCAG 2.1 formula)
    - `textOn(bgHex)`: picks dark ink (`#090d16`) or light ink (`#ffffff`) with higher contrast ratio against solid badge/button `bgHex`
    - `tint(accentHex, bgHex, alpha)`: blends `accentHex` over `bgHex` at `alpha` (default `0.15`)
    - `textOnTint(accentHex, bgHex, alpha)`: returns readable text color over a tinted chip/banner meeting >= 4.5:1 contrast
    - `labelOnTint(accentHex, surfaceFgHex, bgHex, alpha)`: returns readable body text color inside tinted alert banners
    - `strengthColor(entropy)` & `strengthLabel(entropy)`: `<40` Weak (`danger`), `<60` Fair (`warning`), `<80` Good (`info`), `<100` Strong (`success`), `>=100` Very Strong (`purple`)
- **Live Host Theme Updates**:
  - Listen to `host.on("theme-update", (payload) => ...)` so Omarchy Shell can inject live theme colors at runtime, plus provide a toggle/selector in Settings or header for testing Dark vs Light mode.

### 4.1 UI Preferences File (`$XDG_CONFIG_HOME/omawarden/ui.json`)

The theme and the app's text size factor are presentation preferences, so they
live beside the engine's `config.json` in their own file rather than in the
engine's `Config`. The daemon and the CLI must never gain a presentation field.

- **Path**: `$XDG_CONFIG_HOME/omawarden/ui.json`, falling back to
  `~/.config/omawarden/ui.json`. It is derived from the engine's config path
  (so it also follows `OMAWARDEN_CONFIG_DIR`), which keeps it in the same
  directory as `config.json` so both can be inspected or backed up together.
- **Content**: `{"theme": "dark" | "light", "fontScale": 1.0}`. Unknown keys
  are ignored. A missing, unreadable or malformed file yields the defaults
  (`dark`, `1.0`) rather than an error.
- **Writes**: atomic (a temporary file in the same directory, then rename) with
  mode `0600`, through `omawarden::fs_util::atomic_write_str`, the same helper
  the engine uses for `config.json`.
- **Clamping**: `fontScale` is clamped to `1.0..=4.0` on the way in, both when
  read from disk and when updated.
- **Bridge**: `get_ui_prefs()` / `update_ui_prefs(patch)` over
  `UiPrefsView { theme, font_scale }` and
  `UiPrefsUpdateInput { theme, font_scale }`. `src/ui_prefs.rs` owns the
  `UiPrefsEngine` seam with an `InProcess` adapter over the file and a `Mock`
  adapter over the process-wide mock state; `configure_mock_state` seeds it
  with a top-level `uiPrefs` object.
- **Theme persistence**: `theme` is not part of `SettingsView` /
  `SettingsUpdateInput`. `store/appStore.ts` loads it through `loadUiPrefs()`
  at startup and writes it through `setTheme()` → `updateUiPrefs({ theme })`,
  which fixes the real-mode bug where the theme never survived a restart.
- **Text size**: the Settings › Appearance slider (100–400 in 10% steps) sets
  `fontScale` immediately through `store.setAppFontScale()`, so the interface
  re-renders while it is dragged. The `updateUiPrefs({ fontScale })` write is
  debounced by 300 ms with `setTimeout`/`clearTimeout`;
  `store.flushAppFontScale()` writes at once on `onChangeEnd`. The response of
  a debounced write is not applied back to the signal, because it can describe
  an older value. The factor changes how much room the content wants, never the
  size of window the shell requires.

---

## 5. Full UI View & Modal Architecture (`App.tsx`, `store/appStore.ts`, `components/*.tsx`)

### 5.1 Core View States (`effectiveView`)
1. **`components/DependencyCheckView.tsx`** — the plugin's prerequisite gate, on the app's primitives:
   - Header: accent `terminal` glyph (the icon set has no wrench), `System Dependencies Required`, a `Prerequisite Setup` badge, and the Arch/AUR explanation.
   - One card per dependency row this host reports (`omawarden`, `libsecret`, `wl-clipboard`, `libfido2` on Linux; the daemon and the optional `libfido2` on macOS): background and border tinted by state (green installed, red missing required, warning missing optional), a state dot, the name, a `Required`/`Optional` tag, the version when known, the description, and a `✓ Ready` / `✗ Missing` pill.
   - `↻ Recheck` beside one full-width install button whose label carries the state and the missing names (`⚡ Install Missing Packages (libsecret)`, or `✓ All Dependencies Installed` and disabled). `OmawardenBridge.installMissingDependencies` requests a terminal for pacman. The receipt confirms dispatch. On a host whose packages the app cannot install, `canInstall()` hides the button and the note, and `↻ Recheck` stands alone.
   - There is no `Continue`: a missing required package is not something the screen lets you click past. The engine minimum-version check is not ported — the app ships its own engine.
2. **`components/AuthView.tsx`** — login, two-factor and lock share one flat, centred column (`maxWidth: 360`) and one header shape: the app's logo (login) or a `lock` glyph (locked), the action's title (`Log In to Bitwarden`, `Vault is Locked`), and a subtitle. The engine error banner sits between the header and the form.
   - **Login Step** — logging in takes two steps. This is a deliberate divergence from the plugin, which keeps the first factor's fields visible under the two-factor block:
     - **Credentials** (`loginStep === "credentials"`): the server row with its `Server`/`Close` chip and the inline `SERVER & mTLS CLIENT CERTIFICATE` panel (server URL, the official-server note or the mTLS toggle plus certificate and key paths with browse buttons and the `0600`/`0400` note, then `Save & Apply` and `Reset to Official`; `Save & Apply` writes URL + paths in one `updateSettings` call, a blank URL falls back to official, unused certificates are cleared, and `Reset to Official` writes `https://vault.bitwarden.com`, clears both paths and closes). Then the centred method tabs between **Master Password** (`Email:` + `Master Password:` + `Remember email`) and **API Key** (`Client ID:` + `Client Secret:`), and a full-width `Log In`.
     - **Second Factor** (`loginStep === "secondFactor"`): only the second factor. The server address stays as plain text, but its chip and panel are gone, and no first-factor control is rendered — the email and password stay in the store because the engine needs them again to verify, and Back restores them untouched. The primary action fills the row on the left; `Back` sits on its right, at the same height, and is disabled while a verification is in flight.
     - `loginStep` is the screen's own signal; `AppPhase` stays the engine's truth. `applySnapshot` puts the step on `secondFactor` while a challenge is outstanding and on `credentials` otherwise, so success, lock, logout and boot all reset it. Back changes only the local step and the transient state the second step owned (code, resend state, provider, security-key status, auth error) without telling the engine, which has no way to cancel a challenge and holds no session until the first factor is accepted.
     - Focus follows the step: the code field takes the keyboard when the second factor appears, and Back returns it to the password field.
   - **Second Factor Mode**:
     - Driven by the engine's `twoFactor` phase; the step decides whether the credentials or the challenge is on screen, under the shared header and column.
     - Supports Authenticator App (`0`), Email (`1`, with `"Resend Email"` button), YubiKey OTP (`3`), and FIDO2 WebAuthn Security Key (`7`, showing `fido2Status` and retry button), plus New Device Verification OTP (same step, no provider tabs).
     - The security key card and primary action share one decision. Only `available` permits verification. A failed device check offers `Check Again`. When the selected Linux method needs `fido2-token`, both install buttons use the same lightweight launcher check as the dependency screen. The card owns installation advice, including manual steps for hosts without an eligible terminal.
     - Passive discovery uses the initial engine result, then checks again two seconds after the last completed read. Hiding the window, leaving the challenge or switching providers retires the current read. Reopening checks once. Only one probe may run at a time. Only password sign-in and a security key submission wait for a running probe. A password retry after Back can start WebAuthn automatically. Authenticator, Email, YubiKey OTP and New Device Verification proceed without waiting.
     - Passive `fido2-token -L` discovery has a two-second deadline and a 64 KiB output limit. On timeout, read failure or excess output the app terminates the child and waits up to 250 ms for exit. If exit is still unconfirmed, the app keeps the child handle and checks it before another probe or a sign-in that can start WebAuthn. If the sign-in cannot start, the bridge returns no snapshot. The form shows a retry message and keeps the current step, provider and challenge. Polling resumes only if the visible challenge still needs a security key. The engine controls the user-presence timeout.
     - The banner reads the store's `authError`, so a failed code's message is cleared with the step rather than following the user back to the credentials.
   - **Locked / Unlock Mode**:
     - Subtitle `Logged in as <email>`; the server URL is not repeated here.
     - When `quickUnlockReady` is true, **Quick Unlock** appears above `Unlock Vault`. `OmawardenBridge.quickUnlock` runs asynchronously with Linux Polkit (ADR 0025) or macOS LocalAuthentication (ADR 0043). If system authentication is unavailable, focus returns to the password field.
     - A right-aligned `Log out from account` text button that expands in place into `Confirm Log Out` / `Cancel`.
3. **`VaultWorkspace` (when `unlocked`)** — a row of two columns: the Navigation Sidebar, and a content column stacking the search row, the category tabs, the two content panes and the footer. Expanded, the sidebar is a full-height fixed column of `NAV_SIDEBAR_WIDTH` (240) and the content column takes the rest; collapsed, the sidebar is not rendered and the content column is the whole window, exactly the layout the app had before it (ADR 0005).
   - **`components/NavSidebar.tsx`** — the standing navigation furniture:
     - Head: the app's icon (`assets/icon.svg`, `nav-app-icon`) beside `Omawarden` (`nav-app-name`). Neither is a control.
     - Middle: one `Scroll` holding `VAULTS`, `FOLDERS`, and a conditional `COLLECTIONS` group below `FOLDERS`. `VAULTS` and `FOLDERS` always render so a sync cannot move the sidebar's shape under the pointer; `VAULTS` is every `scopeOptions()` entry (`shield` for `all`, `user` for personal, `building` per organization), `FOLDERS` is an `All Folders` reset row (`nav-folder-all`) then every `folderOptions()` entry, and `COLLECTIONS` renders only when `collectionOptions()` is non-empty (hidden when empty or in `Personal`), listing each collection keyed by engine id (`nav-collection-<id>`) with a `playing-cards-fan` glyph and no `All Collections` reset row. Rows carry their live count; an empty `VAULTS` group keeps its heading and a muted one-line hint.
     - Foot: the Trash row (`nav-trash`, `trash` glyph, count from `trashCount()`) ends the scrolling list just below it with no rule of its own — it is the last place, so a long folder list scrolls past it and it stays put — and the account row (`nav-user`) sits under a rule below it: a circular initial avatar, `snapshot.email` and the server host from `extractHost`, both clamped to one line with the full value as the tooltip. The account itself is not a control; the gear beside it (`nav-settings`) opens the same settings dialog the footer's `Settings` button does.
     - Rows are ordinary action controls (`actionID` + `useAction`), so they join the Tab ring in render order and `Space`/`Enter` press them. Every row goes through the store's existing entry points (`setScope`, `setFolder`, `setCollection`, `openTrash`), so the Inspector Form's leave guard keeps working on a sidebar press.
     - Vault and folder/collection are independent dimensions (folders and collections are mutually exclusive) and a vault may highlight alongside either a folder or a collection; the list shows their intersection. The Trash is a view rather than a scope, so while it is open no group highlights and all three are drawn at reduced opacity, but the rows still work — a folder or collection row leaves the Trash.
   - **The two content panes** — expanded, `VaultItemList` and `ItemInspector` are two `ResizablePanel`s in one `ResizablePanelGroup` with a single draggable boundary: the list asks for `itemListPanelSize()` (`itemListWidth(window)`, the window-following curve, until the user drags), within `ITEM_LIST_MIN_WIDTH`/`ITEM_LIST_MAX_WIDTH`, and `onResize` stores the dragged width in `markItemListWidthTouched`. The pane is handed the width, so the list renders with `fit` and stops asking for one of its own. Collapsed, the group is not rendered at all and the panes are the plain row the app has always drawn. Only one geometry model is ever live.
   - **`components/SearchHeader.tsx`**:
     - Search input with instant fuzzy filtering, a clear button, and — collapsed only — the `"Scope"` selector trigger that opens `ScopeDropdown`. Global actions live in the footer.
     - The sidebar toggle (`nav-sidebar-toggle`, `panel-left` glyph) sits at the far left, before the search field, so it is the first stop of the Tab ring and the only control that brings the sidebar back. It is disabled — not hidden — when the window is too narrow for the sidebar, and its tooltip says to widen the window. The toggle, the search field and the scope trigger share one `lengths().searchControlHeight`: they are one row, so a square toggle, the field's own minimum and the trigger's text plus padding would otherwise leave three edges at three heights.
     - The scope trigger is a component of its own (`ScopeTrigger`) so its action registers where it renders rather than in `SearchHeader`'s body; otherwise it would land at the head of the Tab ring, ahead of the toggle drawn to its left.
     - `Ctrl+F` puts the keyboard in the search box and selects the query already there, so the first keystroke replaces it while the filtered list stays put. It answers only while the vault is usable — unlocked, no dialog, window at or above its minimum height — and the command palette carries the same row as `Search Vault`.
     - The field is the vault's home position for the keyboard: unlocking or showing the vault focuses it, and the short-window gate or an open dialog blurs it, so a dialog's own fields and Escape get the keyboard. Closing a dialog does not give the focus back; only the palette's `Search Vault` asks for it. The Inspector Form is the exception: closing it, saved or discarded, hands the keyboard back to the search with the query left as it was.
     - While the field holds the keyboard, NSH would hand every non-character key to it, so the vault's arrows and `Ctrl+Enter` are re-bound with `when: "always"` while the vault is usable. `Enter` submits through the field's own `onSubmit` (the primary copy, caret kept), and Tab blurs the field before moving the action ring so `Space` can activate the focused action. Escape stays the input's.
     - `Ctrl+\` toggles the sidebar in either state: it does not change the open draft, so it answers while the Inspector Form is open, unlike the vault shortcuts, and a user who collapsed the sidebar needs it to come back.
   - **`components/ScopeDropdown.tsx`** — the collapsed layout's way to the same filters:
     - Filter by Vault Scope (`All Vaults`, `Personal`, or specific `Organizations`), `Folders`, and a conditional `Collections` column (shown in active view when `collectionOptions()` is non-empty, mutually exclusive with `Folders`), with live item counts per scope, folder, and collection.
   - **`components/CategoryTabBar.tsx`**:
     - Tabs for `All`, `Logins`, `Cards`, `Identities`, `Secure Notes`, `SSH Keys` with live category counts. On the SSH Keys tab, compact ghost actions create (`+`) or import an SSH key.
   - **`components/VaultItemList.tsx`**:
     - Keyboard-navigable (`Up`/`Down`/`Enter`) list of matching `CipherRowView` items showing category icon, title, subtitle (username / masked card / identity name / SSH key type), favorite star, attachment count badge, and organization badge.
   - **`components/ItemInspector.tsx` & `components/EmptyInspector.tsx`**:
     - Displays full details of the selected cipher, ported from the plugin's `ItemInspector.qml`: one scroll body that fills the pane, opened by the item's favicon or category glyph, its name with a pressable favorite star (filled when favorited, outlined when not) and organization/folder badges and its category label, followed by one 6-point card per section (10 points of padding, 8-point gap) whose fields are a muted caption label above a medium-weight value, separated by 1pt rules.
       - **Login**: Username (ghost copy), Password (ghost reveal toggle + copy, monospace once revealed), TOTP block (`TOTP Code` label + TTL, accent monospace code, ghost copy, 3px progress bar that turns danger at 5s; the code rolls over on its own when the period ends), Website URIs (hostname display, ghost copy, ghost launch in browser).
       - **Card**: Cardholder name, Brand, Card number (masked `•••• •••• •••• 1234` vs spaced 4-digit groups when revealed, ghost reveal/copy), Expiration (`MM / YYYY`, ghost copy), CVV/Security Code (ghost reveal/copy).
       - **Identity**: Title/Full Name, Username, Company, Email, Phone, SSN/Passport/License numbers, Address fields (each with a ghost copy action).
       - **Secure Note**: Multi-line selectable/copyable note body with a ghost copy action.
       - **SSH Key**: Key type, Private Key (ghost reveal/copy, ghost export to `~/.ssh/` via `SshKeyModal`), Public Key (ghost copy), Fingerprint (ghost copy).
       - **Custom Fields**: Text, Hidden (ghost reveal toggle), Boolean, Linked fields with a ghost copy action.
       - **Attachments**: Filename, human-readable size, ghost preview (inline image/text preview panel) and ghost download actions.
       - **Metadata**: Created/Updated timestamps on the reader's clock and the Password History entry point.
     - Field-level actions use the shared 22x22 `components/GhostIconButton.tsx`; chunky text buttons are reserved for panel-level actions.
   - **`components/CipherEditor.tsx` — the Inspector Form**:
     - Personal Login and Secure Note creation and editing render in the Inspector pane itself, not in a dialog: the same pane alternates between the item view, the empty state, and the form, and the list and search stay visible. `Ctrl+E` opens it for the selected Login or Secure Note; `Ctrl+N` reaches it through the Type Picker.
     - Fields: Name (focused on entry), Username, Password with `Generate…`, Websites (every row on a create; only the first on an edit, because an update replaces just the first URL), and Notes. Folder, favorite, and custom fields are not editable here.
     - Save sends one `cipher_update` (or a create) with the name plus only the fields whose values differ from the snapshot taken when the form opened, so an untouched password is never cleared. `Ctrl+S` saves, `Esc` cancels and asks before discarding a changed draft with an inline `Discard` / `Keep Editing` strip. The form owns the keyboard while it is open: the vault shortcuts, the list arrows, and the search stand down (the search field is `readonly` for as long as a draft is open), and closing it returns the keyboard to the search.
     - `Tab` walks the form's own ring: the text fields in the order they read, then the buttons the form declares (`Generate…`, `Add URL` and the per-row `Remove`, the discard strip's two buttons, `Cancel`, and `Create Item` / `Save Changes`). The ring cannot use the action registry's order, which is the platform's breadth-first mount order, so `setCipherFormActionRing` takes the list from the form itself. Landing on a button blurs the fields and focuses the control, so `Enter` and `Space` reach it; `Shift+Tab` on the first stop wraps to the save button.
     - Leaving the form for a list row, a category tab, a scope, a folder, or the Trash is guarded: a clean draft closes and the move goes on, a changed one queues the move behind the same discard strip, and `Discard` runs it once the form is gone.
   - **`components/TypePickerModal.tsx` (`Ctrl+N`)**:
     - A compact dialog offering `Login` (default, `L`, Enter) and `Secure Note` (`N`); the arrows move the highlight and a second `Ctrl+N` toggles it. `Esc` closes it without a draft, and the chosen type opens the Inspector Form.
   - **`components/FooterBar.tsx`**:
     - Clickable ghost actions with shortcut badges: `Actions` (`Ctrl+K`), `Generate` (`Ctrl+G`), `Sync` (`Ctrl+R`), `Lock` (`Ctrl+L`), `Settings` (`Ctrl+,`).
     - A subtle rotating sync indicator appears beside `Sync` while a sync is in flight.
     - Theme indicator, engine version, last sync time (on the reader's clock), and update notification badge (opens `ReleaseNotesModal`) on the right.
   - **`components/ToastAlert.tsx`**:
     - Status and error toast notifications with semantic contrast styling.

### 5.2 Shell Overlay and Sideways Scrolling

- **`components/ShortWindowGate.tsx`**:
  - A full-bleed, opaque overlay mounted last in the root view, above the workspace, every modal and the toast. It reads the reactive window size through `store/shellScroll.ts` and `theme/layout.ts`, and clears when the window is resized tall enough.
  - It asks a height question only: `windowTooShort(size)` compares the height against `MIN_WINDOW_HEIGHT` (620). Width is not part of it, because a narrow window scrolls instead of gating.
  - The floor does not follow the text size: enlarging the text changes how much room the content wants, never how tall a window the shell requires, so a window that fits at 100% also fits at 400%.
  - It has no controls. Only a resize clears it, and every keyboard path stands down while it is up.
  - It is an overlay rather than a replacement: the views beneath stay mounted, so a shrink-and-restore cycle preserves form input, modal state and scroll position. The vault shortcuts, the settings shortcut and the tab/space bindings stand down while it is up, and the vault search gives up the keyboard so typing goes nowhere until the window grows back.
- **`App.tsx`'s root** is a column whose first child is a horizontal `Scroll` holding one `View` of `shellContentWidth(windowSize().width)` — the window's width, or the `MIN_LAYOUT_WIDTH` 900 floor, whichever is larger. Below the floor the content keeps that width and the shell scrolls sideways, so the panes are never squeezed and the interface never turns the user away for being narrow.
  - The content view carries the fixed width because a horizontal scroll view lays its child out as wide as the child asks; a `minWidth` on the content is not a documented way to widen it.
  - Every modal, the toast and the short-window gate are laid out against `app-root`, outside the scroll view. They stay centred in what the user can see and do not drift when the content moves.
  - A plain wheel does not scroll a horizontal view sideways. The right-hand pane is reachable with Shift + wheel, the scrollbar, a trackpad's sideways gesture, or the keyboard: focusing a view reveals it, `ViewRef.reveal()` placing it `"nearest"` along horizontal scroll views (ADR 0006).

### 5.3 All 8 Modals

Every dialog is built on `components/ui.tsx`'s `ModalShell`: a centred card capped at 92% of the window height, with the body in a `Scroll` that has `flexShrink: 1`. The shrink is what bounds the body: NSH defaults `flexShrink` to 0, so a body left at `flexGrow: 0` sizes itself to its content, reports no scroll range, and strands every row below the window's bottom edge. Modals taller than the window (Settings at the 900 × 620 floor) must scroll.

The card keeps the width it asks for, and the header wraps to fit it: the title column takes `flex: 1` with `minWidth: 0`, so the subtitle wraps instead of demanding its single-line width, and the Close control is `flexShrink: 0`. Both are load-bearing at large text sizes, where NSH's default of not shrinking would let the text column grow past the card and push Close out beyond the card's clipped edge.

1. **`components/ActionPaletteModal.tsx` (`Ctrl+K`)**:
   - Searchable, keyboard-first command palette (`↑`/`↓` move, `Enter` runs, direct shortcut keystrokes run the matching action) with no per-row "Run" buttons. Each row shows a leading glyph, the label and hint, and a right-aligned shortcut badge.
   - Lists context-aware actions for the selected cipher (Copy Password, Copy Username, Copy TOTP, Open URL, Reveal Password, Export SSH Key, View Password History) plus global actions (Search Vault, Sync Vault, Open Password Generator, Create SSH Key, Lock Vault, Open Settings). `Search Vault` carries the `Ctrl+F` badge but no keystroke of its own: the palette's own key handling owns `Ctrl+F` while it is open, and the row focuses the vault search (selecting its query) once the palette has closed.
   - Action metadata, filtering, selection, and shortcut dispatch live in `store/actionPalette.ts`; the color palette stays in `theme/palette.ts`.
2. **`components/PasswordGeneratorModal.tsx` (`Ctrl+G`)**:
   - Mode tabs: **Password** vs **Passphrase**.
   - Dynamic wrapping secret preview container with digit highlighting and entropy strength badge (`bits` + Weak/Fair/Good/Strong/Very Strong).
   - Password controls: Length stepper (`5..=128`) — a `−`/`+` pair around a typed field, the mouse wheel over the row steps it one notch per event, and a typed value outside the range is reported not rewritten (the first stepper press snaps it into range); Uppercase, Lowercase, Numbers, Special, Avoid Ambiguous toggles whose thumb slides like an iOS switch, Min Numbers & Min Special steppers.
   - Passphrase controls: Word count stepper (`3..=20`) on the same rules, Separator input, Capitalize toggle.
   - The preview regenerates as soon as any option changes — a length, word count, toggle, separator or mode change re-rolls under the new rules, so the **Regenerate** button only re-rolls the same options; an invalid entry keeps the last secret and shows the validation error.
   - Copy & Close button.
   - The form's `Generate…` / `Ctrl+G` opens it in **fill mode**: the primary action becomes **Use Password** (`Enter`), which puts the secret straight into the open form's password field and never touches the clipboard. Both modes share the same option signals (`store/generatorOptions.ts`), so the rules a password was generated with do not change between the loose dialog and the form.
3. **`components/SshKeyModal.tsx`**:
   - Supports `"create"` (Generate new `ed25519`, `rsa-2048`, `rsa-4096`, `ecdsa-p256`, `ecdsa-p384` or Import existing OpenSSH private key into vault) and `"export"` (Write selected SSH key item to `~/.ssh/<filename>` with `0600`/`0644` permissions).
4. **`components/SshApprovalModal.tsx`**:
   - Displays pending SSH agent signing request (`title`, `action`, `key_name`, `fingerprint`, `client`, `command`, `forwarded` warning badge, `remembered` policy note, remaining queue count) with **Approve** and **Deny** buttons. Also supports standalone `ssh-approval` summon mode.
5. **`components/PasswordHistoryModal.tsx`**:
   - Lists previous passwords and change timestamps for the active Login item with individual copy buttons.
6. **`components/SettingsModal.tsx` (`Ctrl+,`)**:
   - 6 Tabs:
     - **General**: Server URL, Identity URL, Remember Email toggle, Show Website Icons toggle, Remember Last Search toggle, Check for Updates toggle, Download Directory, Max Attachment Size (MB).
     - **Appearance**: Theme Appearance (Dark Tokyo Night / Light Catppuccin Latte, persisted through the UI preferences bridge rather than the engine config) and Text size (a slider from 100% to 400% in 10% steps with a live percentage readout, persisted through the same preferences bridge). The display preferences live on their own tab so the connection form stays a form.
     - **Security**: Auto-Lock Timeout (minutes), Clipboard Clear Timeout (seconds), Quick Unlock toggle (`quick_unlock`) with the host provider’s label, SSH Agent toggle (`ssh_agent_enabled`), SSH Agent Confirmation Policy (`first-use`, `always`, `never`), Client mTLS Certificate & Key paths, Lock Now & Log Out actions.
     - **Diagnose**: Engine Health check cards (Engine Installed, Server Reachable, the host's keyring and clipboard rows, Memory Locked `mlock`) with a `Refresh` button. The keyring and clipboard rows are named for what the host really uses — "Secret Service Keyring" / `secret-tool` and "Wayland Clipboard" / `wl-copy` on Linux, "macOS Keychain" / Security.framework and "Clipboard" / the pasteboard on macOS — while each row's `ok` flag is the engine's value verbatim. Process memory is read from `/proc/self/statm` on Linux and from `ps -o rss=` on macOS; an unparseable reading yields zero rather than panicking.
     - **Logs**: Sanitized Server URL, Sanitized Log Viewer with All / Errors & Warnings / Info level filters and `"Copy Diagnostic Report"` and `"Refresh Health"` buttons.
     - **About**: App & Engine version, Git commit hash, Build date, Update check button (`checkUpdates(true)`), View Release Notes button, GitHub repository links.
7. **`components/ReleaseNotesModal.tsx`**:
   - Displays latest release version, title, publication time on the reader's clock, markdown release notes (`<TextView markdown={...} />`), and link to release page.
8. **`components/TypePickerModal.tsx` (`Ctrl+N`)**:
   - A compact `Login` / `Secure Note` choice with single-key, arrow, and Enter selection; it hands the type to the Inspector Form, which is what the old centred cipher form used to do after asking the tab instead.

### 5.4 Shell Layout Sizes (`theme/layout.ts`)

- **`theme/layout.ts`** is the single source of every layout size the shell derives from the window: `ITEM_LIST_MIN_WIDTH` (320), `ITEM_LIST_MAX_WIDTH` (560), `ITEM_LIST_WIDTH_RATIO` (0.3), `NAV_SIDEBAR_WIDTH` (240), `NAV_SIDEBAR_MIN_WINDOW_WIDTH` (1140), `MIN_LAYOUT_WIDTH` (900), `MIN_WINDOW_HEIGHT` (620) and `EMPTY_STATE_MAX_WIDTH` (420), plus the pure functions `itemListWidth(windowWidth)`, `shellContentWidth(windowWidth)`, `minimumWindowHeight()`, `windowTooShort(size)` and `sidebarForcedCollapsed(windowWidth)`.
- The two minimums are different kinds of thing. `MIN_WINDOW_HEIGHT` is a window floor (`windowTooShort()` compares against it), while `MIN_LAYOUT_WIDTH` is only a content width (`shellContentWidth()` keeps the content at it and the shell scrolls). The gate's displayed minimum comes from `minimumWindowHeight()`, so the predicate and the text can never disagree. Neither takes a scale: the text size must not raise the size the shell needs.
- `NAV_SIDEBAR_WIDTH` is fixed at every text size on purpose: it is a width that divides the window, not a length that makes room for text, and long names truncate to one line with a tooltip instead. That is what makes `NAV_SIDEBAR_MIN_WINDOW_WIDTH` (1140) valid at every text size. The arithmetic: collapsed, `MIN_LAYOUT_WIDTH` gives the inspector 550 points (`900 − 20 padding − 320 list − 10 gap`); expanded pays for the sidebar, a plain fixed column rather than a member of the resizable group, so only the one handle between the list and the inspector is owed — `240 + 20 + 320 + 9 + 550 = 1139`, rounded up. `sidebarForcedCollapsed(windowWidth)` is the one predicate the workspace's layout and the toggle's disabled state both read.
- It also owns the lengths that exist to make room for text: `LABEL_GUTTER_WIDTH` (132), `GENERATOR_LABEL_WIDTH` (130), `WIDE_INPUT_WIDTH` (160), `OTP_CELL_WIDTH` (40), `OTP_CELL_HEIGHT` (44), `INPUT_MIN_HEIGHT` (36), `SEARCH_CONTROL_HEIGHT` (32), and the pure `scaleLength(points, scale)` helper. `SYNC_INDICATOR_SIZE` (14) and `VAULT_ICON_SIZE` (16) keep the two visual icon sizes in the same module.
- **`theme/typeScale.ts`** is the single source of every text size: `TypeStep` (thirteen names), `TypeScale`, the base `TYPE_SCALE` ladder from `2xs` (9) to `7xl` (28), and the pure `scaleType(factor)`.
- `store/appStore.ts` exposes the reactive accessors beside `palette()`: `appFontScale` (the factor loaded from `ui.json` and set by the Text size slider), `totalScale()` (`fontScale() × appFontScale()`), `type()` (the ladder at the app factor, since `Text` applies the system factor itself) and `lengths()` (the seven text-room lengths at `totalScale()`).
- `components/Icon.tsx` keeps its `size` prop as the 100% value and multiplies it by `totalScale()` internally, so icon call sites stay unchanged. `GhostIconButton`'s 22-point hit area is a touch target and does not scale.
- `components/VaultItemList.tsx` reads `itemListWidth(windowSize().width)` at the point of use while collapsed; the list follows the window alone, so the text size cannot widen it past the 3:7 split and push the detail pane out; no geometry signal is stored. Expanded, the pane is handed its width and the list renders with `fit`, so the two geometry models never fight.
- `store/appStore.ts` keeps the expanded layout's own geometry: `sidebarCollapsed` (the persisted preference), `sidebarAllowed` (`!sidebarForcedCollapsed(windowSize().width)`), `sidebarExpanded` (both, the one predicate the layout reads), `sidebarToggleBlocked` (the user wants it, the window cannot), and `itemListPanelWidth` / `itemListPanelSize` / `markItemListWidthTouched`. The width is `null` until the first drag, meaning "follow the curve": `itemListPanelSize()` is `itemListWidth(window)` then, and the user's number afterwards. A window resize never rewrites either the preference or the dragged width.
- `src/ui_prefs.rs` carries the preference in `ui.json` beside the theme and the text size, as `sidebarCollapsed` (default `false`, so a fresh install and an upgrade both open expanded and the feature is not invisible on the first launch after it ships). A `ui.json` written before the sidebar shipped simply has no key and opens expanded; a patch that says nothing about the sidebar leaves it alone.
- `components/ItemInspector.tsx` lets its scroll body fill the pane: the sections are the cards, so a capped content column would leave a wide pane half empty. Section cards are 6-point rounded frames with 10 points of padding and an 8-point gap, and each field is a muted caption label above a medium-weight value with a 1pt rule between visible rows, matching the plugin's `ItemInspector.qml`. The item's icon, name, badges and category live at the top of the scroll body rather than in a header bar. Every spec list is built inside an `Each` binding, never in the component body, so a reveal toggle or a TOTP tick rebuilds the rows.
- `components/EmptyInspector.tsx` caps its two-line empty-state column at `EMPTY_STATE_MAX_WIDTH` and centres it.
- `store/shellScroll.ts` exposes `windowTooShortForShell()`, the one predicate the short-window gate and every keyboard path read. It passes the window size alone; the text size is not part of the question.
- `store/searchFocus.ts` owns the vault search field's native ref and the only three ways anything moves the keyboard into or out of it: `setSearchField` (the `<Input ref>` callback), `focusSearch(selectAll)` (drops any action focus, focuses the field, and selects the whole query when asked) and `blurSearch()`. The `Ctrl+F` binding, the palette's `Search Vault` row and `SearchHeader`'s auto-focus all call it, so they cannot drift apart. The ref is a module value rather than a signal: it is a native handle, and the next mount overwrites it.
- `store/cipherFormFocus.ts` owns the Inspector Form's field refs: each field registers under its key (`name`, `username`, `password`, `uri-N`, `notes`), `cipherFieldKeys()` sorts them into the order the form reads, and `focusedCipherField` says whether the keyboard is in a field or on a button. The password field's own handle lives here too, because the generator fills it from outside the form. Like the search's ref, the handles are module values rather than state.
- `cycleVaultFocus` in `store/appStore.ts` is the one Tab entry point: it walks the form's ring while a draft is open (`currentLayer()` reports `"form"`) and the vault's action ring otherwise, so the two Tab bindings cannot disagree. `registerActionElement` and `setCipherFormActionRing` are what let that ring move real focus onto the form's buttons, and `guardCipherFormLeave` is the one way a navigation leaves the form behind.
- `store/DateTime.ts` is the single source of every timestamp the interface shows. The engine hands out ISO-8601 instants in UTC, and `formatLocalDateTime(value)` renders them as `YYYY-MM-DD HH:mm GMT+X` on the reader's clock, with `gmtOffset(date)` spelling the zone (`GMT+8`, `GMT-5`, `GMT+5:30`). No value formats as `""`, and a string that is not a timestamp comes back unchanged. The item's Created/Updated rows, the footer's sync time, a password history entry's change date and a release's publication time all go through it; the About tab's build date is a build identifier rather than a moment, so it stays as the engine writes it.

### 5.5 Tray and Window Lifecycle

- The tray sits beside the views and modals as a second, small view of the same store, not as a second driver of the app. `store/tray.ts` is a pure builder: given the phase, pending SSH approval and window visibility, it returns an icon, tooltip and menu. It reads no signal, touches no window and performs no IO, so the same inputs always give the same description. The icon is `assets/tray-icon.png` in every state; the tooltip names the phase or the waiting SSH client, and the menu's enabled items carry the actionable part of the state. The tray sets no colored title runs because Waybar and most Linux panels draw only the icon.
- `store/trayWiring.ts` is the only place that joins that description to the platform. `App.tsx` calls `installTray()` once at module scope, never from `App()`, so a re-render cannot add a second listener. One effect follows the main window, its visibility and the store signals, then calls `Tray.set`. A left click and the menu's Show/Hide item share the same toggle: hide a visible window, `focus()` a hidden one. Settings… focuses first, then opens the existing settings modal.
- `nsh.json` sets `window.closeOnPress: false`, so the close button reports a press instead of ending the app. The one close listener hides the window. The process, the tray icon, the vault session and the daemon all keep running, and the window is still open to the app even though it is off screen. `Quit` is a separate menu item calling `Application.quit()`; no window close, hide or quit sends a lock, logout or daemon `stop`.
- The three relationships in §2.1 do not change: the window is a view, the daemon owns the vault session, and the app is a client. The tray is another view of that session, not an owner. The daemon's idle auto-lock remains the authority on when the session ends; a tray update never touches its timer. `capabilities.application` is granted for the tray, quit and main-window focus. The app does not use global shortcuts or launch-at-login, and `homeDir` and `statusBar` are not granted. Launch-at-login is deferred, and Hyprland does not read XDG autostart entries, so a future switch must state in the UI that it has no effect there.
- In headless `nsh test` the tray is a safe no-op: `isAvailable` is false and no icon is asserted. Tests cover the pure builder's three states and menu matrix plus the show/hide seam. The rationale and the user-visible trade-off are recorded in `docs/specs/tray_icon_spec.md` and ADR 0004.

---

## 6. Runtime Memory Footprint Optimization (< 150 MB RSS Target)

Profiling `nsh run --window-size 1440x960` on Linux with GTK4 + dual AMD Vulkan drivers (`amdvlkpro64.so` + `libvulkan_radeon.so`) showed ~434 MB RSS when unconfigured. To bring resident memory down to ~110–140 MB RSS:

1. **Pin Linux to One Lightweight GPU Driver (`configure_linux_renderer`)**:
   - On hybrid AMD + NVIDIA systems with several ICDs installed (`amd_pro_icd64.json`, `nvidia_icd.json`, `radeon_icd.json`, `10_nvidia.json`, `50_mesa.json`), GTK4 and `wgpu` can enumerate both Vulkan and EGL across every driver. That loads `amdvlkpro64.so`, `libnvidia-gpucomp.so`, `libnvidia-eglcore.so`, `libvulkan_radeon.so`, `libgallium.so`, `libLLVM.so`, plus large anonymous GPU heaps.
   - `configure_linux_renderer()` in `src/lib.rs` runs from a `#[used] #[unsafe(link_section = ".init_array")]` constructor before `gtk::init()` and again at the top of `OmawardenBridge::boot()`. It respects any value the user already set and otherwise applies:
     - `GSK_RENDERER=ngl`
     - `WGPU_BACKEND=vulkan` (no simultaneous GL/EGL backend)
     - `WGPU_POWER_PREFERENCE=low_power`
     - `VK_DRIVER_FILES` **and** `VK_ICD_FILENAMES` set to the first existing Mesa ICD in this order: `radeon_icd.x86_64.json`, `radeon_icd.json`, `intel_icd.x86_64.json`, `intel_icd.json` under `/usr/share/vulkan/icd.d/`
     - `__EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/50_mesa.json` when that file exists
   - Pinning the ICD stops Vulkan from `dlopen`ing the proprietary AMD PRO and NVIDIA stacks; pinning the EGL vendor file stops `libEGL` from loading `10_nvidia.json`.
2. **Size-Optimized Profiles via `.cargo/config.toml`**:
   - `nsh dev` / `nsh run` invoke Cargo against `.nsh/rust/Cargo.toml` and `.nsh/rust/gpui/Cargo.toml` as workspace roots, which can cause Cargo to ignore `[profile.dev]` in this repository's `Cargo.toml`. The unoptimized host binary then reaches ~1.5 GB on disk.
   - `.cargo/config.toml` applies the profiles regardless of the workspace root:
     ```toml
     [profile.dev]
     opt-level = "s"
     debug = 0
     strip = "debuginfo"

     [profile.dev.package."*"]
     opt-level = "s"
     debug = 0

     [profile.release]
     opt-level = "s"
     lto = "thin"
     strip = "symbols"
     codegen-units = 1
     ```
   - This shrinks the debug host binary and the release runner, and reduces mapped executable RSS.
3. **Windowed / Capped Vault List Rendering (`components/VaultItemList.tsx`)**:
   - Avoid mounting hundreds or thousands of GTK `<Button>` row subtrees simultaneously in `<Each of={store.visibleItems()}>`.
   - Render a windowed slice (`visibleLimit` defaults to `80`, resets to `80` when filters change, and grows automatically when keyboard navigation approaches the end) with a `Show more (… remaining)` button at the bottom of the scroll list.
   - Rows are keyed by the cipher (`<Each … key={(item) => item.id}>`), so NSH moves a row with its cipher instead of redrawing a different cipher into its slot, and the row action id is `cipher-row-${id}`, so the registered action stays valid when a reorder moves its row: `actionOrder` is the app's Tab ring and holds first-registration order.
4. **Hot-Path FilterProjection Without Snapshot or Widget Churn**:
   - Category, scope, folder, and search changes update only `filteredItems()`, which filters the cached `rawItems` in memory. They perform no daemon IPC, no keyring lookups, and no `snapshot.set()`.
   - Phase and modal branches use `<If when={…}>` rather than bare JSX ternaries, so the `<VaultWorkspace />` subtree stays mounted across filter changes and inner badge views update in place instead of being recreated.

---

## 7. Verification & Acceptance Criteria

1. Initialize a git repository in this checkout (`git init`, `git remote add origin https://github.com/omawarden/omawarden-app.git`). Do **NOT** push to remote.
2. Zero `Command::new("omawarden")` calls in `src/lib.rs` — daemon startup is delegated to `omawarden::daemon::ensure_daemon_running()` (the engine resolves and launches the executable), and all authentication (`login_password`, `login_apikey`, `unlock`, `quick_unlock`, `get_status`) executes in-process via the `omawarden` Rust crate.
3. Run `~/.local/share/mise/installs/github-longbridge-nsh/latest/bin/nsh check` — must complete with **0 errors and 0 warnings**.
4. Run `cargo test` — unit tests in `src/lib.rs` must pass 100%.
5. Run `~/.local/share/mise/installs/github-longbridge-nsh/latest/bin/nsh test` — headless UI tests in `App.test.tsx` must pass 100%.
6. Verify `nsh run --window-size 1440x960` resident memory (`RSS` in `ps` / `/proc/<pid>/smaps_rollup`) drops from ~434 MB to well under 200 MB (target ~110–150 MB) and no `amdvlkpro64.so` is loaded in `/proc/<pid>/maps`.
