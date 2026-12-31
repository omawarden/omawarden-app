# NSH 0.12.0 Migration Specification

This document specifies the migration of `omawarden-app` from Native Shell (NSH)
`0.11.1` to NSH `0.12.0`: the framework version, the unchanged app version and
engine pin, the local and CI toolchain, and the repository documentation. It
also records every `0.12.0` breaking and behavioural change verified against the
codebase, the `0.12` capabilities deferred to future work, and what was
deliberately not adopted.

---

## 1. Two versions, not one

| | Before | After | Where |
| --- | --- | --- | --- |
| **NSH Version** | `0.11.1` | **`0.12.0`** | `nsh` CLI pin, `nsh-core` / `nsh-base` |
| **App Version** | `0.7.0` | **`0.7.0`** | `Cargo.toml [package] version`, `nsh.json version` |
| **Omawarden Engine** | `a9acd63` | **`a9acd63`** | `Cargo.toml` git rev pin (untouched) |

As defined in `GLOSSARY.md`, `NSH Version` and `App Version` are independent.
This migration advances `NSH Version` alone and keeps `App Version` at `0.7.0`
and the `Omawarden Engine` pin unchanged.

### 1.1 Why 0.12.0 directly

`0.12.0` changes more default behaviour than `0.11` did, so it is a behavioural
upgrade as well as a version bump. Moving from `0.11.1` to `0.12.0` in one step
brings:

- **Corrected defaults**: controlled `Input` reverts to its `value` on any
  signal write it reads, `TitleBar` adds horizontal padding to the window-button
  space instead of replacing it, and resize handles report the `splitter` role
  instead of `adjustable`.
- **Toolchain**: `nsh check` runs TypeScript 7.1.2.
- **Linux packaging**: packages depend on WebKitGTK only when the app may show
  a web view, and packaged Linux logs move to `$XDG_STATE_HOME/<app id>/logs`.
- **New capabilities** (not adopted here): notifications with actions,
  `smoothWheel` / `wheelMomentum`, `restartToPackage`, file-drop modifiers,
  `contextMenu`, and `mailto` schemes.

`0.12.0` requires Rust `1.97`; the repository stays on `1.99.1`.

## 2. Objectives & Scope

1. **Framework**: `nsh-core` / `nsh-base` → `0.12.0`; the `nsh` CLI pinned in
   `mise.toml`, installed by `.github/workflows/ci.yml`,
   `.github/workflows/release-dev.yml`, and `.github/workflows/release.yml`,
   and named by `scripts/check_ci.sh` → `0.12.0`; `Cargo.lock` re-resolved.
2. **App version & engine pin**: `App Version` unchanged at `0.7.0`;
   `omawarden` engine revision pin in `Cargo.toml` unchanged.
3. **Documentation & Glossary**: update `GLOSSARY.md` (`NSH Version` records
   that `0.12.0` carries `0.7.0`), `README.md`, `ARCHITECTURE.md`, and add this
   migration specification.
4. **Validation**: `nsh check`, `nsh test`, `nsh package --target linux --out
   .nsh/out` (verifying zero WebKitGTK/GStreamer linkage), `cargo fmt --all
   --check`, `python3 scripts/check_privacy.py`, `bash
   scripts/check_aur_pkgbuild.sh`, `bash scripts/check_engine_pin.sh`, and
   `./scripts/check_ci.sh`.

`nsh.json` is not changed: no `features` declaration is added because the app
has no built-in updater and no web view.

## 3. File-level changes

### 3.1 Rust and toolchain

- `Cargo.toml`: `nsh-core = "0.12.0"`, `nsh-base = "0.12.0"`. `version` remains
  `"0.7.0"` and `omawarden` rev pin remains `a9acd63`.
- `Cargo.lock`: re-resolved for `0.12.0` (`nsh-core`, `nsh-base`, `nsh-macros`
  all at `0.12.0`; `nsh-core` picks up its `unicode-segmentation` dependency).
  The `omawarden-engine` entry stays at `0.21.0` with no source-line drift.
- `mise.toml`: `"github:longbridge/nsh" = "0.12.0"` and GPUI task comment
  updated to `0.12.0`.
- `rust-toolchain.toml`: unchanged (`1.99.1`).

### 3.2 CI and local verification

- `.github/workflows/ci.yml`: both Linux (`ubuntu-24.04`) and macOS
  (`macos-latest`) jobs install `nsh` `v0.12.0` via `native-shell/setup-nsh@v1`
  with `version: v0.12.0`.
- `.github/workflows/release-dev.yml`: installs `nsh` `v0.12.0` via
  `native-shell/setup-nsh@v1` with `version: v0.12.0`.
- `.github/workflows/release.yml`: installs `nsh` `v0.12.0` via the pinned
  `native-shell/setup-nsh@1c198b17b9d7af36855917cf8c1934652c70e54c` action.
- `scripts/check_ci.sh`: missing-`nsh` message names `v0.12.0`.

### 3.3 Documentation and Glossary

- `GLOSSARY.md`: `NSH Version` records that `0.12.0` carries `0.7.0` (and
  `0.11.1` carried `0.7.0`). `Release Bundle` is unchanged.
- `README.md`: updated `nsh` prerequisite and Linux GTK 4 note to `0.12.0`.
- `ARCHITECTURE.md`: updated `nsh` version in §1 and toolchain paths to
  `0.12.0`.

## 4. Breaking-change verification (`0.12.0`)

Every breaking and behavioural change in `0.12.0` was checked against the
codebase:

