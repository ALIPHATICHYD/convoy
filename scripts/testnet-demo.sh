#!/usr/bin/env bash
# Deploys Convoy and a three-contract fleet to Stellar testnet, then runs the
# full story on chain and records every contract id and transaction hash in
# deployments/testnet.json:
#
#   1. plan #1  v1 -> v2 for the whole fleet, canary first, then the rest
#   2. plan #2  a broken release: execution is refused in simulation because
#               one contract fails its health check, so nothing changes; the
#               council cancels it
#   3. plan #1  rolled back in one call: the fleet is on v1 again
#   4. plan #3  v2 again, without canary, the fleet ends on v2
#
# Needs: stellar CLI 23+, jq, network access to testnet RPC and Friendbot.
# NETWORK picks a stellar CLI network name (default: testnet). FRIENDBOT
# overrides the Friendbot URL.
# Timers on this demo Convoy are short (60 s delay, 30 s soak) so the whole
# run takes about five minutes.
set -euo pipefail
cd "$(dirname "$0")/.."

NET=${NETWORK:-testnet}
DELAY=${DELAY:-60}
SOAK=${SOAK:-30}
GRACE=${GRACE:-86400}
WINDOW=${WINDOW:-86400}
export STELLAR_NETWORK=$NET
LABEL=${LABEL:-testnet}
OUT=deployments/$LABEL.json
LOG=deployments/$LABEL.log
mkdir -p deployments
: > "$LOG"

say() { printf '\n\033[1m== %s\033[0m\n' "$*" | tee -a "$LOG"; }

# Run a stellar command, echo its result, remember its transaction hash in
# $TXFILE (a file, because callers often run this inside $(...)).
TXFILE=$(mktemp)
run() {
  local out
  out=$(stellar "$@" 2>&1) || { echo "$out" | tee -a "$LOG"; return 1; }
  echo "$out" >> "$LOG"
  echo "$out" | grep -oE 'tx/[0-9a-f]{64}' | tail -1 | cut -c4- > "$TXFILE" || true
  echo "$out" | grep -vE '^(ℹ️|🌎|✅|🔗|⚠️|Signing|Simulat|Submitt)' | tail -1 | tr -d '"'
}

TXS='[]'
record() { # step name; uses the hash of the last run
  local h; h=$(cat "$TXFILE")
  [ -n "$h" ] || { echo "!! no transaction hash for: $1" | tee -a "$LOG"; exit 1; }
  TXS=$(jq --arg n "$1" --arg h "$h" '. + [{step:$n, hash:$h}]' <<<"$TXS")
  echo "   tx $h  ($1)" | tee -a "$LOG"
  : > "$TXFILE"
}

