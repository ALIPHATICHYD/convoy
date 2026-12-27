#!/usr/bin/env bash
# Builds Convoy and the three demo releases of Fleet Pool into ./artifacts.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=artifacts
mkdir -p "$OUT"
WASM=target/wasm32v1-none/release

stellar contract build --package convoy
cp "$WASM/convoy.wasm" "$OUT/convoy.wasm"

stellar contract build --package fleet-pool
cp "$WASM/fleet_pool.wasm" "$OUT/fleet_pool_v1.wasm"

stellar contract build --package fleet-pool --features v2
cp "$WASM/fleet_pool.wasm" "$OUT/fleet_pool_v2.wasm"

stellar contract build --package fleet-pool --features broken
cp "$WASM/fleet_pool.wasm" "$OUT/fleet_pool_v2_broken.wasm"

ls -l "$OUT"/*.wasm
