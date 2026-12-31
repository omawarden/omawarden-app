# NSH 0.11.1 Migration Specification

This document specifies the migration of `omawarden-app` from Native Shell (NSH)
`0.10.1` to NSH `0.11.1`: the framework version, the unchanged app version and
engine pin, the local and CI toolchain, and the repository documentation. It
also records every `0.11.0` and `0.11.1` breaking change verified against the
codebase, the `0.11` capabilities deferred to future work, and what was
deliberately not adopted.

---

## 1. Two versions, not one

| | Before | After | Where |
| --- | --- | --- | --- |
| **NSH Version** | `0.10.1` | **`0.11.1`** | `nsh` CLI pin, `nsh-core` / `nsh-base` |
| **App Version** | `0.7.0` | **`0.7.0`** | `Cargo.toml [package] version`, `nsh.json version` |
| **Omawarden Engine** | `a9acd63` | **`a9acd63`** | `Cargo.toml` git rev pin (untouched) |

As defined in `GLOSSARY.md`, `NSH Version` and `App Version` are independent.
This migration advances `NSH Version` alone and keeps `App Version` at `0.7.0`
and the `Omawarden Engine` pin unchanged.

### 1.1 Why 0.11.1 directly

`0.11.1` is a fix and performance release for `0.11.0` with no API additions or
removals, so upgrading to it is a version bump over `0.11.0`. Moving from
`0.10.1` to `0.11.1` in one step brings:

- **Performance and memory**: lower CPU and memory across desktop hosts,
  faster list and page switches, and Linux paragraph preparation in linear
  time.
- **Crash and freeze fixes**: bounded SVG nesting/fonts, extreme input in core
  and JS, and a Linux Wayland freeze when a window is shown again from the tray
  with a popover open (`#8005`), which directly affects the tray workflow.
- **Linux keyboard fixes**: bound letters run their binding instead of typing
  (`#7962`), popup/tab focus fixes, and a user's GTK theme no longer bleeds
  into inputs, alerts and transparent windows (`#7718`, `#7534`).
- **Smaller packages and patches**: zstd-compressed `.nshpkg` payloads and
  `nsh update-manifest --previous-package` patches.
- **Toolchain consistency**: removes version drift between the local `0.11.1`
  `nsh` CLI and the repository's toolchain pin and CI workflows.

`0.11.1` requires Rust `1.97`; the repository stays on `1.99.1`.

## 2. Objectives & Scope

1. **Framework**: `nsh-core` / `nsh-base` → `0.11.1`; the `nsh` CLI pinned in
   `mise.toml`, installed by `.github/workflows/ci.yml`,
   `.github/workflows/release-dev.yml`, and `.github/workflows/release.yml`,
   and named by `scripts/check_ci.sh` → `0.11.1`; `Cargo.lock` re-resolved.
2. **App version & engine pin**: `App Version` unchanged at `0.7.0`;
   `omawarden` engine revision pin in `Cargo.toml` unchanged.
3. **Documentation & Glossary**: update `GLOSSARY.md` (`NSH Version` records
   that `0.11.1` carries `0.7.0`), `README.md`, `ARCHITECTURE.md`, and add this
   migration specification.
4. **Validation**: `nsh check`, `nsh test`, `nsh package --target linux --out
   .nsh/out` (verifying zero WebKitGTK/GStreamer linkage), `cargo fmt --all
   --check`, `python3 scripts/check_privacy.py`, `bash
   scripts/check_aur_pkgbuild.sh`, `bash scripts/check_engine_pin.sh`, and
   `./scripts/check_ci.sh`.

## 3. File-level changes

### 3.1 Rust and toolchain

- `Cargo.toml`: `nsh-core = "0.11.1"`, `nsh-base = "0.11.1"`. `version` remains
  `"0.7.0"` and `omawarden` rev pin remains `a9acd63`.
- `Cargo.lock`: re-resolved for `0.11.1` (including `nsh-macros`, `taffy`
  0.17, `read-fonts` 0.47, `skrifa` 0.50, and `windows-sys` 0.61).
- `mise.toml`: `"github:longbridge/nsh" = "0.11.1"` and GPUI task comment
  updated to `0.11.1`.
- `rust-toolchain.toml`: unchanged (`1.99.1`).

### 3.2 CI and local verification

- `.github/workflows/ci.yml`: both Linux (`ubuntu-24.04`) and macOS
  (`macos-latest`) jobs install `nsh` `v0.11.1` via `native-shell/setup-nsh@v1`
  with `version: v0.11.1`.
- `.github/workflows/release-dev.yml`: installs `nsh` `v0.11.1` via
  `native-shell/setup-nsh@v1` with `version: v0.11.1`.
- `.github/workflows/release.yml`: installs `nsh` `v0.11.1` via the pinned
  `native-shell/setup-nsh@1c198b17b9d7af36855917cf8c1934652c70e54c` action.
- `scripts/check_ci.sh`: missing-`nsh` message names `v0.11.1`.

### 3.3 Documentation and Glossary

- `GLOSSARY.md`: `NSH Version` records that `0.11.1` carries `0.7.0` (and
  `0.10.1` carried `0.6.0`). `Release Bundle` is unchanged because the
  explicit macOS `--sign -` requirement from `0.10` still applies.
- `README.md`: updated `nsh` prerequisite and Linux GTK 4 note to `0.11.1`.
- `ARCHITECTURE.md`: updated `nsh` version in §1 and toolchain paths to
  `0.11.1`.

## 4. Breaking-change verification (`0.11.0` / `0.11.1`)

Every breaking and behavioral change across `0.11.0` and `0.11.1` was checked
against the codebase:

