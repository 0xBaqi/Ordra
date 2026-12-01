import { describe, expect, it } from "vitest";
import { ChainAuditStore } from "../src/audit";
import { ChainLedger, GENESIS_HASH, MemoryChainStorage, entryHash } from "../src/chain";
import { get, makeDeps, replayFetch, tokenOf } from "./helpers";

const ledger = () => {
  const storage = new MemoryChainStorage();
  return { storage, ledger: new ChainLedger(storage) };
};

describe("audit hash chain", () => {
  it("links entries from a genesis hash and verifies", async () => {
    const { storage, ledger: l } = ledger();
    await l.append('{"n":1}');
    await l.append('{"n":2}');
    expect(storage.entries[0]).toMatchObject({ seq: 1, prev_hash: GENESIS_HASH });
    expect(storage.entries[1]!.prev_hash).toBe(storage.entries[0]!.hash);
    expect(storage.entries[0]!.hash).toBe(await entryHash(1, GENESIS_HASH, '{"n":1}'));
    expect(await l.verify()).toEqual({ ok: true, length: 2, head_hash: storage.entries[1]!.hash });
  });

  it("an empty chain verifies", async () => {
    expect(await ledger().ledger.verify()).toEqual({ ok: true, length: 0, head_hash: GENESIS_HASH });
  });

  it("detects an edited record", async () => {
    const { storage, ledger: l } = ledger();
    for (const n of [1, 2, 3]) await l.append(`{"n":${n}}`);
    storage.entries[1]!.record_json = '{"n":99}';
    expect(await l.verify()).toMatchObject({ ok: false, broken_at_seq: 2, reason: "hash_mismatch" });
  });

  it("detects a deleted middle entry", async () => {
    const { storage, ledger: l } = ledger();
    for (const n of [1, 2, 3]) await l.append(`{"n":${n}}`);
    storage.entries.splice(1, 1);
    expect(await l.verify()).toMatchObject({ ok: false, broken_at_seq: 3, reason: "seq_gap" });
  });

  it("detects a rewritten entry that was re-hashed but not its successors", async () => {
    const { storage, ledger: l } = ledger();
    for (const n of [1, 2, 3]) await l.append(`{"n":${n}}`);
    const e = storage.entries[0]!;
    e.record_json = '{"n":99}';
    e.hash = await entryHash(1, e.prev_hash, e.record_json);
    expect(await l.verify()).toMatchObject({ ok: false, broken_at_seq: 2, reason: "prev_hash_mismatch" });
  });

  it("known limit: dropping the newest entries is not detected without an external head_hash", async () => {
    const { storage, ledger: l } = ledger();
    for (const n of [1, 2, 3]) await l.append(`{"n":${n}}`);
    storage.entries.pop();
    expect((await l.verify()).ok).toBe(true);
  });

  it("concurrent appends stay linked with no duplicate seq", async () => {
    const { storage, ledger: l } = ledger();
    await Promise.all(Array.from({ length: 20 }, (_, i) => l.append(`{"n":${i}}`)));
    expect(storage.entries.map((e) => e.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect((await l.verify()).ok).toBe(true);
  });

  it("gateway decisions land in the chain; /audit shows chain fields; /audit/verify reports ok then 409 after tampering", async () => {
    const { storage, ledger: l } = ledger();
    const { deps } = makeDeps({ fetch: replayFetch("revoked", "valid").fetch, audit: new ChainAuditStore(l) });
    await get(deps, "/protected", tokenOf("revoked"));
    await get(deps, "/protected", tokenOf("valid"));
    const audit = await get(deps, "/audit");
    expect(audit.body.records.map((r: any) => [r.chain.seq, r.reason])).toEqual([[2, null], [1, "revoked"]]);
    const ok = await get(deps, "/audit/verify");
    expect(ok.res.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, length: 2 });
    storage.entries[0]!.record_json = storage.entries[0]!.record_json.replace("revoked", "allowed!");
    const bad = await get(deps, "/audit/verify");
    expect(bad.res.status).toBe(409);
    expect(bad.body).toMatchObject({ ok: false, broken_at_seq: 1, reason: "hash_mismatch" });
  });

  it("/audit/verify is 501 for stores without a chain", async () => {
    const { deps } = makeDeps({ fetch: replayFetch("valid").fetch });
    const r = await get(deps, "/audit/verify");
    expect(r.res.status).toBe(501);
  });

  it("fails closed if the chain append fails", async () => {
    const broken = new ChainAuditStore({ append: async () => { throw new Error("DO down"); }, recent: async () => [], verify: async () => ({ ok: true, length: 0, head_hash: GENESIS_HASH }) });
    const { deps } = makeDeps({ fetch: replayFetch("valid").fetch, audit: broken });
    const { res, body } = await get(deps, "/protected", tokenOf("valid"));
    expect(res.status).toBe(503);
    expect(body).toMatchObject({ decision: "deny", reason: "audit_unavailable" });
  });
});
