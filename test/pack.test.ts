import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Env } from "../src/env";
import { loadConfig } from "../src/config";
import { createBatch } from "../src/db/cards";
import { createOrder } from "../src/db/orders";
import { linkCard, lookupTracking, packList, parseCardInput } from "../src/db/pack";
import { looksLikeCard, trackingTail } from "../src/lib/scan";

const cfg = loadConfig({});
const DAY = 86400_000;
const ctx = { staff: "packer@test", cfg };
let seq = 0;

async function order(opts: { tracking?: string; shipDate?: string } = {}) {
  const r = await createOrder(
    env.DB,
    { orderNo: `P-${++seq}`, recipientName: `받는${seq}`, buyerPhone: "01012345678", trackingNo: opts.tracking, shipDate: opts.shipDate ?? "2027-02-01" },
    { staff: "s", dataKey: env.DATA_KEY },
  );
  if (!r.ok) throw new Error(r.error);
  return r.orderId;
}

async function cards(n: number) {
  const b = await createBatch(env.DB, n, { staff: "s" });
  const { results } = await env.DB.prepare(`SELECT qr_token, short_code FROM cards WHERE batch_id=? ORDER BY short_code`).bind(b).all<{ qr_token: string; short_code: string }>();
  return results.map((c) => ({ ...c, url: `HTTPS://MSG.BLUECLOVA.COM/${c.qr_token}` }));
}

describe("card input parsing", () => {
  it("accepts the QR URL, bare token, or sticker code", () => {
    expect(parseCardInput("https://msg.blueclova.com/c/AbCdEfGhIjKlMnOpQrStUv")).toEqual({ qrToken: "AbCdEfGhIjKlMnOpQrStUv" });
    expect(parseCardInput("HTTPS://MSG.BLUECLOVA.COM/7NKDNMRC96PG")).toEqual({ qrToken: "7NKDNMRC96PG" });
    expect(parseCardInput("https://msg.blueclova.com/7nkdnmrc96pg")).toEqual({ qrToken: "7NKDNMRC96PG" });
    expect(parseCardInput("AbCdEfGhIjKlMnOpQrStUv")).toEqual({ qrToken: "AbCdEfGhIjKlMnOpQrStUv" });
    expect(parseCardInput("a7k2 9qxm")).toEqual({ shortCode: "A7K2-9QXM" });
    expect(parseCardInput("https://evil.example/x")).toBeNull();
  });
});

describe("tracking lookup", () => {
  it("finds video-card orders by tracking number (with dashes) and rejects others", async () => {
    const id = await order({ tracking: "611122223333" });
    const r = await lookupTracking(env.DB, "6111-2222-3333");
    expect(r).toMatchObject({ ok: true, order: { id } });
    expect(await lookupTracking(env.DB, "999988887777")).toMatchObject({ ok: false, code: "not_video" });
    expect(await lookupTracking(env.DB, "")).toMatchObject({ ok: false, code: "bad_input" });
  });
});

describe("Kurly Nextmile invoice (QR holds the tracking number)", () => {
  // 실제 송장 QR 해독값과 같은 형식(번호는 테스트용)
  const KURLY = "250-CA-0142603260077-0001";

  it("the invoice QR is treated as a tracking number, never as a card", () => {
    expect(looksLikeCard(KURLY)).toBe(false);
    expect(looksLikeCard("250CA01426032600770001")).toBe(false); // 대시 없이 직접 입력해도
    expect(looksLikeCard("611122223333")).toBe(false);
    expect(looksLikeCard("23456789")).toBe(false); // 숫자만 8자리는 송장
    expect(looksLikeCard("https://msg.blueclova.com/c/AAAAAAAAAAAAAAAAAAAAAA")).toBe(true);
    expect(looksLikeCard("HTTPS://MSG.BLUECLOVA.COM/7NKDNMRC96PG")).toBe(true);
    expect(looksLikeCard("abcd-2345")).toBe(true);
  });

  it("matches with or without dashes, any case, and lists the serial instead of the box number", async () => {
    const id = await order({ tracking: KURLY });
    expect(await lookupTracking(env.DB, KURLY)).toMatchObject({ ok: true, order: { id } });
    expect(await lookupTracking(env.DB, "250ca01426032600770001")).toMatchObject({ ok: true, order: { id } });
    expect(trackingTail("250CA01426032600770001")).toBe("0077");
    expect(trackingTail("611122223333")).toBe("3333");
  });
});

describe("Logen invoice (1D barcode)", () => {
  it("matches the 11-digit number with dashes, plain, or wrapped in Codabar start/stop characters", async () => {
    const id = await order({ tracking: "953-0295-3793" });
    expect(looksLikeCard("95302953793")).toBe(false);
    expect(looksLikeCard("A95302953793A")).toBe(false);
    for (const scanned of ["953-0295-3793", "95302953793", "A95302953793A", "d95302953793c"]) {
      expect(await lookupTracking(env.DB, scanned)).toMatchObject({ ok: true, order: { id } });
    }
    expect(trackingTail("95302953793")).toBe("3793");
  });
});

