#!/usr/bin/env bash
# Bump Omawarden App's version in both Cargo.toml and nsh.json, refresh
# Cargo.lock, and create a `bump:` or `bump(dev):` commit.
#
# Usage:
#   bash scripts/bump_version.sh <version>          # formal release (e.g. 0.7.0)
#   bash scripts/bump_version.sh --dev <version>    # dev cycle (e.g. 0.7.1-dev)
#   bash scripts/bump_version.sh --no-commit ...    # update files only (for tests)
set -euo pipefail

DEV_MODE=false
NO_COMMIT=false
VERSION=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dev)
      DEV_MODE=true
      shift
      ;;
    --no-commit)
      NO_COMMIT=true
      shift
      ;;
    -*)
      echo "Unknown flag: $1" >&2
      exit 1
      ;;
    *)
      if [ -n "$VERSION" ]; then
        echo "Unexpected extra argument: $1" >&2
        exit 1
      fi
      VERSION="$1"
      shift
      ;;
  esac
done

if [ -z "$VERSION" ]; then
  echo "Usage: bash scripts/bump_version.sh [--dev] [--no-commit] <version>" >&2
  exit 1
fi

if [ "$DEV_MODE" = true ]; then
  if [[ "$VERSION" != *"-dev"* && "$VERSION" != *".dev"* ]]; then
    VERSION="${VERSION}-dev"
  fi
  if ! printf '%s\n' "$VERSION" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+[-.]dev([0-9.]*)?$'; then
    echo "Invalid dev version '$VERSION' (expected e.g. 0.7.1-dev)" >&2
    exit 1
  fi
else
  if [[ "$VERSION" == *"-dev"* || "$VERSION" == *".dev"* ]]; then
    echo "Error: formal bump rejects dev suffix '$VERSION'. Use --dev / mise run bump-dev." >&2
    exit 1
  fi
  if ! printf '%s\n' "$VERSION" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+$'; then
    echo "Invalid semantic version '$VERSION' (expected MAJOR.MINOR.PATCH, e.g. 0.7.0)" >&2
    exit 1
  fi
fi

ROOT="${BUMP_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"

python3 - "$ROOT/Cargo.toml" "$ROOT/nsh.json" "$VERSION" <<'PY'
import json
import re
import sys
from pathlib import Path

cargo_path = Path(sys.argv[1])
nsh_path = Path(sys.argv[2])
version = sys.argv[3]

cargo_text = cargo_path.read_text(encoding="utf-8")
updated_cargo, count = re.subn(
    r'(?m)^version = "[^"]+"$',
    f'version = "{version}"',
    cargo_text,
    count=1,
)
if count != 1:
    raise SystemExit("Failed to locate package version in Cargo.toml")
cargo_path.write_text(updated_cargo, encoding="utf-8")

nsh_text = nsh_path.read_text(encoding="utf-8")
updated_nsh, nsh_count = re.subn(
    r'("version"\s*:\s*")[^"]+(")',
    rf'\g<1>{version}\g<2>',
    nsh_text,
    count=1,
)
if nsh_count != 1:
    raise SystemExit("Failed to locate version field in nsh.json")
# Verify JSON remains valid after update
parsed = json.loads(updated_nsh)
if parsed.get("version") != version:
    raise SystemExit(f"nsh.json version mismatch after update: {parsed.get('version')}")
nsh_path.write_text(updated_nsh, encoding="utf-8")
PY

if [ "$NO_COMMIT" = true ]; then
  echo "Updated Cargo.toml and nsh.json to $VERSION (skipped cargo check and git commit)."
  exit 0
fi

(cd "$ROOT" && cargo check --quiet)

CARGO_VER=$(grep '^version = ' "$ROOT/Cargo.toml" | head -1 | cut -d'"' -f2)
NSH_VER=$(grep '"version":' "$ROOT/nsh.json" | head -1 | cut -d'"' -f4)
if [ "$CARGO_VER" != "$VERSION" ] || [ "$NSH_VER" != "$VERSION" ]; then
  echo "Version verification failed: Cargo.toml=$CARGO_VER, nsh.json=$NSH_VER, expected=$VERSION" >&2
  exit 1
fi

COMMIT_MSG="bump: omawarden-app $VERSION"
if [ "$DEV_MODE" = true ]; then
  COMMIT_MSG="bump(dev): omawarden-app $VERSION"
fi

git -C "$ROOT" add Cargo.toml Cargo.lock nsh.json
git -C "$ROOT" commit -m "$COMMIT_MSG"
echo "Successfully created commit: $COMMIT_MSG"
