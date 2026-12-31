#!/usr/bin/env bash
# Generate a PKGBUILD for Omawarden App AUR binary packages:
#   - CHANNEL=dev    (default): rolling `omawarden-app-git-bin`
#   - CHANNEL=stable          : formal  `omawarden-app-bin`
#
# Inputs (environment):
#   CHANNEL              `dev` (default) or `stable`
#   DIST_DIR             artifact directory (default: <repo>/dist)
#   OUT_DIR              where the PKGBUILD goes (default: <DIST_DIR>/aur)
#   VERSION              app version (default: Cargo.toml)
#   DEV_TIMESTAMP        UTC timestamp suffix for dev channel (default: YYYYMMDD.HHMM)
#   PKGVER               full pacman version (default: <VERSION>.dev.<DEV_TIMESTAMP> or <VERSION>)
#   GITHUB_REPOSITORY    owner/repo (default: omawarden/omawarden-app)
#   RELEASE_TAG          release tag (default: `dev` or `v<VERSION>`)
set -euo pipefail

ROOT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
CHANNEL=${CHANNEL:-dev}
DIST_DIR=${DIST_DIR:-"$ROOT_DIR/dist"}
OUT_DIR=${OUT_DIR:-"$DIST_DIR/aur"}
VERSION=${VERSION:-$(grep '^version = ' "$ROOT_DIR/Cargo.toml" | head -n 1 | cut -d'"' -f2)}
# Normalize any `-dev` / `.dev` suffix from bump-dev cycles so pacman pkgver
# stays hyphen-free and dev asset filenames never double-suffix `-dev-dev`.
VERSION="${VERSION%%-dev*}"
VERSION="${VERSION%%.dev*}"
GITHUB_REPOSITORY=${GITHUB_REPOSITORY:-omawarden/omawarden-app}

case "$CHANNEL" in
  dev)
    PKGNAME="omawarden-app-git-bin"
    PKGDESC="Omawarden desktop app for Bitwarden/Vaultwarden (prebuilt development build)"
    DEV_TIMESTAMP=${DEV_TIMESTAMP:-$(date -u +%Y%m%d.%H%M)}
    # Pacman versions cannot contain hyphens, so the dev suffix uses dots.
    PKGVER=${PKGVER:-"${VERSION}.dev.${DEV_TIMESTAMP}"}
    RELEASE_TAG=${RELEASE_TAG:-dev}
    ASSET_SUFFIX="${VERSION}-dev"
    SOURCE_PREFIX="omawarden-app"
    PROVIDES_LINE="provides=('omawarden-app' 'omawarden-app-dev-bin')"
    CONFLICTS_LINE="conflicts=('omawarden-app' 'omawarden-app-dev-bin')"
    ;;
  stable)
    PKGNAME="omawarden-app-bin"
    PKGDESC="Omawarden desktop app for Bitwarden/Vaultwarden (prebuilt binary)"
    PKGVER=${PKGVER:-"$VERSION"}
    RELEASE_TAG=${RELEASE_TAG:-"v${VERSION}"}
    ASSET_SUFFIX="${VERSION}"
    SOURCE_PREFIX="omawarden-app-${VERSION}"
    PROVIDES_LINE="provides=('omawarden-app')"
    CONFLICTS_LINE="conflicts=('omawarden-app' 'omawarden-app-git-bin' 'omawarden-app-dev-bin')"
    ;;
  *)
    echo "Unsupported CHANNEL='$CHANNEL' (expected 'dev' or 'stable')" >&2
    exit 1
    ;;
esac

