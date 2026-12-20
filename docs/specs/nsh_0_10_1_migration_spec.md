# NSH 0.10.1 Migration Specification

This document specifies the migration of `omawarden-app` from Native Shell (NSH)
`0.8.1` to NSH `0.10.1`: the framework version, the unchanged app version and
engine pin, the local and CI toolchain, and the repository documentation. It
also records every `0.9.0`, `0.10.0`, and `0.10.1` breaking change verified
against the codebase, the `0.9` / `0.10` capabilities deferred to future work,
and the formal decision not to adopt `nsh package --format deb|rpm`.

---

## 1. Two versions, not one

| | Before | After | Where |
| --- | --- | --- | --- |
| **NSH Version** | `0.8.1` | **`0.10.1`** | `nsh` CLI pin, `nsh-core` / `nsh-base` |
| **App Version** | `0.6.0` | **`0.6.0`** | `Cargo.toml [package] version`, `nsh.json version` |
| **Omawarden Engine** | `ef4c9fd` | **`ef4c9fd`** | `Cargo.toml` git rev pin (untouched) |

As defined in `GLOSSARY.md`, `NSH Version` and `App Version` are independent.
This migration advances `NSH Version` alone and keeps `App Version` at `0.6.0`
and the `Omawarden Engine` pin unchanged.

### 1.1 Why 0.10.1 directly

Moving directly from `0.8.1` to `0.10.1` (skipping `0.9.0` and `0.10.0`) aligns
the repository with the current stable `nsh` CLI and brings two major releases
of desktop improvements in one clean step:

- **`0.10.1` stabilization over `0.10.0`**: pure fix and performance release
  with no public API changes over `0.10.0`, resolving a `0.10.0`
  development-host compilation issue (`TestStep::PressButton`).
- **macOS memory and power**: backgrounded windows reclaim image caches, and
  idle scrolling stops unnecessary display-link wakeups.
- **Linux desktop smoothness**: improved window startup, live resizing, and
  large vault list rendering performance and memory behavior.
- **Toolchain consistency**: removes version drift between contributors' local
  `0.10.1` `nsh` CLI and the repository's toolchain pin and CI workflows.

## 2. Objectives & Scope

1. **Framework**: `nsh-core` / `nsh-base` → `0.10.1`; the `nsh` CLI pinned in
   `mise.toml`, installed by `.github/workflows/ci.yml` and
   `.github/workflows/release-dev.yml`, and named by `scripts/check_ci.sh`
   → `0.10.1`; `Cargo.lock` re-resolved.
2. **App version & engine pin**: `App Version` unchanged at `0.6.0`;
   `omawarden` engine revision pin in `Cargo.toml` unchanged.
3. **Documentation & Glossary**: update `GLOSSARY.md` (`NSH Version` and
   `Release Bundle` explicit macOS `--sign -` signing), `README.md` (macOS
   signing notes and `0.10.1` references), `ARCHITECTURE.md`, and add this
   migration specification.
4. **Validation**: `nsh check`, `nsh test`, `nsh package --target linux --out .nsh/out`
   (verifying zero WebKitGTK/GStreamer linkage), `cargo fmt --all --check`,
   `python3 scripts/check_privacy.py`, `bash scripts/check_aur_pkgbuild.sh`,
   `bash scripts/check_engine_pin.sh`, and `./scripts/check_ci.sh`.

## 3. File-level changes

### 3.1 Rust and toolchain

- `Cargo.toml`: `nsh-core = "0.10.1"`, `nsh-base = "0.10.1"`. `version` remains
  `"0.6.0"` and `omawarden` rev pin remains `ef4c9fd`.
- `Cargo.lock`: re-resolved for `0.10.1`.
- `mise.toml`: `"github:longbridge/nsh" = "0.10.1"` and GPUI task comment updated
  to `0.10.1`.
- `rust-toolchain.toml`: unchanged (`1.99.1`).

### 3.2 CI and local verification

- `.github/workflows/ci.yml`: both Linux (`ubuntu-24.04`) and macOS
  (`macos-latest`) jobs install `nsh` `v0.10.1` via `native-shell/setup-nsh@v1`
  with `version: v0.10.1`.
- `.github/workflows/release-dev.yml`: installs `nsh` `v0.10.1` via
  `native-shell/setup-nsh@v1` with `version: v0.10.1`.
- `scripts/check_ci.sh`: missing-`nsh` message names `v0.10.1`.

### 3.3 Documentation and Glossary

- `GLOSSARY.md`: updated `NSH Version` (`0.10.1` still carries `0.6.0`) and
  `Release Bundle` (macOS `nsh package --target macos` requires explicit
  `--sign -` for ad-hoc signing or `--sign "<identity>"` in `0.10+`).
- `README.md`: updated `nsh` prerequisite, GPUI note, direct command examples,
  packaging output notes, and macOS code signing section to document explicit
  `--sign -` ad-hoc signing in `0.10+`.
- `ARCHITECTURE.md`: updated `nsh` version in §1 and toolchain paths to
  `0.10.1`.