| `0.11.0` / `0.11.1` change | Verification result |
| --- | --- |
| TSX `Picker.pickFolder({ limit })` / `pickSavePath(...)` replaced by `FileDialog` from `nsh/desktop` | **Unaffected**: no NSH `Picker` usage. Folder picking is the app's own `OmawardenBridge.pickFolder` native module backed by `rfd` (`src/platform.rs`); `FileDialog` adoption is deferred (§5). |
| Rust `pick_paths(OpenDialog…)` / `pick_save_path(SaveDialog…)` replaced by `file_dialog()` | **Unaffected**: no NSH file-dialog builder usage; `src/platform.rs` uses `rfd::FileDialog`. |
| Rust `coords_at_pos(pos)` → `coords_at_pos(pos, 1)` | **Unaffected**: zero usages. |
| TSX `NavPage` no longer slides on desktop by default | **Unaffected**: no `NavPage` / `NavStack` usage; navigation is app-owned state. |
| CLI diagnostics with `code == "nsh-warning"` also match `nsh-unknown-key` / `nsh-invalid-value` | **Unaffected**: `nsh check` passes with zero diagnostics. |
| `DataTable` follows `columns` key order; hidden columns in `order` | **Unaffected**: no `DataTable` usage. |
| Shared elements morph by default; `sharedResize` | **Unaffected**: no shared-element transitions. |
| `Select` / `Combobox` popup sizing; list width styling | **Unaffected**: no `Select` / `Combobox` from `nsh/base`; only `Button`, `Checkbox`, `Input`, `Progress`, `ResizablePanel`, `ResizablePanelGroup`, `Slider`, `Switch`, `TextView`, `TitleBar`. |
| Launch links on macOS: first `UrlScheme.url()` can be `null` | **Unaffected**: no `UrlScheme` usage. |
| `Menu` takes typed letters while a field outside is being edited; text selection stays on outside press | **Unaffected**: only the tray menu (`nsh/desktop` `Tray`), no desktop menu bar or selectable text relied on the old clearing behavior. |
| Rust exhaustive matches on `Prop`, `MountItem`, `Command`, `DataTableEvent`, `ScreenAnimation`; `ViewGeometry::side`; `font_feature_settings` | **Unaffected**: zero usages in `src/`, `components/`, or `App.tsx`; the Rust crate builds cleanly. |
| `nsh-extra` / `nsh-icon` no longer built into macOS hosts | **Unaffected**: not dependencies. |
| Packaged apps ignore `NSH_APP_DIR`; GPU device closes after idle; helper-program signing | **Unaffected**: no `NSH_APP_DIR` use, no `GpuView`, no `assets` helper programs. |
| NSH crates require exact matching versions | **Applied**: `nsh-core`, `nsh-base`, `nsh-macros` all resolved to `0.11.1` together. |
| `0.11.1` fix/performance release, no API changes | **Verified**: `nsh check`, `nsh test`, and `nsh package --target linux` all succeed with zero source changes. |

## 5. Deferred `0.11` capabilities

The following `0.11` capabilities are worth evaluating in future work and are
catalogued here without opening speculative tracking issues:

1. **`FileDialog` (`nsh/desktop`)** replacing the custom `rfd` dialogs in
   `src/platform.rs` (open files, folder pick, save path), with a note that
   `saveFile` restricts writes to the chosen path unless
   `capabilities.fs.write` is declared.
2. **`ShortcutInput` (`nsh/base`)**: a native shortcut recorder for key-binding
   settings, if the shortcut editor grows beyond the current fixed keymap.
3. **`MediaSession`**: system media controls, not currently needed by a vault
   client.
4. **`nsh vendor` / `--offline` and `nsh update-manifest` patches**: offline
   reproducible builds and delta updates for the release pipeline; the app
   still updates through GitHub Releases and the package manager.
5. **`nsh test --changed` and structured/JSON test failures**: could speed up
   local test runs and CI reporting.
6. **Gradient text (`backgroundClip: "text"`), polygon `clipPath`,
   `fontVariationSettings`**: purely visual capabilities for future theme work.

## 6. Deliberately not adopted

- **Built-in NSH updater (`promptForUpdate` / delta downloads)**: unchanged from
  `nsh_0_8_1_migration_spec.md` §6 (`src/diagnostics.rs` checks GitHub releases
  directly and Arch/AUR users update through the package manager).
- **`nsh package --format deb|rpm`**: unchanged from
  `nsh_0_10_1_migration_spec.md` §6; Linux Release Bundles still ship the
  external Bundled Daemon (`omawarden`) plus Polkit policy and install scriptlet
  outside NSH's built-in packager.
- **`nsh-extra`, `nsh-oauth2`, `nsh-system-controls`, `DataTable`,
  `RichEditor`, `GpuView`**: not needed by this desktop app.
- **`homeDir`, `statusBar`, `window.minSize`**: unchanged from
  `nsh_0_6_1_migration_spec.md` §5 and ADR 0002.

## 7. Validation

Run from the repository root with `nsh` `0.11.1` on `PATH`:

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

- `nsh check`: 0 errors, 0 warnings.
- `nsh test`: **552 tests passed, 0 failed**.
- `nsh package --target linux --out .nsh/out`: succeeded; `readelf -d` lists
  GTK 4 / Pango / Cairo / HarfBuzz / Wayland only, with no WebKitGTK or
  GStreamer linkage.
- `cargo fmt --all --check`, `scripts/check_privacy.py`,
  `scripts/check_aur_pkgbuild.sh`, `scripts/check_engine_pin.sh`: all pass.
