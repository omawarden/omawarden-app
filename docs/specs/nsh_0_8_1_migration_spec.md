# NSH 0.8.1 Migration Specification

This document specifies the migration of `omawarden-app` from Native Shell (NSH)
0.6.1 to NSH 0.8.1: the framework version, the unchanged app version, the local
and CI toolchain, the trimmed Linux packaging dependencies, and the repository
documentation. It also records every 0.7.x and 0.8.x breaking change checked
against the codebase and found **not** to apply, the 0.7/0.8 features split into
follow-up tickets, and the features deliberately not adopted.

---

## 1. Two versions, not one

| | Before | After | Where |
| --- | --- | --- | --- |
| **NSH Version** | 0.6.1 | **0.8.1** | `nsh` CLI pin, `nsh-core` / `nsh-base` |
| **App Version** | 0.6.0 | **0.6.0** | `Cargo.toml [package] version`, `nsh.json version` |

As defined in `GLOSSARY.md`, the two versions are independent. Because `0.6.0`
has not been cut as a stable release yet (only the rolling `dev` tag exists),
this migration moves `NSH Version` alone and keeps `App Version` at `0.6.0`,
avoiding churn in mock version fixtures and packaging examples.

### 1.1 Why 0.8.1

`0.8.1` is a patch release on top of `0.8.0` (108 performance and bug fixes, no
new public API, no breaking changes over `0.8.0`). Moving directly from `0.6.1`
to `0.8.1` brings the full `0.7.0` + `0.8.0` + `0.8.1` performance and size
improvements in one step:

- **Linux input latency and memory**: engine responses to input paint in the
  next frame (hover/click p50 drops from ~13 ms to ~7 ms), GTK shortcut
  eligibility checks defer until a trigger matches, idle canvas tiles / shadow /
  image caches and cleared canvas rasters are reclaimed, and resizing views no
  longer re-bake continuous shadows every frame.
- **macOS performance**: AppKit no longer lays out the window on every scroll
  frame, text rasters pack into shared atlas surfaces, unused text surfaces are
  reclaimed, and text-only leaves stay out of the view hierarchy.
- **Core engine**: Taffy 0.16 (5–18% faster first-frame layout), linear keyed
  list reconciliation, cached Tailwind token parsing, skipped idle collections
  and unchanged overlay/hint sync per commit, and preserved row layout when only
  a column's height changes.
- **Smaller release runners**: Linux and macOS release runners link only the
  parts the app imports (with fat LTO), and apps without `WebView` or media no
  longer link WebKitGTK or GStreamer.

## 2. Objectives & Scope

1. **Framework**: `nsh-core` / `nsh-base` → `0.8.1`; the `nsh` CLI pinned in
   `mise.toml`, installed by `.github/workflows/ci.yml` and
   `.github/workflows/release-dev.yml`, and named by `scripts/check_ci.sh`
   → `0.8.1`; `Cargo.lock` re-resolved.
2. **App version**: unchanged at `0.6.0`.
3. **Linux build dependencies**: remove `libwebkitgtk-6.0-dev`,
   `libgstreamer1.0-dev`, and `libgstreamer-plugins-base1.0-dev` from
   `.github/workflows/release-dev.yml` (verified by packaging and `ldd`).
   Keep `packaging/build-appimage.sh` because the release AppImage injects the
   bundled `omawarden` daemon, Polkit `.policy`, and `.desktop` file.
4. **Documentation**: this spec, `GLOSSARY.md` (`NSH Version` example),
   `README.md`, `ARCHITECTURE.md`, and a new 0.8.1 measurement section appended
   to `docs/PERFORMANCE.md` (historical baseline rows untouched).
5. **Follow-up tickets**: split selected 0.7/0.8 desktop features into separate
   tracking issues after the upgrade is verified (§5).
6. **Validation**: `nsh check`, `nsh test`, `nsh package --target linux`,
   `cargo fmt --all --check`, `scripts/check_privacy.py`,
   `scripts/check_aur_pkgbuild.sh`, `./scripts/check_ci.sh`.

## 3. File-level changes

### 3.1 Rust and toolchain

- `Cargo.toml`: `nsh-core = "0.8.1"`, `nsh-base = "0.8.1"`. `version` remains
  `"0.6.0"`.
- `Cargo.lock`: re-resolved for `0.8.1`.
- `mise.toml`: `"github:longbridge/nsh" = "0.8.1"` and GPUI task comment updated
  to `0.8.1`.
- `rust-toolchain.toml`: unchanged (`1.99.1`).

### 3.2 CI and packaging

- `.github/workflows/ci.yml`: both Linux and macOS jobs install `nsh` `v0.8.1`
  through `native-shell/setup-nsh@v1` with `version: v0.8.1`.
- `.github/workflows/release-dev.yml`: installs `nsh` `v0.8.1` through the same
  action and drops `libwebkitgtk-6.0-dev`, `libgstreamer1.0-dev`, and
  `libgstreamer-plugins-base1.0-dev` from the Linux apt step.
- `packaging/generate-aur-pkgbuild.sh` and `README.md`: drop `webkitgtk-6.0`
  from the Linux runtime prerequisites (`readelf -d` on the 0.8.1 release binary
  confirms `libgtk-4.so.1` is linked without WebKitGTK or GStreamer).
- `scripts/check_ci.sh`: missing-`nsh` message names `v0.8.1`.

### 3.3 Documentation

- `README.md`: `nsh` prerequisite and GPUI note updated to `0.8.1`.
- `ARCHITECTURE.md`: `nsh` version in §1 and toolchain paths updated to `0.8.1`.
- `GLOSSARY.md`: `NSH Version` example updated so `0.8.1` carrying `0.6.0`
  remains visibly independent.