say "Accounts"
FRIENDBOT=${FRIENDBOT:-https://friendbot.stellar.org}
for k in council-1 council-2 council-3; do
  stellar keys generate "convoy-$k" --overwrite >/dev/null 2>&1
  curl -fsS "$FRIENDBOT/?addr=$(stellar keys public-key "convoy-$k")" >/dev/null
done
C1=$(stellar keys public-key convoy-council-1)
C2=$(stellar keys public-key convoy-council-2)
C3=$(stellar keys public-key convoy-council-3)
echo "council: $C1 $C2 $C3" | tee -a "$LOG"

say "Build"
./scripts/build-wasm.sh >/dev/null

say "Upload code"
up() { stellar contract upload --wasm "$1" --source convoy-council-1 --network "$NET" 2>>"$LOG" | tail -1; }
H_CONVOY=$(up artifacts/convoy.wasm)
H_V1=$(up artifacts/fleet_pool_v1.wasm)
H_V2=$(up artifacts/fleet_pool_v2.wasm)
H_BAD=$(up artifacts/fleet_pool_v2_broken.wasm)
printf 'convoy %s\nv1 %s\nv2 %s\nbroken %s\n' "$H_CONVOY" "$H_V1" "$H_V2" "$H_BAD" | tee -a "$LOG"

say "Deploy Convoy (2 of 3 council, ${DELAY}s timelock, ${SOAK}s canary soak)"
CONVOY=$(stellar contract deploy --wasm-hash "$H_CONVOY" --source convoy-council-1 --network "$NET" --alias convoy 2>>"$LOG" -- \
  --council "[\"$C1\",\"$C2\",\"$C3\"]" --threshold 2 \
  --delay "$DELAY" --soak "$SOAK" --grace "$GRACE" --rollback_window "$WINDOW" | tail -1)
echo "convoy: $CONVOY" | tee -a "$LOG"

say "Deploy the fleet (Nairobi starts with a normal owner and joins by ownership transfer)"
POOLS=()
for name in Lagos Accra Nairobi; do
  owner=$CONVOY
  [ "$name" = Nairobi ] && owner=$C1
  id=$(stellar contract deploy --wasm-hash "$H_V1" --source convoy-council-1 --network "$NET" 2>>"$LOG" -- \
    --owner "$owner" --name "$name pool" | tail -1)
  POOLS+=("$id")
  echo "$name pool: $id" | tee -a "$LOG"
  if [ "$owner" != "$CONVOY" ]; then
    until_ledger=$(( $(stellar ledger latest 2>/dev/null | grep -oE 'Sequence: [0-9]+' | grep -oE '[0-9]+') + 10000 ))
    run contract invoke --id "$id" --source convoy-council-1 -- transfer_ownership --new_owner "$CONVOY" --live_until_ledger "$until_ledger" >/dev/null
    record "transfer_ownership $name to Convoy"
  fi
  run contract invoke --id "$CONVOY" --source convoy-council-1 -- add_target --member "$C1" --target "$id" --label "$name pool" >/dev/null
  record "add_target $name"
done

say "Some real deposits so we can show state survives upgrades"
run contract invoke --id "${POOLS[0]}" --source convoy-council-2 -- deposit --from "$C2" --amount 5000 >/dev/null
record "deposit Lagos"

batch() { # hash version
  local items=()
  for p in "${POOLS[@]}"; do
    items+=("{\"target\":\"$p\",\"wasm_hash\":\"$1\",\"expect_version\":$2,\"check_health\":true}")
  done
  (IFS=,; echo "[${items[*]}]")
}

wait_for() { echo "   waiting ${1}s for the timelock" | tee -a "$LOG"; sleep "$(( $1 + 8 ))"; }

say "Plan 1: v1 -> v2, canary first"
P1=$(run contract invoke --id "$CONVOY" --source convoy-council-1 -- propose --proposer "$C1" \
  --upgrades "$(batch "$H_V2" 2)" --canary 1 --note "Pools v2: 0.25% withdrawal fee")
record "propose plan $P1"
run contract invoke --id "$CONVOY" --source convoy-council-2 -- approve --member "$C2" --plan_id "$P1" >/dev/null
record "approve plan $P1"
wait_for "$DELAY"
S=$(run contract invoke --id "$CONVOY" --source convoy-council-3 -- execute --plan_id "$P1")
record "execute plan $P1 (canary: $S)"
wait_for "$SOAK"
S=$(run contract invoke --id "$CONVOY" --source convoy-council-3 -- execute --plan_id "$P1")
record "execute plan $P1 (rest: $S)"

say "Plan 2: a broken release"
P2=$(run contract invoke --id "$CONVOY" --source convoy-council-1 -- propose --proposer "$C1" \
  --upgrades "$(batch "$H_BAD" 2)" --canary 0 --note "Pools v2.1 (bad build)")
record "propose plan $P2"
run contract invoke --id "$CONVOY" --source convoy-council-2 -- approve --member "$C2" --plan_id "$P2" >/dev/null
record "approve plan $P2"
wait_for "$DELAY"
if WHY=$(run contract invoke --id "$CONVOY" --source convoy-council-3 -- execute --plan_id "$P2"); then
  echo "!! broken plan executed, this should not happen" | tee -a "$LOG"; exit 1
fi
# Error 22 is Convoy's Unhealthy. Any other failure is not the result we claim.
grep -q 'Error(Contract, #22)' <<<"$WHY" || { echo "!! refused for an unexpected reason" | tee -a "$LOG"; exit 1; }
echo "   execute refused: Error(Contract, #22) Unhealthy; no contract changed" | tee -a "$LOG"
run contract invoke --id "$CONVOY" --source convoy-council-3 -- cancel --member "$C3" --plan_id "$P2" >/dev/null
record "cancel plan $P2"

say "Roll back plan 1 in one call"
N=$(run contract invoke --id "$CONVOY" --source convoy-council-2 -- rollback --member "$C2" --plan_id "$P1")
record "rollback plan $P1 ($N contracts)"

say "Plan 3: v2 again, all at once"
P3=$(run contract invoke --id "$CONVOY" --source convoy-council-1 -- propose --proposer "$C1" \
  --upgrades "$(batch "$H_V2" 2)" --canary 0 --note "Pools v2, second try")
record "propose plan $P3"
run contract invoke --id "$CONVOY" --source convoy-council-3 -- approve --member "$C3" --plan_id "$P3" >/dev/null
record "approve plan $P3"
wait_for "$DELAY"
S=$(run contract invoke --id "$CONVOY" --source convoy-council-2 -- execute --plan_id "$P3")
record "execute plan $P3 ($S)"

say "Fleet now"
stellar contract invoke --id "$CONVOY" --source convoy-council-1 -- fleet_status 2>/dev/null | tee -a "$LOG"

jq -n \
  --arg network "$LABEL" --arg convoy "$CONVOY" \
  --arg c1 "$C1" --arg c2 "$C2" --arg c3 "$C3" \
  --arg hc "$H_CONVOY" --arg h1 "$H_V1" --arg h2 "$H_V2" --arg hb "$H_BAD" \
  --arg p0 "${POOLS[0]}" --arg p1 "${POOLS[1]}" --arg p2 "${POOLS[2]}" \
  --argjson delay "$DELAY" --argjson soak "$SOAK" \
  --argjson txs "$TXS" \
  '{network:$network, convoy:$convoy, council:[$c1,$c2,$c3], threshold:2, delay:$delay, soak:$soak,
    wasm:{convoy:$hc, pool_v1:$h1, pool_v2:$h2, pool_v2_broken:$hb},
    fleet:[{name:"Lagos pool",id:$p0},{name:"Accra pool",id:$p1},{name:"Nairobi pool",id:$p2}],
    transactions:$txs}' > "$OUT"
say "Saved $OUT"