describe("linking cards at packing", () => {
  it("links a card, sets shipping time and the 90-day deletion date", async () => {
    const id = await order();
    const [c] = await cards(1);
    const now = Date.UTC(2027, 1, 1, 3);
    const r = await linkCard(env.DB, { orderId: id, card: c!.url }, { ...ctx, now });
    expect(r).toEqual({ ok: true, cardCode: c!.short_code, replaced: null });
    const row = await env.DB.prepare(
      `SELECT o.shipped_at, m.delete_at, c.status, c.linked_by FROM orders o JOIN messages m ON m.order_id=o.id JOIN cards c ON c.order_id=o.id WHERE o.id=?`,
    )
      .bind(id)
      .first();
    expect(row).toEqual({ shipped_at: now, delete_at: now + 90 * DAY, status: "linked", linked_by: "packer@test" });
  });

  it("refuses a card already used for another order", async () => {
    const a = await order();
    const b = await order();
    const [c] = await cards(1);
    await linkCard(env.DB, { orderId: a, card: c!.url }, ctx);
    expect(await linkCard(env.DB, { orderId: b, card: c!.url }, ctx)).toMatchObject({ ok: false, code: "card_in_use" });
    expect(await linkCard(env.DB, { orderId: a, card: c!.url }, ctx)).toMatchObject({ ok: false, code: "same_card" });
  });

  it("refuses a second card for the same order unless replacing; replacing voids the old card", async () => {
    const id = await order();
    const [c1, c2] = await cards(2);
    await linkCard(env.DB, { orderId: id, card: c1!.short_code }, ctx);
    expect(await linkCard(env.DB, { orderId: id, card: c2!.url }, ctx)).toMatchObject({ ok: false, code: "already_linked", cardCode: c1!.short_code });
    const shippedBefore = (await env.DB.prepare(`SELECT shipped_at FROM orders WHERE id=?`).bind(id).first<{ shipped_at: number }>())!.shipped_at;
    expect(await linkCard(env.DB, { orderId: id, card: c2!.url, replace: true }, { ...ctx, now: shippedBefore + 5000 })).toEqual({
      ok: true,
      cardCode: c2!.short_code,
      replaced: c1!.short_code,
    });
    const rows = await env.DB.prepare(`SELECT short_code, status FROM cards WHERE short_code IN (?, ?) ORDER BY short_code`).bind(c1!.short_code, c2!.short_code).all();
    expect(rows.results).toEqual(
      [
        { short_code: c1!.short_code, status: "void" },
        { short_code: c2!.short_code, status: "linked" },
      ].sort((x, y) => x.short_code.localeCompare(y.short_code)),
    );
    // 출고 시각은 첫 연결 때 그대로
    const after = await env.DB.prepare(`SELECT shipped_at FROM orders WHERE id=?`).bind(id).first<{ shipped_at: number }>();
    expect(after!.shipped_at).toBe(shippedBefore);
  });

  it("refuses void and unknown cards", async () => {
    const id = await order();
    const [c] = await cards(1);
    await env.DB.prepare(`UPDATE cards SET status='void' WHERE qr_token=?`).bind(c!.qr_token).run();
    expect(await linkCard(env.DB, { orderId: id, card: c!.url }, ctx)).toMatchObject({ ok: false, code: "card_void" });
    expect(await linkCard(env.DB, { orderId: id, card: "ZZZZ-ZZZZ" }, ctx)).toMatchObject({ ok: false, code: "unknown_card" });
    expect(await linkCard(env.DB, { orderId: id, card: "garbage" }, ctx)).toMatchObject({ ok: false, code: "bad_card" });
    expect(await linkCard(env.DB, { orderId: "nope", card: (await cards(1))[0]!.url }, ctx)).toMatchObject({ ok: false, code: "unknown_order" });
  });

  it("an already-played message keeps its first-view deletion date", async () => {
    const id = await order();
    const viewed = Date.now() - DAY;
    await env.DB.prepare(`UPDATE messages SET first_viewed_at=?, delete_at=? WHERE order_id=?`).bind(viewed, viewed + 30 * DAY, id).run();
    const [c] = await cards(1);
    await linkCard(env.DB, { orderId: id, card: c!.url }, ctx);
    const m = await env.DB.prepare(`SELECT delete_at FROM messages WHERE order_id=?`).bind(id).first<{ delete_at: number }>();
    expect(m!.delete_at).toBe(viewed + 30 * DAY);
  });

  it("today's list puts unlinked orders first", async () => {
    const a = await order({ shipDate: "2027-03-03" });
    await order({ shipDate: "2027-03-03" });
    const [c] = await cards(1);
    await linkCard(env.DB, { orderId: a, card: c!.url }, ctx);
    const list = await packList(env.DB, "2027-03-03");
    expect(list.map((o) => !!o.card_code)).toEqual([false, true]);
  });
});