- `docs/PERFORMANCE.md`: appends a 0.8.1 measurement section (binary size and
  resident memory) without altering the 2026-11-08 baseline rows.

## 4. Verified unaffected

Every breaking change across `0.7.0` and `0.8.0` (`0.7.1`, `0.7.2`, and `0.8.1`
have no breaking changes) was checked against the codebase:

| 0.7.0 / 0.8.0 change | Why it does not apply |
| --- | --- |
| Desktop windows close independently; app without `<Window>` quits on close unless `application.quitMode` is set | `nsh.json` sets `window.closeOnPress: false` and `store/trayWiring.ts` intercepts `closePress` to call `win.hide()`, so closing the button hides rather than destroys the main window. Explicit `quitMode` + macOS `reopen` is tracked in §5. |
| `Speech` / `Share` moved to `nsh-extra`; sign-in sessions moved to `nsh-oauth2`; `SegmentedControl`/`Switch`/`DateTimePicker` left `nsh/mobile` | None of these modules or `nsh/mobile` are imported anywhere in the tree. (`Switch` is imported from `nsh/base`, not `nsh/mobile`.) |
| `nsh-extra` version matches building `nsh` | No `nsh-extra` dependency. |
| Focus and keys (macOS pointer press focus, raw key bubbling, `captureKeys` Escape precedence, Dialog focuses first control, Linux GTK no longer auto-focuses first input on map) | All 447 tests (including `Keymap.test.tsx`, `searchFocus.test.ts`, and `App.test.tsx` modal/focus suites) pass unchanged. Forms rely on explicit `autoFocus` and `InputRef.focus()`. |
| Events (`clickCount: 0` on keyboard/a11y press, Linux UI Events media key names, notification press scope) | None of these event fields or notification handlers are used. |
| Results instead of silence (`Clipboard.writeText`, Web `Storage.setItem`, `checkForUpdate`, `open_auth_session`, `host.call` without host) | Clipboard and storage live in Rust; the app does not use NSH's updater or auth sessions; `host.call` runs only against the native bridge. |
| Tree depth limit (1024 levels) | View hierarchy is shallow (well under 100 levels). |
| RichEditor Tiptap alignment | No `RichEditor` in the tree. |
| Android `ContextMenu` / `DockArea` / iOS `WebView` | Desktop-only app; none of these components are used. |
| Packaging omits WebKitGTK / WebView2 without `WebView`; Git `nsh-core` pin check | The app uses no `WebView` (this is a size win); `Cargo.toml` pins `nsh-core` by crates.io version, not Git rev. |
| Rust API (`HttpRequest.cache`, `element::Stack`→`NavStack`, `ops::Dialog`→`AlertDialogRequest`, new struct fields) | `src/diagnostics.rs` constructs `HttpRequest` via `HttpRequest::get(...)` builder, not a struct literal; no Rust element/dialog literals are used. |
| Stricter build checks (unresolved imports, `assets!`, UI set paths, `WebSocket` feature gate) | `nsh check` reports zero diagnostics; the app does not use `WebSocket` or `assets!`. |

`nsh check` reports zero diagnostics, and `nsh test` reports **447 tests:
447 passed, 0 failed** on 0.8.1.

### 4.1 The `statusBar` warning is gone

On NSH 0.6.1, `nsh test` printed
`warn the status bar is not granted: add "statusBar": true to capabilities in nsh.json`
before most tests. On NSH 0.8.1 this warning no longer appears (0 occurrences in
the full test run), without granting `capabilities.statusBar`.

## 5. Follow-up Tickets

The following 0.7.x / 0.8.x capabilities are worth adopting in `omawarden-app`
but are intentionally split out of the framework migration so each gets its own
design, tests, and review:

1. **Desktop lifecycle (`reopen` & `application.quitMode`)** (#120): wire the
   `reopen` event so clicking the macOS Dock icon restores a hidden-to-tray
   window, and align `application.quitMode` explicitly with ADR 0004.
2. **Native `TitleBar` adaptation** (#121): evaluate `nsh/base`'s `TitleBar` for
   macOS hidden-titlebar / traffic-light inset handling (continuing
   `docs/specs/macos_adaptation_spec.md`).
3. **Keyboard & focus ergonomics (`overFocused` / `captureKeys="text"`)** (#122):
   evaluate simplifying global shortcuts while editing and type-to-search focus
   routing with `keymap.bind(..., { overFocused: true })` and
   `captureKeys="text"`.
4. **CI test concurrency & Linux packaging formats (`nsh test --jobs`,
   `app.accessibility()`, `nsh package --format deb|rpm`)** (#123): evaluate
   parallel test runs in CI and `.deb`/`.rpm` packaging while preserving bundled
   daemon and Polkit policy injection.

## 6. Deliberately not adopted

- **Built-in NSH updater (`promptForUpdate` / delta downloads)**: the app reads
  GitHub releases itself in `src/diagnostics.rs` and Arch/AUR users update
  through the package manager.
- **`nsh-extra`, `nsh-oauth2`, `nsh-system-controls`**: mobile / OAuth2 /
  camera / speech / share modules not needed by this desktop app.
- **`DataTable`, `RichEditor`, `GpuView`**: not used by the vault UI.
- **`homeDir`, `statusBar`, `window.minSize`**: unchanged from
  `nsh_0_6_1_migration_spec.md` §5 and ADR 0002.

## 7. Validation

Run from the repository root with `nsh` 0.8.1 on `PATH`:

```sh
nsh check
nsh test
nsh package --target linux --out .nsh/out
cargo fmt --all --check
python3 scripts/check_privacy.py
bash scripts/check_aur_pkgbuild.sh
./scripts/check_ci.sh
```