## 4. Breaking-change verification (`0.9.0` / `0.10.0` / `0.10.1`)

Every breaking and behavioral change across `0.9.0`, `0.10.0`, and `0.10.1` was
checked against the codebase:

| `0.9.0` / `0.10.0` / `0.10.1` change | Verification result |
| --- | --- |
| `0.9.0` Rust API renames (`set_clipboard`, `VirtualList`, `Stack`/`Screen`/`Modal`, `window.defaultVisible`) | **Unaffected**: zero usages anywhere in `omawarden-app` (`src/`, `components/`, `App.tsx`, `nsh.json`). |
| `0.10.0` `Combobox` / `Slider` ref changes | **Unaffected**: no `Combobox` in the tree, and the only `Slider` (Settings › Appearance text size) is un-reffed. Verified via `nsh check` (zero diagnostics). |
| `0.10.0` macOS `nsh package --target macos` no longer ad-hoc signs by default | **Documented**: updated `GLOSSARY.md` (`Release Bundle`) and `README.md` to specify explicit `--sign -` for ad-hoc signing or `--sign "<identity>"` for a stable signing identity. |
| `0.10.0` stricter CSS/Tailwind validation | **Unaffected**: `nsh check` passes with zero diagnostics across all TSX components and theme modules. |
| `0.10.0` batched effect ordering and input-modality preservation in `app.type` / `app.clear` / `app.submit` | **Unaffected**: full headless `nsh test` suite (**488 tests: 488 passed, 0 failed**, 6m 50s), including Linux and macOS keymap tests and Inspector Form focus tests, passes with zero modifications. |
| `0.10.1` stabilization (`TestStep::PressButton` dev-host compilation fix, no API changes) | **Verified**: Rust crate builds cleanly and `nsh check` / `nsh test` / `nsh package --target linux` all succeed. |

### 4.1 Parallel headless test runner & suite split (`#142`, `#143`)

- **Process isolation (`#142`)**: verified that `nsh test --jobs` (`nsh-testing-0.10.1`) runs each concurrent test file in a separate OS runner process, isolating Rust process-wide `Engine Adapter` `Mock` statics across files with no cross-file state leakage.
- **Wall-clock measurements (16-core Linux)**:
  - Pre-split monolithic `App.test.tsx`: **488 tests** in **6m 50s**
  - Post-split domain-scoped suites (`#142`, warm parallel run): **488 tests** in **~37s**
  - After adding `#143` accessibility & layout smoke tests (`AccessibilityLayout.test.tsx`): **492 tests** total, all passing.

## 5. Deferred `0.9` / `0.10` capabilities

The following `0.9` and `0.10` capabilities are worth evaluating in future work
and are catalogued here without opening speculative tracking issues:

1. **Native desktop file dialogs (`nsh/desktop`: `pickSavePath`,
   `Picker.pickFolder()`, `openPath`, `revealPath`)**: potential replacement for
   the Rust `rfd` crate in `src/attachments.rs` / `src/settings.rs` once
   platform parity (Linux portal + macOS) is evaluated.
2. **Native SVG application icon support (`0.10+`)**: enables SVG app icons
   without rasterization workarounds; cross-referenced on
   `omawarden/omawarden-app#137` for theme-aware app icons.
3. **`Menu.setDockMenu`**: macOS Dock menu integration alongside the existing
   tray menu.
4. **`accentColor()`**: OS accent color integration for theme adaptation.
5. **`nsh test --coverage`**: test coverage reporting in CI.
6. **`app.clock.pause()`**: manual test clock control for time-sensitive tests
   (e.g., TOTP rollover and debounced UI preference writes).

## 6. Deliberately not adopted

- **`nsh package --format deb|rpm`** (resolving the packaging item of
  `omawarden/omawarden-app#123`): Linux Release Bundles must ship the external
  Bundled Daemon (`omawarden`) binary alongside the app executable plus the
  Polkit authorization policy (`.policy`) and install scriptlet. NSH's built-in
  `.deb` / `.rpm` packager does not natively inject those external artifacts;
  building a custom two-stage repackaging pipeline is out of scope while the
  existing `.tar.gz`, AppImage (`packaging/build-appimage.sh`), and AUR
  (`omawarden-app-git-bin`) channels already cover Linux distribution cleanly.
- **Built-in NSH updater (`promptForUpdate` / delta downloads)**: unchanged from
  `nsh_0_8_1_migration_spec.md` §6 (`src/diagnostics.rs` checks GitHub releases
  directly and Arch/AUR users update through the package manager).
- **`nsh-extra`, `nsh-oauth2`, `nsh-system-controls`, `DataTable`,
  `RichEditor`, `GpuView`**: not needed by this desktop app.
- **`homeDir`, `statusBar`, `window.minSize`**: unchanged from
  `nsh_0_6_1_migration_spec.md` §5 and ADR 0002.

## 7. Validation

Run from the repository root with `nsh` `0.10.1` on `PATH`:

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
