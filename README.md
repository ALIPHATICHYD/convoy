# Convoy

**Upgrade every Stellar contract you run in one transaction, or none of them.**

Live on testnet: **https://convoy-stellar.vercel.app** (reads the ledger, no wallet needed)

A protocol is rarely one contract. It is a pool per market, a vault per asset, a
token per customer. On Soroban each one is upgraded with its own transaction, so
a release across eight contracts is eight chances to stop half way, with users
on two versions of the code at once.

Convoy is a contract that owns the fleet and ships releases to it:

| Step | What Convoy enforces on chain |
| --- | --- |
| **Propose** | Every contract is in the fleet, owned by Convoy, not in another open plan, and not already on that code. The code it runs now is recorded. |
| **Approve** | M-of-N council. Any one member can cancel. |
| **Wait** | A timelock, so users can see what is coming. Plans expire if nobody runs them. |
| **Execute** | All contracts swap in one transaction. After each swap Convoy reads the code hash back from the ledger, checks the version the contract reports, and calls its health check. **One failure reverts the whole fleet.** |
| **Canary** | Optional: send the release to the first few contracts, wait, then send the rest. |
| **Roll back** | One call by one council member puts every contract back on the exact code it ran before. |

## Who it is for

Teams that run several upgradeable Soroban contracts: lending markets, tokenized
asset issuers with a contract per asset, factories. A contract works with Convoy
if it has the interface OpenZeppelin's Stellar contracts already give it:
`Ownable` and `Upgradeable`. `version() -> u32` and `health() -> bool` are
optional extra checks.

Existing contracts join through OpenZeppelin's two-step ownership transfer, and
leave through a handover with the same approvals and timelock as an upgrade.

### What already exists

