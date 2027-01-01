import { StrKey, contract, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import * as varial from "@stellar/varial-sdk";
import deployment from "../../deployments/testnet.json";

export const NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
export const RPC_URL: string = import.meta.env.VITE_RPC_URL ?? "https://soroban-testnet.stellar.org";
export const EXPLORER = "https://stellar.expert/explorer/testnet";
export const DEPLOYMENT = deployment;

/** `?convoy=C...` points the dashboard at any Convoy; the default is the recorded demo. */
const asked = new URLSearchParams(window.location.search).get("convoy");
export const CONVOY_ID = asked && StrKey.isValidContract(asked) ? asked : deployment.convoy;
export const IS_DEMO = CONVOY_ID === deployment.convoy;

const allowHttp = RPC_URL.startsWith("http://");
export const server = new rpc.Server(RPC_URL, { allowHttp });

/** Names for the code hashes we know about, so the board can say "v2" instead of a hash. */
export const RELEASES: Record<string, { label: string; kind: "v1" | "v2" | "bad" }> = {
  [deployment.wasm.pool_v1]: { label: "Version 1", kind: "v1" },
  [deployment.wasm.pool_v2]: { label: "Version 2", kind: "v2" },
  [deployment.wasm.pool_v2_broken]: { label: "Bad build", kind: "bad" },
};

export const ERRORS: Record<number, string> = {
  1: "Bad config",
  2: "Not on the council",
  3: "Contract not in the fleet",
  4: "Already in the fleet",
  5: "Convoy is not the owner",
  6: "Not a Wasm contract",
  7: "Fleet is full",
  8: "Plan is empty or too large",
  9: "Same contract twice",
  10: "Contract is in another open plan",
  11: "Contract already runs that code",
  12: "Canary group too large",
  13: "No such plan",
  14: "Already approved",
  15: "Plan is not in the right state",
  16: "Needs more approvals",
  17: "The waiting time is not over yet",
  18: "Plan expired",
  19: "Code changed outside Convoy",
  20: "Ledger shows a different code hash",
  21: "Contract reports the wrong version",
  22: "Health check failed",
  23: "Rollback window closed",
  24: "Newer code would be overwritten",
  25: "Contract is in an open plan",
  26: "No open handover for this contract",
};

export function explainError(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  const m = text.match(/Error\(Contract, #(\d+)\)/);
  if (m) return `${ERRORS[Number(m[1])] ?? "Contract error"} (#${m[1]})`;
  if (/declined|rejected/i.test(text)) return "You declined in the wallet";
  return text.split("\n")[0].slice(0, 160);
}

export type StatusTag = "Queued" | "Canary" | "Executed" | "Cancelled" | "RolledBack";

export interface Upgrade {
  target: string;
  wasm_hash: Buffer;
  expect_version: number;
  check_health: boolean;
}

export interface Plan {
  id: bigint;
  proposer: string;
  note: string;
  upgrades: Upgrade[];
  previous: Buffer[];
  approvals: string[];
  canary: number;
  applied: number;
  status: { tag: StatusTag };
  created_at: bigint;
  eta: bigint;
  stage_at: bigint;
}

export interface Config {
  council: string[];
  threshold: number;
  delay: bigint;
  soak: bigint;
  grace: bigint;
  rollback_window: bigint;
}

export interface MemberView {
  address: string;
  label: string;
  added_at: bigint;
  locked_by: bigint;
  wasm_hash?: Buffer;
}

type AnyClient = contract.Client & Record<string, (args?: object) => Promise<contract.AssembledTransaction<any>>>;

const cache = new Map<string, Promise<AnyClient>>();

const signWith = (signer: string) => async (tx: string) => {
  const r = await varial.signTransaction(tx, { networkPassphrase: NETWORK_PASSPHRASE, address: signer });
  if (r.error) throw new Error(r.error.message ?? "Wallet error");
  return { signedTxXdr: r.signedTxXdr, signerAddress: r.signerAddress };
};

/** A typed client built from the contract's on-chain interface. */
export function client(contractId: string, signer?: string): Promise<AnyClient> {
  const key = `${contractId}:${signer ?? ""}`;
  if (!cache.has(key)) {
    cache.set(
      key,
      contract.Client.from({
        contractId,
        rpcUrl: RPC_URL,
        allowHttp,
        networkPassphrase: NETWORK_PASSPHRASE,
        publicKey: signer,
        signTransaction: signer ? signWith(signer) : undefined,
      }) as Promise<AnyClient>,
    );
  }
  return cache.get(key)!;
}

async function read<T>(contractId: string, method: string, args: object = {}): Promise<T> {
  const c = await client(contractId);
  const tx = await c[method](args);
  return tx.result as T;
}

export interface PoolInfo {
  version: number;
  total: bigint;
  healthy: boolean;
}

export interface Snapshot {
  config: Config;
  fleet: (MemberView & { pool?: PoolInfo })[];
  plans: (Plan & { dryRun?: { ok: boolean; message: string } })[];
  latestLedger: number;
  ledgerTime: number;
}

export async function snapshot(): Promise<Snapshot> {
  const id = CONVOY_ID;
  const [config, fleet, count, latest] = await Promise.all([
    read<Config>(id, "config"),
    read<MemberView[]>(id, "fleet_status"),
    read<bigint>(id, "plan_count"),
    server.getLatestLedger(),
  ]);
  const ids = Array.from({ length: Number(count) }, (_, i) => BigInt(i + 1));
  const plans = await Promise.all(ids.map((plan_id) => read<Plan>(id, "plan", { plan_id })));
  const pools = await Promise.all(
    fleet.map(async (m) => {
      try {
        const [version, total, healthy] = await Promise.all([
          read<number>(m.address, "version"),
          read<bigint>(m.address, "total"),
          read<boolean>(m.address, "health"),
        ]);
        return { version, total, healthy };
      } catch {
        return undefined;
      }
    }),
  );
  // Dry-run every plan that could execute next: simulate `execute` against the live ledger.
  const withDryRun = await Promise.all(
    plans.map(async (p) => {
      if (p.status.tag !== "Queued" && p.status.tag !== "Canary") return p;
      try {
        const c = await client(id);
        const tx = await c.execute({ plan_id: p.id });
        void tx.result;
        return { ...p, dryRun: { ok: true, message: "every contract would pass its checks right now" } };
      } catch (e) {
        return { ...p, dryRun: { ok: false, message: explainError(e) } };
      }
    }),
  );
  const ledgerTime = await currentLedgerTime(latest.sequence);
  return {
    config,
    fleet: fleet.map((m, i) => ({ ...m, pool: pools[i] })),
    plans: withDryRun.reverse(),
    latestLedger: latest.sequence,
    ledgerTime,
  };
}

async function currentLedgerTime(seq: number): Promise<number> {
  try {
    const r = await server.getLedgers({ startLedger: seq, pagination: { limit: 1 } });
    const l = r.ledgers[0];
    if (l) return Number(l.ledgerCloseTime);
  } catch {
    /* fall through */
  }
  return Math.floor(Date.now() / 1000);
}

export interface ChainEvent {
  id: string;
  name: string;
  txHash: string;
  ledger: number;
  at: string;
  topics: unknown[];
  data: Record<string, unknown> | unknown;
}

const RETENTION_LEDGERS = 115_000; // testnet RPC keeps about seven days

/**
 * Convoy's own events, newest first. The RPC scans a limited ledger range per
 * request and can return an empty page, so this follows the cursor until it
 * reaches the latest ledger. `since` is a unix time to start looking from.
 */
export async function events(latestLedger: number, ledgerTime: number, since: number): Promise<ChainEvent[]> {
  // Ledgers close about every 5 seconds; assume 4 so we start early enough.
  const back = Math.min(Math.ceil((ledgerTime - since) / 4) + 200, RETENTION_LEDGERS);
  const startLedger = Math.max(latestLedger - back, 1);
  const filters = [{ type: "contract" as const, contractIds: [CONVOY_ID] }];
  const out: ChainEvent[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 30; page++) {
    const r = await server.getEvents(
      cursor ? { filters, cursor, limit: 200 } : { filters, startLedger, limit: 200 },
    );
    for (const ev of r.events) {
      const topics = ev.topic.map((t: xdr.ScVal) => scValToNative(t));
      out.push({
        id: ev.id,
        name: String(topics[0]),
        txHash: ev.txHash,
        ledger: ev.ledger,
        at: ev.ledgerClosedAt,
        topics: topics.slice(1),
        data: scValToNative(ev.value),
      });
    }
    cursor = r.cursor;
    // A cursor starts with a ledger-based id: the ledger number is its high 32 bits.
    if (!cursor || Number(BigInt(cursor.split("-")[0]) >> 32n) >= latestLedger - 1) break;
  }
  return out.reverse();
}

export async function connectWallet(): Promise<string> {
  const c = await varial.isConnected();
  if (!c.isConnected) throw new Error("Install the Varial (formerly Freighter) wallet extension to sign.");
  const net = await varial.getNetwork();
  if (!net.error && net.networkPassphrase && net.networkPassphrase !== NETWORK_PASSPHRASE)
    throw new Error("Switch your wallet to Test Net, then try again.");
  const r = await varial.requestAccess();
  if (r.error) throw new Error(r.error.message ?? "Wallet refused access");
  return r.address;
}

/** The connected address if this site was already allowed, without prompting. */
export async function rememberedWallet(): Promise<string | null> {
  const c = await varial.isConnected();
  if (!c.isConnected) return null;
  const r = await varial.getAddress();
  return r.error || !r.address ? null : r.address;
}

async function ensureFunded(address: string) {
  try {
    await server.getAccount(address);
  } catch {
    const r = await fetch(`https://friendbot.stellar.org/?addr=${address}`);
    if (!r.ok) throw new Error("Friendbot could not fund this testnet account");
  }
}

async function deploy(signer: string, wasmHash: string, args: Record<string, unknown>): Promise<string> {
  const tx = await contract.Client.deploy(args, {
    wasmHash,
    format: "hex",
    rpcUrl: RPC_URL,
    allowHttp,
    networkPassphrase: NETWORK_PASSPHRASE,
    publicKey: signer,
    signTransaction: signWith(signer),
  });
  const sent = await tx.signAndSend();
  return (sent.result as contract.Client).options.contractId;
}

export const PRACTICE_SIGNATURES = 5;

/**
 * Deploys a Convoy whose only council member is the connected wallet, plus two
 * demo pools it owns. Five signatures. Returns the new Convoy's address.
 */
export async function launchPractice(signer: string, onStep: (n: number, text: string) => void): Promise<string> {
  await ensureFunded(signer);
  onStep(1, "deploy your Convoy");
  const convoy = await deploy(signer, deployment.wasm.convoy, {
    council: [signer],
    threshold: 1,
    delay: 30n,
    soak: 15n,
    grace: 86_400n,
    rollback_window: 86_400n,
  });
  const c = await client(convoy, signer);
  let step = 2;
  for (const label of ["Practice pool A", "Practice pool B"]) {
    onStep(step++, `deploy ${label}`);
    const target = await deploy(signer, deployment.wasm.pool_v1, { owner: convoy, name: label });
    onStep(step++, `add ${label} to the fleet`);
    await (await c.add_target({ member: signer, target, label })).signAndSend();
  }
  return convoy;
}

export async function send(signer: string, method: string, args: object): Promise<{ hash: string; result: unknown }> {
  const c = await client(CONVOY_ID, signer);
  const tx = await c[method](args);
  const sent = await tx.signAndSend();
  const hash = sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash ?? "";
  return { hash, result: sent.result };
}

export const hex = (b?: Buffer | Uint8Array | null) => (b ? Buffer.from(b).toString("hex") : "");
export const short = (s: string, n = 4) => (s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
