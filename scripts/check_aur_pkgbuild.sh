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
RAW_VERSION=${VERSION:-$(grep '^version = ' "$ROOT/Cargo.toml" | head -1 | cut -d'"' -f2)}
BASE_VERSION="${RAW_VERSION%%-dev*}"
BASE_VERSION="${BASE_VERSION%%.dev*}"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/omawarden-aur-check.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

check_channel() {
  local channel=$1
  local expected_pkgname=$2
  local expected_asset_suffix=$3
  local expected_tag=$4
  local dist_dir="$WORK/dist-$channel"
  local out_dir="$WORK/out-$channel"

  mkdir -p "$dist_dir"
  for arch in x86_64 aarch64; do
    printf 'placeholder\n' \
      > "$dist_dir/omawarden-app-${expected_asset_suffix}-${arch}-unknown-linux-gnu.tar.gz"
  done

  CHANNEL="$channel" VERSION="$RAW_VERSION" DIST_DIR="$dist_dir" OUT_DIR="$out_dir" \
    bash "$ROOT/packaging/generate-aur-pkgbuild.sh" >/dev/null

  local pkgbuild="$out_dir/PKGBUILD"
  local status=0

  if grep -q 'polkit-1/actions' "$pkgbuild"; then
    echo "::error::[$channel] the app package installs the polkit action, which omawarden-bin owns"
    status=1
  fi
  for arch in x86_64 aarch64; do
    if ! grep -q "releases/download/${expected_tag}/omawarden-app-${expected_asset_suffix}-${arch}-unknown-linux-gnu.tar.gz" \
      "$pkgbuild"; then
      echo "::error::[$channel] the $arch source URL does not match ${expected_tag}/omawarden-app-${expected_asset_suffix}-${arch}-unknown-linux-gnu.tar.gz"
      status=1
    fi
  done

  if ! grep -q "'omawarden-bin'" "$pkgbuild"; then
    echo "::error::[$channel] the app package must depend on omawarden-bin"
    status=1
  fi

  if grep -q '/usr/lib/omawarden-app/omawarden"' "$pkgbuild"; then
    echo "::error::[$channel] the app package installs a daemon; omawarden-bin owns that path"
    status=1
  fi

  if ! (
    # shellcheck disable=SC1090,SC1091
    source "$pkgbuild"
    if [ "$pkgname" != "$expected_pkgname" ]; then
      echo "::error::[$channel] expected pkgname=$expected_pkgname, got $pkgname"
      exit 1
    fi
    if [[ "$pkgver" == *-* ]]; then
      echo "::error::[$channel] pkgver must not contain hyphens: $pkgver"
      exit 1
    fi
    if [ "$channel" = "dev" ] && ! [[ "$pkgver" =~ ^${BASE_VERSION//./\\.}\.dev\.[0-9]{8}\.[0-9]{4}$ ]]; then
      echo "::error::[$channel] expected dev pkgver ${BASE_VERSION}.dev.YYYYMMDD.HHMM, got $pkgver"
      exit 1
    fi
    for dep in "${depends[@]:-}"; do
      if [ "$dep" = "polkit" ]; then
        echo "::error::[$channel] polkit must not be in depends; list it under optdepends for Quick Unlock"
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
      echo "::error::[$channel] polkit must be listed in optdepends for Quick Unlock"
      exit 1
    fi
  ); then
    status=1
  fi

  return "$status"
}

overall=0
check_channel dev "omawarden-app-git-bin" "${BASE_VERSION}-dev" "dev" || overall=1
check_channel stable "omawarden-app-bin" "${BASE_VERSION}" "v${BASE_VERSION}" || overall=1

if [ "$overall" -eq 0 ]; then
  echo "AUR PKGBUILD is clean."
fi
exit "$overall"