| `0.12.0` change | Verification result |
| --- | --- |
| Controlled `Input` reverts to its `value` on any write to a signal it reads | **Verified**: Inspector Form and other form inputs are backed by the draft signal and update it synchronously; the headless form suite passes unchanged (**552 tests, 0 failures**). No source change needed. |
| `TitleBar` adds horizontal padding to the window-button space instead of replacing it | **Unaffected**: horizontal padding lives on the inner views (`components/NavSidebar.tsx`, `components/SearchHeader.tsx`), not on `TitleBar`; the auth title bar has no padding. Layout and headless tests pass unchanged. |
| Resize handles report the `splitter` role instead of `adjustable` | **Unaffected**: zero `adjustable` references in source or tests; the `ResizablePanelGroup` accessibility tests pass unchanged. |
| `nsh check` runs TypeScript 7.1.2 | **Verified**: `nsh check` passes with zero errors and no type suppression. |
| Linux packages depend on WebKitGTK only when the app may show a web view | **Verified**: the Linux package links GTK 4 / Pango / Cairo / HarfBuzz / Wayland only; `readelf -d` shows no WebKitGTK or GStreamer linkage. |
| Packaged Linux logs move to `$XDG_STATE_HOME/<app id>/logs` | **Unaffected**: the app does not read `process.logFile`. |
| `openUrl` changes | **Unaffected**: the app's `store.openUrl` calls its own `OmawardenBridge.launchUrl` native module and opens no custom URL schemes. |
| `selectionMenu`, `RichEditor`, `StarterKit`, `WebView`, `<Video>`, `DataTable`, `Storage`, `fetch`, `Picker`, `UrlScheme`, `GpuView` changes | **Unaffected**: none of these NSH APIs are used in the app. Folder picking is the app's own `OmawardenBridge.pickFolder` backed by `rfd` (`src/platform.rs`). |
| Prebuilt-runner packaging speed-up | **Not applicable**: the app has its own Rust crate. |
| NSH crates require exact matching versions | **Applied**: `nsh-core`, `nsh-base`, `nsh-macros` all resolved to `0.12.0` together. |

## 5. Deferred `0.12` capabilities

The following `0.12` capabilities are worth evaluating in future work and are
catalogued here without opening speculative tracking issues:

1. **Notifications with actions**: richer native notifications for SSH approval
   or background daemon events; the current app uses in-app alerts and the tray.
2. **`smoothWheel` / `wheelMomentum`**: smoother scrolling on the item list and
   inspector if the default wheel behaviour feels coarse.
3. **`restartToPackage`**: restart into a packaged build after an update, if the
   release flow ever moves off GitHub Releases and the package manager.
4. **File-drop modifiers**: modifier-aware drag-and-drop for attachments or
   import.
5. **`contextMenu`**: native context menus for list items or text fields.
6. **`mailto` schemes**: opening mail links if a field ever surfaces them.
7. **Editor and table changes**: only relevant if `RichEditor` or `DataTable`
   are adopted.
8. **`FileDialog` (`nsh/desktop`)** replacing the custom `rfd` dialogs in
   `src/platform.rs`: deferred from the `0.11.1` migration and still open.

## 6. Deliberately not adopted

- **Built-in NSH updater (`promptForUpdate` / delta downloads)**: unchanged from
  `nsh_0_8_1_migration_spec.md` §6 (`src/diagnostics.rs` checks GitHub releases
  directly and Arch/AUR users update through the package manager).
- **`nsh.json` `features` declaration**: no `features` are declared because the
  app has no built-in updater and no web view.
- **`nsh package --format deb|rpm`**: unchanged from
  `nsh_0_10_1_migration_spec.md` §6; Linux Release Bundles still ship the
  external Bundled Daemon (`omawarden`) plus Polkit policy and install scriptlet
  outside NSH's built-in packager.
- **`nsh-extra`, `nsh-oauth2`, `nsh-system-controls`, `DataTable`,
  `RichEditor`, `GpuView`**: not needed by this desktop app.
- **`homeDir`, `statusBar`, `window.minSize`**: unchanged from
  `nsh_0_6_1_migration_spec.md` §5 and ADR 0002.

## 7. Validation

Run from the repository root with `nsh` `0.12.0` on `PATH`:

```sh
nsh check
nsh test
nsh package --target linux --out .nsh/out
readelf -d .nsh/out/Omawarden/Omawarden | grep NEEDED
cargo fmt --all --check
python3 scripts/check_privacy.py
bash scripts/check_aur_pkgbuild.sh
bash scripts/check_engine_pin.sh
./scripts/check_ci.sh
```

Results on Linux (x86_64):

- `nsh check`: 0 errors, 0 warnings (TypeScript 7.1.2).
- `nsh test`: **552 tests passed, 0 failed**.
- `nsh package --target linux --out .nsh/out`: succeeded; `readelf -d` lists
  GTK 4 / Pango / Cairo / HarfBuzz / Wayland only, with no WebKitGTK or
  GStreamer linkage.
- `cargo fmt --all --check`, `scripts/check_privacy.py`,
  `scripts/check_aur_pkgbuild.sh`, `scripts/check_engine_pin.sh`: all pass.
- `./scripts/check_ci.sh`: stops at its strict engine-pin step because the local
  sibling checkout HEAD (`ef023b6`) is ahead of the unchanged engine pin
  (`a9acd63`). This is a pre-existing local condition unrelated to the NSH
  upgrade; every remaining step (`check_privacy.py`, `check_aur_pkgbuild.sh`,
  `cargo fmt`, `nsh check`, `nsh test`) was run individually and passed.
