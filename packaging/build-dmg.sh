#!/usr/bin/env bash
# Build a compressed macOS .dmg from an `nsh package --target macos` .app bundle
# and a pinned `omawarden` daemon binary.
#
# Usage: build-dmg.sh <app-bundle> <daemon-bin> <output-dir> <output-name>
#   <app-bundle>   e.g. dist-pkg/Omawarden.app
#   <daemon-bin>   e.g. engine/target/release/omawarden
#   <output-dir>   e.g. dist
#   <output-name>  e.g. omawarden-app-0.7.0-aarch64-apple-darwin.dmg
#
# Optional environment variables:
#   EXPECTED_ENGINE_REV    40-hex commit SHA; when set, `<daemon-bin> -V` must
#                          report its 7-char prefix before bundling.
#   MACOS_SIGN_IDENTITY    Code signing identity (defaults to `-` for ad-hoc).
#   DMG_VOLUME_NAME        Mounted DMG volume name (defaults to `Omawarden`).
#   NOTARY_KEYCHAIN_PROFILE  When set alongside a non-ad-hoc MACOS_SIGN_IDENTITY,
#                            submits the DMG to `xcrun notarytool` and staples it.
set -euo pipefail

if [ "$#" -ne 4 ]; then
  echo "usage: $0 <app-bundle> <daemon-bin> <output-dir> <output-name>" >&2
  exit 2
fi

if [ "$(uname -s)" != "Darwin" ]; then
  echo "build-dmg.sh must run on macOS (Darwin)" >&2
  exit 1
fi

APP_BUNDLE=$1
DAEMON_BIN=$2
OUT_DIR=$3
OUT_NAME=$4

if [ ! -d "$APP_BUNDLE" ]; then
  echo "app bundle not found: $APP_BUNDLE" >&2
  exit 1
fi
if [ ! -f "$APP_BUNDLE/Contents/Info.plist" ]; then
  echo "app bundle missing Contents/Info.plist: $APP_BUNDLE" >&2
  exit 1
fi
if [ ! -x "$DAEMON_BIN" ]; then
  echo "daemon binary is not executable: $DAEMON_BIN" >&2
  exit 1
fi

if [ -n "${EXPECTED_ENGINE_REV:-}" ]; then
  SHORT=${EXPECTED_ENGINE_REV:0:7}
  VERSION_LINE=$("$DAEMON_BIN" -V)
  if ! printf '%s\n' "$VERSION_LINE" | grep -q "$SHORT"; then
    echo "bundled daemon does not report $SHORT: $VERSION_LINE" >&2
    exit 1
  fi
  echo "bundled daemon: $VERSION_LINE"
fi

mkdir -p "$OUT_DIR"
OUT_DIR=$(cd "$OUT_DIR" && pwd)
OUT_PATH="$OUT_DIR/$OUT_NAME"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/omawarden-dmg.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

STAGE="$WORK/stage"
mkdir -p "$STAGE"

APP_NAME=$(basename "$APP_BUNDLE")
STAGED_APP="$STAGE/$APP_NAME"
ditto "$APP_BUNDLE" "$STAGED_APP"

mkdir -p "$STAGED_APP/Contents/Helpers"
install -m 755 "$DAEMON_BIN" "$STAGED_APP/Contents/Helpers/omawarden"

SIGN_IDENTITY=${MACOS_SIGN_IDENTITY:--}
if [ "$SIGN_IDENTITY" = "-" ]; then
  codesign --force --sign - "$STAGED_APP/Contents/Helpers/omawarden"
  codesign --force --deep --sign - "$STAGED_APP"
else
  codesign --force --options runtime --timestamp --sign "$SIGN_IDENTITY" \
    "$STAGED_APP/Contents/Helpers/omawarden"
  codesign --force --deep --options runtime --timestamp --sign "$SIGN_IDENTITY" \
    "$STAGED_APP"
fi

codesign --verify --deep --strict --verbose=2 "$STAGED_APP"

ln -s /Applications "$STAGE/Applications"

VOL_NAME=${DMG_VOLUME_NAME:-Omawarden}
rm -f "$OUT_PATH"
hdiutil create \
  -volname "$VOL_NAME" \
  -srcfolder "$STAGE" \
  -ov \
  -format UDZO \
  "$OUT_PATH"

if [ "$SIGN_IDENTITY" != "-" ] && [ -n "${NOTARY_KEYCHAIN_PROFILE:-}" ]; then
  xcrun notarytool submit "$OUT_PATH" \
    --keychain-profile "$NOTARY_KEYCHAIN_PROFILE" \
    --wait
  xcrun stapler staple "$OUT_PATH"
  xcrun stapler validate "$OUT_PATH"
fi

hdiutil verify "$OUT_PATH"
echo "built $OUT_PATH"
