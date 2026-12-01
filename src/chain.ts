// Hash-chained audit ledger. Pure logic: no Cloudflare imports, so it is tested offline.
//
// Each entry's hash covers its position, the previous entry's hash and the exact serialized
// record text:  hash = sha256(`${seq}\n${prev_hash}\n${record_json}`).
// Editing or deleting any entry except the newest ones breaks the chain at that point.
//
// What this does NOT give you: someone who can rewrite the whole store can rebuild a valid
// chain, and dropping the newest entries is invisible unless you kept an earlier `head_hash`
// somewhere else. Treat it as tamper-evidence against partial edits, not as an immutable log.

export const GENESIS_HASH = "0".repeat(64);

export type ChainEntry = {
  seq: number; // 1-based, no gaps
  prev_hash: string;
  hash: string;
  record_json: string; // exact bytes that were hashed
};

export type VerifyResult =
  | { ok: true; length: number; head_hash: string }
  | { ok: false; length: number; broken_at_seq: number; reason: "seq_gap" | "prev_hash_mismatch" | "hash_mismatch" };

/** Storage the ledger writes through. Implementations must be synchronous. */
export interface ChainStorage {
  head(): ChainEntry | null;
  insert(entry: ChainEntry): void;
  recent(limit: number): ChainEntry[]; // newest first
  all(): Iterable<ChainEntry>; // oldest first
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const entryHash = (seq: number, prevHash: string, recordJson: string) =>
  sha256Hex(`${seq}\n${prevHash}\n${recordJson}`);

export class ChainLedger {
  // Hashing is async, so two appends could read the same head. Serialize them.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: ChainStorage) {}

  append(recordJson: string): Promise<ChainEntry> {
    const run = this.queue.then(() => this.appendNow(recordJson));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async appendNow(recordJson: string): Promise<ChainEntry> {
    const head = this.storage.head();
    const seq = head ? head.seq + 1 : 1;
    const prev_hash = head ? head.hash : GENESIS_HASH;
    const entry: ChainEntry = { seq, prev_hash, hash: await entryHash(seq, prev_hash, recordJson), record_json: recordJson };
    this.storage.insert(entry);
    return entry;
  }

  async recent(limit: number): Promise<ChainEntry[]> {
    return this.storage.recent(limit);
  }

  async verify(): Promise<VerifyResult> {
    let prev = GENESIS_HASH;
    let expectedSeq = 1;
    let length = 0;
    for (const e of this.storage.all()) {
      if (e.seq !== expectedSeq) return { ok: false, length, broken_at_seq: e.seq, reason: "seq_gap" };
      if (e.prev_hash !== prev) return { ok: false, length, broken_at_seq: e.seq, reason: "prev_hash_mismatch" };
      if ((await entryHash(e.seq, e.prev_hash, e.record_json)) !== e.hash) {
        return { ok: false, length, broken_at_seq: e.seq, reason: "hash_mismatch" };
      }
      prev = e.hash;
      expectedSeq++;
      length++;
    }
    return { ok: true, length, head_hash: prev };
  }
}

/** Storage for tests. */
export class MemoryChainStorage implements ChainStorage {
  readonly entries: ChainEntry[] = [];
  head() { return this.entries.at(-1) ?? null; }
  insert(entry: ChainEntry) { this.entries.push(entry); }
  recent(limit: number) { return this.entries.slice(-limit).reverse(); }
  all() { return this.entries; }
}