[OpenZeppelin's stellar-upgrader-cli](https://github.com/OpenZeppelin/stellar-upgrader-cli)
runs pre-upgrade checks and upgrades one contract per command. Convoy works on
the layer above: many contracts, shared approval, a timelock, checks *after* the
swap, and rollback.

## How to run

**The dashboard, one command.** Needs Node 22. No keys or environment variables.

```bash
cd web && npm ci && npm run dev     # http://localhost:5173
```

It opens on the recorded testnet fleet below. To drive it yourself, install the
Varial wallet (formerly Freighter), switch it to testnet and press **Launch a
practice fleet**. Five signatures deploy a Convoy that only your wallet controls,
plus two demo pools. A "Your first release" checklist then walks you through
proposing Version 2, sending it, and rolling it back.
Try `Bad build` too, and see the test run refuse it. New to this? Press
"Show me how it works" for a two-minute guide that needs no wallet.

**The tests.** Needs Rust. They swap the real compiled Wasm in `artifacts/`.

```bash
cargo test --workspace
```

**Your own deployment, from the terminal.** Needs Rust with the `wasm32v1-none`
target, [stellar CLI](https://developers.stellar.org/docs/tools/cli) and `jq`.
Creates and funds its own testnet accounts. About six minutes.

```bash
./scripts/testnet-demo.sh
```

## Verify it on testnet

Contracts:

| Contract | Address |
| --- | --- |
| Convoy (2 of 3 council) | [`CDFFSL3RYXKOPR4ZAQNZ6APAQX4IWYF3RVS7EBAU7PMECY2CWEAYCCYW`](https://stellar.expert/explorer/testnet/contract/CDFFSL3RYXKOPR4ZAQNZ6APAQX4IWYF3RVS7EBAU7PMECY2CWEAYCCYW) |
| Lagos pool | [`CD3TMQQTCS6QH3YEMX2KYV7ZJ2FXBILS32VZLZHY4WOBY7UD5ZH7HMBO`](https://stellar.expert/explorer/testnet/contract/CD3TMQQTCS6QH3YEMX2KYV7ZJ2FXBILS32VZLZHY4WOBY7UD5ZH7HMBO) |
| Accra pool | [`CA5DG2X3JRJ44Y5KY7POZNKUSZVF6QI45WRUMCRNMPRI5ACXOLXMFJKS`](https://stellar.expert/explorer/testnet/contract/CA5DG2X3JRJ44Y5KY7POZNKUSZVF6QI45WRUMCRNMPRI5ACXOLXMFJKS) |
| Nairobi pool | [`CARD4TAMPDC2Z2SVY4ZV7Z4CAY43EZBJHXZ2EYJBGPIYWAVUEJHOIFOU`](https://stellar.expert/explorer/testnet/contract/CARD4TAMPDC2Z2SVY4ZV7Z4CAY43EZBJHXZ2EYJBGPIYWAVUEJHOIFOU) |

| Release | Code hash (sha256 of the file in `artifacts/`) |
| --- | --- |
| `convoy.wasm` | `65f1cdb294676485b796ae99a57f81ed0d82ec3524ae58c31dc6c2a5cc1d9a48` |
| `fleet_pool_v1.wasm` | `480b765fe37fe5fa83578f85a91274ac81c0b9bbdbc62b0e7a474d5e38212d71` |
| `fleet_pool_v2.wasm` | `4e9e024d77eb0e0f1c69ef115094c0def2fbafc6ddb9a3693fde1e5988d7b9eb` |
| `fleet_pool_v2_broken.wasm` | `500a27e659c31e1364928488f71137783232070e165f87b9350626ef67baac70` |

The recorded run, in order. Plan 2 ships a deliberately broken release: Convoy
refuses to execute it with `Error(Contract, #22)` (unhealthy). The refusal
happens in simulation, so it has no transaction of its own; plan 2 ends in the
cancel below and no pool ever ran that code.

| # | Step | Transaction |
| --- | --- | --- |
| 1 | add_target Lagos | [`8740f1b8abbf…`](https://stellar.expert/explorer/testnet/tx/8740f1b8abbf097f2526d770768697282d8ab0693103e054f54c810adaa22bda) |
| 2 | add_target Accra | [`a9f1368b3d92…`](https://stellar.expert/explorer/testnet/tx/a9f1368b3d924403bce50fcd3d33d2f75ea5d9428864744ff7811c4538bb499c) |
| 3 | transfer_ownership Nairobi to Convoy | [`d5f48cf3d5fc…`](https://stellar.expert/explorer/testnet/tx/d5f48cf3d5fc60b5375a0a50c6be79919874ab458d927a6daa2d989186c9ab4c) |
| 4 | add_target Nairobi | [`fbfc61811ba9…`](https://stellar.expert/explorer/testnet/tx/fbfc61811ba9e266f00cfc81de8f32a3d1176f453326b8af8a1299a68d1ac0a1) |
| 5 | deposit Lagos | [`d846697c93c2…`](https://stellar.expert/explorer/testnet/tx/d846697c93c2e034840794d844d15acd3dea1606151bdfdcaac57e6f00507bee) |
| 6 | propose plan 1 | [`2079a2d93f5c…`](https://stellar.expert/explorer/testnet/tx/2079a2d93f5c307f77bb97aad37fed7f83c3216a384564e602abb021f5456227) |
| 7 | approve plan 1 | [`f7bd0442f5b2…`](https://stellar.expert/explorer/testnet/tx/f7bd0442f5b2d6044fda168d777b3e05b4251ffa320d42d8751731fb873bffd3) |
| 8 | execute plan 1 (canary: Canary) | [`1c62473a696a…`](https://stellar.expert/explorer/testnet/tx/1c62473a696ad153b0fb5b48819ab961cb53ad2b4c5c433f4445057f460dfd97) |
| 9 | execute plan 1 (rest: Executed) | [`f814d020acff…`](https://stellar.expert/explorer/testnet/tx/f814d020acff61e382d4ff4c1c5703fa41e6feb285519e10218585061a73e1bb) |
| 10 | propose plan 2 | [`01d9bf6fa19a…`](https://stellar.expert/explorer/testnet/tx/01d9bf6fa19aed60c851b8f6a0ecab6d651a849e9c2da41b7bb0349bedf02b4a) |
| 11 | approve plan 2 | [`0554d0cebe85…`](https://stellar.expert/explorer/testnet/tx/0554d0cebe85be835147e44a521360bcd5f5c28b04a9f721a60c66c70bd8c2cd) |
| 12 | cancel plan 2 | [`257c8a2d5e94…`](https://stellar.expert/explorer/testnet/tx/257c8a2d5e940c4cdac86f7c33444b31bbddc1b719811bced34ea421444defca) |
| 13 | rollback plan 1 (3 contracts) | [`0ce8d9a8bf3f…`](https://stellar.expert/explorer/testnet/tx/0ce8d9a8bf3fb351eed833ac802885b927aa222ee46955640e62f1acba4fead0) |
| 14 | propose plan 3 | [`f5b074168a2d…`](https://stellar.expert/explorer/testnet/tx/f5b074168a2d02066451848ec7c0a6c90581d6c26018260524b3d74077f8f2ff) |
| 15 | approve plan 3 | [`c8cff1d3a157…`](https://stellar.expert/explorer/testnet/tx/c8cff1d3a157ede507f8e15005aaa692ca8af1011f8adcaf7eb4caba8f3e5215) |
| 16 | execute plan 3 (Executed) | [`3def6076c07f…`](https://stellar.expert/explorer/testnet/tx/3def6076c07f99d75fe422dd0de83499bb935ce7e0e091fc33f416e3def42ed6) |

## How it works

```
council ──propose/approve──▶ Convoy ──upgrade(hash, convoy)──▶ pool A
anyone  ──execute──────────▶   │    ◀─ledger hash, version, health─┘
                               ├──────────────────────────────▶ pool B
                               └──────────────────────────────▶ pool C
                               any check fails ⇒ the transaction reverts
```

- `contracts/convoy`: the fleet contract.
- `contracts/fleet-pool`: a small demo contract, built as v1, v2 and a broken v2.
- `web`: the dashboard and the beginner's guide. The dashboard reads each
  contract's interface from chain, and simulates `execute` for every open plan so
  you see the result before anyone signs. `src/scene.ts` draws the lorries.
- `artifacts`: the compiled Wasm. The tests use it, and its hashes match the table above.

Two Soroban behaviours make this work. New code takes effect as soon as the
`upgrade` call returns, so Convoy can question the *new* code inside the same
transaction. And `Address::executable()` lets one contract read the code hash
another is running, so Convoy trusts the ledger instead of the contract's word.

Ten contracts in one plan, the maximum, cost about 13 million instructions in
the SDK's estimate (`max_batch_fits_the_budget`).

## Limits, plainly

- **Ten contracts per plan, fifty per fleet.** Larger releases need several plans.
- **Not audited.** Testnet only for now.
- **Rollback restores code, not storage.** If a release migrates data into a
  shape the old code cannot read, rolling back will not fix that. Convoy does not
  run migrations.
- **The council and timings are fixed at deployment.** To change them, hand the
  fleet over to a new Convoy.
- **One member can cancel or roll back.** This is deliberate, so stopping is
  faster than shipping, but it means one hostile member can hold up releases.
- **A passing dry run is a snapshot.** The ledger can change before you execute.
- The pools track balances as plain numbers. They hold no real tokens; they are
  there to be upgraded.
- The demo fleet uses a 60 second timelock so a judge can watch it. Use days.
- The dashboard signs with Varial only. The whole flow (launch, propose, upgrade,
  roll back) was tested by hand on testnet with the real extension in Chrome.

Built for Stellar Hacks: Full Orbit, December 2026. MIT licensed.
