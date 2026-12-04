#!/usr/bin/env bash
# Guard the generated AUR PKGBUILD against the mistakes that are cheap to make
# here and expensive to discover at install time:
#
# 1. Installing the polkit action. It belongs to the daemon, which is its
#    subject, and omawarden-bin already installs it; shipping it in the app
#    package makes pacman abort with "conflicting files".
# 2. Pointing the source URLs at a filename the release does not publish. The
#    dev channel uses one stable name per target, with no commit SHA.
# 3. Installing the daemon from the shared tarball, or forgetting to depend on
#    the package that owns it.
# 4. Listing polkit as a hard dependency instead of an optional dependency for
#    Quick Unlock.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
VERSION=$(grep '^version = ' "$ROOT/Cargo.toml" | head -1 | cut -d'"' -f2)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/omawarden-aur-check.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/dist"
for arch in x86_64 aarch64; do
  printf 'placeholder\n' \
    > "$WORK/dist/omawarden-app-${VERSION}-dev-${arch}-unknown-linux-gnu.tar.gz"
done

DIST_DIR="$WORK/dist" OUT_DIR="$WORK/out" \
  bash "$ROOT/packaging/generate-aur-pkgbuild.sh" >/dev/null

status=0
if grep -q 'polkit-1/actions' "$WORK/out/PKGBUILD"; then
  echo "::error::the app package installs the polkit action, which omawarden-bin owns"
  status=1
fi
for arch in x86_64 aarch64; do
  if ! grep -q "omawarden-app-${VERSION}-dev-${arch}-unknown-linux-gnu.tar.gz" \
    "$WORK/out/PKGBUILD"; then
    echo "::error::the $arch source URL is not the stable dev asset name"
    status=1
  fi
done

if ! grep -q "'omawarden-bin'" "$WORK/out/PKGBUILD"; then
  echo "::error::the app package must depend on omawarden-bin"
  status=1
fi

if grep -q '/usr/lib/omawarden-app/omawarden"' "$WORK/out/PKGBUILD"; then
  echo "::error::the app package installs a daemon; omawarden-bin owns that path"
  status=1
fi

if ! (
  # shellcheck disable=SC1090,SC1091
  source "$WORK/out/PKGBUILD"
  for dep in "${depends[@]:-}"; do
    if [ "$dep" = "polkit" ]; then
      echo "::error::polkit must not be in depends; list it under optdepends for Quick Unlock"
      exit 1
    fi
  done
  found_opt=0
  for dep in "${optdepends[@]:-}"; do
    case "$dep" in
      polkit|polkit:*) found_opt=1 ;;
    esac
  done
  if [ "$found_opt" -ne 1 ]; then
    echo "::error::polkit must be listed in optdepends for Quick Unlock"
    exit 1
  fi
); then
  status=1
fi

if [ "$status" -eq 0 ]; then
  echo "AUR PKGBUILD is clean."
fi
exit "$status"