find_tarball() {
  local arch=$1
  local candidate
  for candidate in \
    "$DIST_DIR/omawarden-app-${ASSET_SUFFIX}-${arch}-unknown-linux-gnu.tar.gz" \
    "$DIST_DIR/omawarden-app-${arch}-unknown-linux-gnu.tar.gz" \
    "$DIST_DIR/omawarden-app-${arch}.tar.gz"; do
    if [ -f "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  candidate=$(find "$DIST_DIR" -maxdepth 1 -type f -name "omawarden-app-*-$arch*.tar.gz" | head -n 1)
  if [ -n "$candidate" ]; then
    printf '%s\n' "$candidate"
    return 0
  fi
  echo "missing tar.gz for $arch in $DIST_DIR" >&2
  return 1
}

X86_TAR=$(find_tarball x86_64)
AARCH64_TAR=$(find_tarball aarch64)
SHA_X86=$(sha256sum "$X86_TAR" | awk '{print $1}')
SHA_AARCH64=$(sha256sum "$AARCH64_TAR" | awk '{print $1}')

mkdir -p "$OUT_DIR"
cp "$ROOT_DIR/packaging/omawarden-policy.install" "$OUT_DIR/"

cat > "$OUT_DIR/PKGBUILD" <<EOF
# Maintainer: icyleaf <icyleaf.cn at gmail dot com>

pkgname=$PKGNAME
pkgver=$PKGVER
pkgrel=1
pkgdesc="$PKGDESC"
arch=('x86_64' 'aarch64')
url="https://github.com/$GITHUB_REPOSITORY"
license=('MIT')
depends=('gtk4' 'libsecret' 'wl-clipboard' 'omawarden-bin')
optdepends=(
  'libfido2: WebAuthn / Passkey / FIDO2 security key support'
  'polkit: Quick Unlock with system authentication'
)
# Naming sibling packages in conflicts lets pacman replace them cleanly on
# channel switches instead of failing with "exists in filesystem".
$PROVIDES_LINE
$CONFLICTS_LINE
install='omawarden-policy.install'
source_x86_64=("${SOURCE_PREFIX}-x86_64.tar.gz::https://github.com/$GITHUB_REPOSITORY/releases/download/$RELEASE_TAG/omawarden-app-${ASSET_SUFFIX}-x86_64-unknown-linux-gnu.tar.gz")
sha256sums_x86_64=('$SHA_X86')
source_aarch64=("${SOURCE_PREFIX}-aarch64.tar.gz::https://github.com/$GITHUB_REPOSITORY/releases/download/$RELEASE_TAG/omawarden-app-${ASSET_SUFFIX}-aarch64-unknown-linux-gnu.tar.gz")
sha256sums_aarch64=('$SHA_AARCH64')

package() {
  local appdir
  appdir=\$(find "\${srcdir}" -maxdepth 1 -type d -name 'omawarden-app-*' | head -n 1)
  if [[ -z "\${appdir}" ]]; then
    error "omawarden-app package directory not found"
  fi

  install -Dm755 "\${appdir}/Omawarden" "\${pkgdir}/usr/lib/omawarden-app/Omawarden"
  cp -a "\${appdir}/nsh" "\${pkgdir}/usr/lib/omawarden-app/nsh"
  # The shared tarball also carries the bundled daemon, but this package does
  # not install it. omawarden-bin owns /usr/bin/omawarden and the polkit
  # action, and one daemon version per machine is the point of the dependency.
  install -d "\${pkgdir}/usr/bin"
  ln -s /usr/lib/omawarden-app/Omawarden "\${pkgdir}/usr/bin/Omawarden"

  install -Dm644 "\${appdir}/com.icyleaf.omawarden.desktop" \
    "\${pkgdir}/usr/share/applications/com.icyleaf.omawarden.desktop"
  if [ -f "\${appdir}/com.icyleaf.omawarden.svg" ]; then
    install -Dm644 "\${appdir}/com.icyleaf.omawarden.svg" \
      "\${pkgdir}/usr/share/icons/hicolor/scalable/apps/com.icyleaf.omawarden.svg"
  fi
  if [ -f "\${appdir}/com.icyleaf.omawarden.png" ]; then
    install -Dm644 "\${appdir}/com.icyleaf.omawarden.png" \
      "\${pkgdir}/usr/share/icons/hicolor/1024x1024/apps/com.icyleaf.omawarden.png"
  fi
  # The polkit action belongs to the daemon, which is its subject, and
  # omawarden-bin already installs it. Installing it here too makes pacman
  # abort with a conflicting-files error.
  install -Dm644 "\${appdir}/README.md" "\${pkgdir}/usr/share/doc/\${pkgname}/README.md"
}
EOF

printf '%s\n' "$PKGVER" > "$OUT_DIR/pkgver"
echo "generated $OUT_DIR/PKGBUILD (pkgname=$PKGNAME pkgver=$PKGVER)"
echo "  x86_64  sha256 $SHA_X86"
echo "  aarch64 sha256 $SHA_AARCH64"
