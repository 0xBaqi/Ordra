// Durable Object that owns the audit chain. One instance (idFromName) so appends are serialized.
// Thin wrapper over ChainLedger: the logic is tested offline, this storage adapter is not
// (see README "Untested").
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";
import { ChainLedger, type ChainEntry, type ChainStorage, type VerifyResult } from "./chain";

class SqlChainStorage implements ChainStorage {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS audit_chain (seq INTEGER PRIMARY KEY, prev_hash TEXT NOT NULL, hash TEXT NOT NULL, record_json TEXT NOT NULL)",
    );
  }
  head(): ChainEntry | null {
    return this.sql.exec<ChainEntry>("SELECT seq, prev_hash, hash, record_json FROM audit_chain ORDER BY seq DESC LIMIT 1").toArray()[0] ?? null;
  }
  insert(e: ChainEntry): void {
    this.sql.exec("INSERT INTO audit_chain (seq, prev_hash, hash, record_json) VALUES (?, ?, ?, ?)", e.seq, e.prev_hash, e.hash, e.record_json);
  }
  recent(limit: number): ChainEntry[] {
    return this.sql.exec<ChainEntry>("SELECT seq, prev_hash, hash, record_json FROM audit_chain ORDER BY seq DESC LIMIT ?", limit).toArray();
  }
  all(): Iterable<ChainEntry> {
    return this.sql.exec<ChainEntry>("SELECT seq, prev_hash, hash, record_json FROM audit_chain ORDER BY seq ASC").toArray();
  }
}

export class AuditChain extends DurableObject {
  private readonly ledger: ChainLedger;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ledger = new ChainLedger(new SqlChainStorage(ctx.storage.sql));
  }

  append(recordJson: string): Promise<ChainEntry> {
    return this.ledger.append(recordJson);
  }
  recent(limit: number): Promise<ChainEntry[]> {
    return this.ledger.recent(limit);
  }
  verify(): Promise<VerifyResult> {
    return this.ledger.verify();
  }
}