describe("pack HTTP", () => {
  const devEnv = { ...env, ENVIRONMENT: "development", DEV_STAFF_EMAIL: "packer@test" } as Env;
  const ORIGIN = "https://msg.test";
  const post = (path: string, body: object, origin: string | null = ORIGIN) =>
    app.request(`${ORIGIN}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify(body) }, devEnv);

  it("needs login and same-origin", async () => {
    expect((await app.request(`${ORIGIN}/api/admin/pack/list`, {}, env)).status).toBe(503);
    expect((await post("/api/admin/pack/lookup", { tracking: "1" }, "https://evil.example")).status).toBe(403);
  });

  it("scan page loads the scanner script", async () => {
    const html = await (await app.request(`${ORIGIN}/admin/pack`, {}, devEnv)).text();
    expect(html).toContain("/assets/pack.js");
    expect(html).toContain("송장");
  });

  it("lookup → link → list shows it connected", async () => {
    const id = await order({ tracking: "700011112222", shipDate: "2027-04-04" });
    const [c] = await cards(1);
    const look = await (await post("/api/admin/pack/lookup", { tracking: "700011112222" })).json<any>();
    expect(look.order).toMatchObject({ id, trackingLast4: "2222", cardCode: null });
    const res = await post("/api/admin/pack/link", { orderId: id, card: c!.url });
    expect(res.status).toBe(200);
    const list = await (await app.request(`${ORIGIN}/api/admin/pack/list?date=2027-04-04`, {}, devEnv)).json<any>();
    expect(list).toMatchObject({ total: 1, linked: 1, orders: [{ id, cardCode: c!.short_code }] });
    expect((await post("/api/admin/pack/lookup", { tracking: "123123123123" })).status).toBe(404);
  });

  it("처음 보는 송장: 후보 주문을 돌려주고, 받는 분을 고르면 송장번호를 붙인 뒤 카드까지 연결됩니다", async () => {
    // 포장 시점엔 카페24에 송장번호가 없어 주문에 송장이 없습니다.
    const made = await createOrder(
      env.DB,
      { orderNo: `P-${++seq}`, recipientName: "김철수", buyerPhone: "01012345678", recipientPhone: "010-7280-1111", recipientAddress: "경기 용인시 수지구 죽전동 1003-8 206동 608호" },
      { staff: "s", dataKey: env.DATA_KEY },
    );
    if (!made.ok) throw new Error(made.error);
    const id = made.orderId;
    const look = await post("/api/admin/pack/lookup", { tracking: "458-0014-6512" });
    expect(look.status).toBe(404);
    const body = await look.json<any>();
    expect(body.code).toBe("unknown_tracking");
    expect(body.candidates.map((x: any) => x.id)).toContain(id);
    // 송장처럼 가린 이름과 단서(전화 가운데·동네)를 보여 줍니다. 전화 뒷자리·상세 주소는 내보내지 않습니다.
    const mine = body.candidates.find((x: any) => x.id === id);
    expect(mine).toMatchObject({ recipientName: "김*수", hint: "010-7280 · 수지구 죽전동 206동" });
    expect(JSON.stringify(body)).not.toContain("1111");
    expect(JSON.stringify(body)).not.toContain("608호");

    const att = await post("/api/admin/pack/attach", { orderId: id, tracking: "A45800146512A" });
    expect(att.status).toBe(200);
    expect((await att.json<any>()).order).toMatchObject({ id, trackingLast4: "6512", cardCode: null });
    // 이제 같은 송장을 찍으면 바로 그 주문이 나옵니다.
    expect((await (await post("/api/admin/pack/lookup", { tracking: "45800146512" })).json<any>()).order.id).toBe(id);

    // 같은 송장을 다른 주문에 붙이려 하면 막습니다.
    const id2 = await order();
    const dup = await post("/api/admin/pack/attach", { orderId: id2, tracking: "45800146512" });
    expect(dup.status).toBe(409);
    expect((await dup.json<any>()).code).toBe("in_use");

    // 다른 기기가 그 사이 이 주문에 다른 송장을 붙였으면, 앞서 찍은 송장으로는 카드를 연결하지 않습니다.
    expect((await post("/api/admin/pack/attach", { orderId: id, tracking: "45800146599" })).status).toBe(200);
    const [stale] = await cards(1);
    const staleLink = await post("/api/admin/pack/link", { orderId: id, card: stale!.url, tracking: "45800146512" });
    expect(staleLink.status).toBe(409);
    expect((await staleLink.json<any>()).code).toBe("tracking_changed");

    // 카드까지 연결된(출고된) 주문은 후보에서 빠지고, 송장을 바꿀 수 없습니다.
    const [c] = await cards(1);
    expect((await post("/api/admin/pack/link", { orderId: id, card: c!.url, tracking: "458-0014-6599" })).status).toBe(200);
    const again = await (await post("/api/admin/pack/lookup", { tracking: "999900001111" })).json<any>();
    expect((again.candidates ?? []).map((x: any) => x.id)).not.toContain(id);
    const late = await post("/api/admin/pack/attach", { orderId: id, tracking: "999900001111" });
    expect(late.status).toBe(409);
    expect((await late.json<any>()).code).toBe("done");
  });
});
