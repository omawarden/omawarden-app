#!/usr/bin/env bash
# Guard the engine pin.
#
# The app links the engine crate and, at release time, builds the bundled
# daemon from the same commit. A branch or tag pin would let the two drift
# apart silently, and the tag is not even available for the current
# development line. So the dependency must name a 40-character revision.
#
# The pin is also a contract between two toolchains, and nothing in Cargo ties
# them together:
#
#   * locally, `.cargo/config.toml` patches the dependency to a sibling
#     checkout, so the revision in Cargo.toml is only a note;
#   * in CI, that patch is removed and Cargo fetches the revision.
#
# This compares the facts and fails on disagreement, so a developer cannot
# build against an engine the release will never ship. `--locked` is
# deliberately not used: under the patch Cargo records no `source` for the
# engine, while CI's resolution needs a git source line, and one lock entry
# cannot hold both shapes. The immutable revision is what makes the build
# reproducible, so that is what is compared.
#
# What "agrees" means depends on who is asking (ADR 0007, "the pin is a floor
# locally"). A push or CI builds exactly the pin, so the sibling must *be* it.
# A local build only has to be descended from it: working on a branch ahead of
# the pin is the normal way to develop against an unreleased engine, and the
# release still ships the pin, so every symbol under test exists there too.
# Callers that must be exact export ENGINE_PIN_STRICT=1; CI implies it.
set -euo pipefail

STRICT=${ENGINE_PIN_STRICT:-}
if [ -n "${CI:-}" ]; then
  STRICT=1
fi

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
LINE=$(grep -E '^omawarden[[:space:]]*=[[:space:]]*\{.*git[[:space:]]*=' "$ROOT/Cargo.toml" || true)

if [ -z "$LINE" ]; then
  echo "::error::Cargo.toml has no omawarden git dependency to pin" >&2
  exit 1
fi

if printf '%s\n' "$LINE" | grep -qE '(branch|tag)[[:space:]]*='; then
  echo "::error::pin the engine by rev, not branch or tag: $LINE" >&2
  exit 1
fi

REV=$(printf '%s\n' "$LINE" | sed -n 's/.*rev[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p')

if ! printf '%s\n' "$REV" | grep -qE '^[0-9a-f]{40}$'; then
  echo "::error::the engine pin is not a 40-character commit revision: '${REV:-<missing>}'" >&2
  exit 1
fi

