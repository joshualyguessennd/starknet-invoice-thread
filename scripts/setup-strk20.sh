#!/usr/bin/env bash
# Fetches and builds StarkWare's STRK20 privacy pool for local development.
#
# The pool (https://github.com/starkware-libs/starknet-privacy) is not vendored; this
# script clones a pinned commit into .vendor/starknet-privacy (git-ignored) and builds:
#   1. the pool contract, so the end-to-end tests and the demo can deploy it on devnet;
#   2. the parts of its TypeScript SDK the client uses, into client/.strk20-sdk
#      (git-ignored). The SDK is not on the public npm registry, and compiling only what
#      the local rail needs avoids installing its Oblivious HTTP dependencies.
#
# Run `pnpm install` in client/ first: the SDK is compiled with the client's TypeScript
# against the client's pinned starknet and zod.
#
# The pool needs starknet-devnet 0.10.1 or later, started with `--proof-mode none`.
set -euo pipefail

POOL_REPO="https://github.com/starkware-libs/starknet-privacy.git"
# Tag PRIVACY-0.14.4-RC.2.
POOL_COMMIT="f7fb72a9a7d0cb1a2ad447fec55c1207029ae093"
POOL_SCARB_VERSION="2.18.0"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="$ROOT/.vendor/starknet-privacy"

if [ ! -d "$DEST/.git" ]; then
  mkdir -p "$DEST"
  git -C "$DEST" init -q
  git -C "$DEST" remote add origin "$POOL_REPO"
fi

# Our change to the SDK: the invoke builder also gets the encrypted notes the transaction
# creates, so the anchor call can name the note that pays the invoice.
SDK_PATCH="$ROOT/client/strk20-sdk/enc-notes.patch"

if [ "$(git -C "$DEST" rev-parse HEAD 2>/dev/null || true)" != "$POOL_COMMIT" ]; then
  git -C "$DEST" apply -R "$SDK_PATCH" 2>/dev/null || true
  git -C "$DEST" fetch -q --depth 1 origin "$POOL_COMMIT"
  git -C "$DEST" checkout -q --detach FETCH_HEAD
fi

if ! git -C "$DEST" apply -R --check "$SDK_PATCH" 2>/dev/null; then
  git -C "$DEST" apply "$SDK_PATCH"
fi

# Build with the Scarb version the pool targets (its own .tool-versions selects it), and
# with a cache of its own: Scarb 2.18 cannot read the package cache written by 2.21.
asdf install scarb "$POOL_SCARB_VERSION"
(cd "$DEST" && SCARB_CACHE="$ROOT/.vendor/.scarb-cache-$POOL_SCARB_VERSION" scarb build -p privacy)

TSC="$ROOT/client/node_modules/typescript/bin/tsc"
if [ ! -f "$TSC" ]; then
  echo "client dependencies are missing; run \`pnpm install\` in client/ first" >&2
  exit 1
fi
rm -rf "$ROOT/client/.strk20-sdk"
node "$TSC" -p "$ROOT/client/strk20-sdk/tsconfig.json"

echo "Pool contract built in $DEST/target/dev"
echo "Pool SDK compiled into $ROOT/client/.strk20-sdk"
