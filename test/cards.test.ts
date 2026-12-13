import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createBatch, exportBatchCsv, listBatches, voidCardByShortCode } from "../src/db/cards";

describe("QR sticker batches", () => {
  it("creates N unique cards and exports a label CSV", async () => {
    const id = await createBatch(env.DB, 300, { staff: "s", note: "테스트" });
    const csv = (await exportBatchCsv(env.DB, id, "https://msg.blueclova.com/"))!;
    const lines = csv.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toBe("번호,코드,QR주소");
    expect(lines).toHaveLength(301);
    const urls = new Set(lines.slice(1).map((l) => l.split(",")[2]));
    expect(urls.size).toBe(300);
    for (const u of urls) expect(u).toMatch(/^HTTPS:\/\/MSG\.BLUECLOVA\.COM\/[0-9A-Z]{12}$/);
    const [b] = await listBatches(env.DB);
    expect(b).toMatchObject({ quantity: 300, unused: 300, linked: 0, void: 0, note: "테스트" });
  });

  it("rejects bad quantities", async () => {
    await expect(createBatch(env.DB, 0, { staff: "s" })).rejects.toThrow(RangeError);
    await expect(createBatch(env.DB, 2001, { staff: "s" })).rejects.toThrow(RangeError);
  });

  it("voids an unused card (typed loosely) and drops it from the label file", async () => {
    const id = await createBatch(env.DB, 2, { staff: "s" });
    const { results } = await env.DB.prepare(`SELECT short_code FROM cards WHERE batch_id=?`).bind(id).all<{ short_code: string }>();
    const code = results[0]!.short_code;
    expect(await voidCardByShortCode(env.DB, code.toLowerCase().replace("-", " "), { staff: "s" })).toEqual({ ok: true });
    expect(await voidCardByShortCode(env.DB, code, { staff: "s" })).toMatchObject({ ok: false, error: "이미 폐기된 카드입니다." });
    const csv = (await exportBatchCsv(env.DB, id, "https://x"))!;
    expect(csv).not.toContain(code);
  });

  it("refuses to void a card already linked to an order", async () => {
    const id = await createBatch(env.DB, 1, { staff: "s" });
    const now = Date.now();
    await env.DB.prepare(`INSERT INTO orders (id, order_no, recipient_name, created_at, created_by) VALUES ('ox','OX','가',?, 's')`).bind(now).run();
    const card = await env.DB.prepare(`SELECT id, short_code FROM cards WHERE batch_id=?`).bind(id).first<{ id: string; short_code: string }>();
    await env.DB.prepare(`UPDATE cards SET status='linked', order_id='ox', linked_at=? WHERE id=?`).bind(now, card!.id).run();
    expect(await voidCardByShortCode(env.DB, card!.short_code, { staff: "s" })).toMatchObject({ ok: false });
  });

  it("unknown or malformed codes", async () => {
    expect(await voidCardByShortCode(env.DB, "ZZZZ-ZZZZ", { staff: "s" })).toMatchObject({ error: "없는 카드 코드입니다." });
    expect(await voidCardByShortCode(env.DB, "abc", { staff: "s" })).toMatchObject({ ok: false });
  });
});

describe("QR for small labels", () => {
  it("new card address is a simple version-2 QR (25×25)", async () => {
    const { encode } = await import("uqr");
    const r = encode("HTTPS://MSG.BLUECLOVA.COM/7NKDNMRC96PG", { ecc: "L", boostEcc: true, border: 0 });
    expect(r.version).toBe(2);
    expect(r.size).toBe(25);
  });
});