# The sibling checkout the local patch points at, when there is one. CI has
# none: it removes the patch and lets Cargo fetch the pin, which is accepted
# as-is below.
CHECKOUT=""
PATCH_PATH=$(sed -n 's/^omawarden[-a-z]*[[:space:]]*=[[:space:]]*{[[:space:]]*path[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/.cargo/config.toml" 2>/dev/null | head -1)
if [ -z "$PATCH_PATH" ]; then
  PATCH_PATH="../omawarden/omawarden-engine"
fi
case "$PATCH_PATH" in
  /*) CANDIDATE=$PATCH_PATH ;;
  *) CANDIDATE=$ROOT/$PATCH_PATH ;;
esac
if [ -d "$CANDIDATE" ]; then
  CHECKOUT=$(cd "$CANDIDATE" && pwd)
fi

# The patch must name the engine *package*, not the workspace root above it.
# Since #467 the crate lives under `omawarden/omawarden-engine`; a path one
# level up is a virtual manifest, and Cargo refuses to load the dependency with
# "found a virtual manifest … instead of a package manifest" — a message that
# says nothing about the pin. Say it here instead, where the fix is obvious.
if [ -n "$CHECKOUT" ] && [ -f "$CHECKOUT/Cargo.toml" ] && ! grep -q '^\[package\]' "$CHECKOUT/Cargo.toml"; then
  echo "::error::the engine patch points at a workspace, not the engine package" >&2
  echo "  patch path: $CHECKOUT" >&2
  echo "  Since #467 the crate is the omawarden-engine member, so .cargo/config.toml must point at" >&2
  echo "  ../omawarden/omawarden-engine. Cargo cannot load a virtual manifest as a dependency." >&2
  exit 1
fi

if [ -z "$CHECKOUT" ]; then
  # CI has no sibling checkout, but Cargo still fetches the pinned revision into
  # its own checkout directory. Look there before giving up: the macOS Keychain
  # check below is the whole point of this script for a macOS build, and the
  # "no sibling" path used to return success without ever running it — a green
  # tick over a check that never happened.
  for candidate in "${CARGO_HOME:-$HOME/.cargo}"/git/checkouts/omawarden-*/"$(printf '%s' "$REV" | cut -c1-7)"; do
    # `CHECKOUT` means the crate directory, as it does for the sibling branch
    # below, and the checkout is the repository root. The engine workspace is
    # the root since the move to `omawarden/omawarden`; the older nested
    # layouts are still recognised so an older pin remains inspectable.
    if [ -d "$candidate/omawarden-engine/src" ]; then
      CHECKOUT=$candidate/omawarden-engine
      FROM_CARGO_CHECKOUT=1
      break
    fi
    if [ -d "$candidate/omawarden/omawarden-engine/src" ]; then
      CHECKOUT=$candidate/omawarden/omawarden-engine
      FROM_CARGO_CHECKOUT=1
      break
    fi
    if [ -d "$candidate/omawarden/src" ]; then
      CHECKOUT=$candidate/omawarden
      FROM_CARGO_CHECKOUT=1
      break
    fi
  done
fi

if [ -z "$CHECKOUT" ]; then
  echo "Engine pin: $REV (no checkout available; Cargo fetches the pin)"
  # Locally this is a missing convenience: run `cargo fetch` if you want the
  # provider check. In CI it is a hole in the job, because the step exists to
  # run that check and a warning lets the build pass without it — the exact
  # shape of failure this script was supposed to stop printing green ticks over.
  if [ -n "${CI:-}" ]; then
    echo "::error::could not inspect the pinned engine, so the macOS Keychain provider check did not run. Run \`cargo fetch\` before this script." >&2
    exit 1
  fi
  echo "::warning::could not inspect the pinned engine, so the macOS Keychain provider check did not run"
  exit 0
fi

# The sibling branch compares against the working tree; a Cargo checkout is
# named after the revision it holds, so there is nothing to compare there.
if [ "${FROM_CARGO_CHECKOUT:-0}" != "1" ]; then
  REPO=$(cd "$CHECKOUT" && git rev-parse --show-toplevel 2>/dev/null || true)
  if [ -z "$REPO" ]; then
    echo "Engine pin: $REV (sibling checkout is not a git work tree; nothing to compare)"
    exit 0
  fi

  HEAD_REV=$(git -C "$REPO" rev-parse HEAD)

  if [ "$HEAD_REV" = "$REV" ]; then
    : # exactly the pin
  elif [ -n "$STRICT" ]; then
    echo "::error::the engine pin has drifted from the sibling checkout" >&2
    echo "  pinned in Cargo.toml: $REV" >&2
    echo "  sibling HEAD:         $HEAD_REV  ($REPO)" >&2
    echo "  This check is strict: a push and CI build exactly the pin, so the sibling must be checked out at it. Move the pin, or check the sibling out at it, before relying on either build." >&2
    exit 1
  elif ! git -C "$REPO" merge-base --is-ancestor "$REV" "$HEAD_REV" 2>/dev/null; then
    echo "::error::the sibling checkout does not contain the engine pin" >&2
    echo "  pinned in Cargo.toml: $REV" >&2
    echo "  sibling HEAD:         $HEAD_REV  ($REPO)" >&2
    echo "  A local build may run ahead of the pin, but the pin must still be an ancestor: an engine on another line of history can carry symbols the release will never ship, and the build would pass locally and fail in CI. Move the pin, or check the sibling out from a revision that includes it." >&2
    exit 1
  fi
fi

# A Linux-only engine builds fine, stores nothing on macOS, and falls back to
# the Secret Service provider, so it must not pass as a cross-platform one.
if ! grep -rqs 'MacOsKeychainProvider' "$CHECKOUT/src/keyring.rs" "$CHECKOUT/src/keyring"; then
  echo "::error::the pinned engine has no macOS Keychain provider" >&2
  echo "  checkout: $CHECKOUT" >&2
  echo "  Expected MacOsKeychainProvider (the pluggable Keyring Provider architecture). Without it, a macOS build compiles, silently stores no credentials, and falls back to the Secret Service provider, which macOS does not have: signing in appears to work and nothing survives the process. Move the pin to a revision that has it." >&2
  exit 1
fi

if [ "${FROM_CARGO_CHECKOUT:-0}" = "1" ]; then
  echo "Engine pin: $REV (macOS Keychain provider present, inspected in Cargo's checkout)"
elif [ "$HEAD_REV" = "$REV" ]; then
  echo "Engine pin: $REV (sibling HEAD matches; macOS Keychain provider present)"
else
  echo "Engine pin: $REV (sibling HEAD $HEAD_REV is ahead of the pin; macOS Keychain provider present)"
fi
