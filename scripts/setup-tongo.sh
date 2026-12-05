#!/usr/bin/env bash
# Fetches and builds the Tongo contracts for local development.
#
# Tongo (https://github.com/fatlabsxyz/tongo) is a confidential ERC-20 wrapper. We do not
# vendor its source; this script clones a pinned commit into .vendor/tongo (git-ignored) and
# compiles it, so the end-to-end tests can deploy a Tongo ledger on a local devnet.
#
# The commit must stay compatible with the @fatsolutions/tongo-sdk version pinned in
# client/package.json. Change both together.
set -euo pipefail

TONGO_REPO="https://github.com/fatlabsxyz/tongo.git"
TONGO_COMMIT="7dac05e823f83620fe231605ba81642a178657ad"
TONGO_SCARB_VERSION="2.12.2"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="$ROOT/.vendor/tongo"

if [ ! -d "$DEST/.git" ]; then
  mkdir -p "$DEST"
  git -C "$DEST" init -q
  git -C "$DEST" remote add origin "$TONGO_REPO"
fi

if [ "$(git -C "$DEST" rev-parse HEAD 2>/dev/null || true)" != "$TONGO_COMMIT" ]; then
  git -C "$DEST" fetch -q --depth 1 origin "$TONGO_COMMIT"
  git -C "$DEST" checkout -q --detach FETCH_HEAD
fi

# Build with the Scarb version Tongo targets, not this project's. Built with Scarb 2.21,
# the Tongo class makes starknet-devnet 0.9.0 crash on declare (its built-in Sierra compiler
# cannot read it). The pin applies to the vendored folder only.
asdf install scarb "$TONGO_SCARB_VERSION"
printf 'scarb %s\n' "$TONGO_SCARB_VERSION" > "$DEST/packages/contracts/.tool-versions"

(cd "$DEST/packages/contracts" && scarb build)

echo "Tongo contracts built in $DEST/packages/contracts/target/dev"
