import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import type { Env } from "../src/env";
import { createOrder } from "../src/db/orders";
import { createBatch } from "../src/db/cards";

const BASE = "https://msg.test";
const DAY = 86400_000;
let testEnv: Env;

beforeAll(async () => {
  const kp = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign"],
  )) as CryptoKeyPair;
  testEnv = { ...env, STREAM_SIGNING_KEY_ID: "key1", STREAM_SIGNING_JWK: btoa(JSON.stringify(await crypto.subtle.exportKey("jwk", kp.privateKey))) } as Env;
});
afterEach(() => vi.restoreAllMocks());

async function req(path: string, init?: RequestInit) {
  const ctx = createExecutionContext();
  const res = await app.fetch(new Request(BASE + path, init), testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
const open = (qr: string, body: object = {}, headers: Record<string, string> = {}) =>
  req(`/api/c/${qr}/open`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

let seq = 0;
/** 카드 1장 + (선택) 주문 연결 + (선택) 음성 업로드 */
async function setup(opts: { link?: boolean; upload?: boolean; pin?: string; shippedAt?: number } = {}) {
  const batch = await createBatch(env.DB, 1, { staff: "s" });
  const card = (await env.DB.prepare(`SELECT id, qr_token FROM cards WHERE batch_id=?`).bind(batch).first<{ id: string; qr_token: string }>())!;
  if (!opts.link) return { qr: card.qr_token };
  const o = await createOrder(env.DB, { orderNo: `R-${++seq}`, recipientName: "김받는", buyerPhone: "01012345678" }, { staff: "s", dataKey: env.DATA_KEY });
  if (!o.ok) throw new Error();
  const shipped = opts.shippedAt ?? Date.now();
  await env.DB.batch([
    env.DB.prepare(`UPDATE cards SET status='linked', order_id=?, linked_at=? WHERE id=?`).bind(o.orderId, shipped, card.id),
    env.DB.prepare(`UPDATE orders SET shipped_at=? WHERE id=?`).bind(shipped, o.orderId),
  ]);
  await req(`/api/u/${o.uploadToken}/details`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ senderName: "이보냄", recipientLabel: "엄마", text: "사랑해요", pin: opts.pin, consents: { collect: true, overseas: true, responsibility: true } }),
  });
  if (opts.upload) {
    await req(`/api/u/${o.uploadToken}/audio`, { method: "PUT", headers: { "Content-Type": "audio/mp4", "Content-Length": "100" }, body: new Uint8Array(100) });
  }
  return { qr: card.qr_token, orderId: o.orderId, uploadToken: o.uploadToken };
}

describe("recipient page states", () => {
  it("unknown card", async () => {
    const res = await req("/c/AAAAAAAAAAAAAAAAAAAAAA");
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("카드를 확인해 주세요");
  });

  it("new cards open at the short QR address /<12자 토큰> too", async () => {
    const { qr } = await setup();
    expect(qr).toMatch(/^[0-9A-Z]{12}$/);
    const html = await (await req(`/${qr}`)).text();
    expect(html).toContain("아직 메시지가 연결되지 않은 카드예요");
    expect((await req(`/${qr.toLowerCase()}`)).status).toBe(404);
  });

  it("card not yet linked shows nothing personal", async () => {
    const { qr } = await setup();
    const html = await (await req(`/c/${qr}`)).text();
    expect(html).toContain("아직 메시지가 연결되지 않은 카드예요");
    expect((await open(qr)).status).toBe(409);
  });

  it("linked but not uploaded: '메시지를 준비 중', and it is not counted as viewed", async () => {
    const { qr, orderId } = await setup({ link: true });
    const html = await (await req(`/c/${qr}`)).text();
    expect(html).toContain("메시지를 준비 중이에요");
    expect(html).toContain("이보냄님이 준비하고 있어요");
    expect(await (await open(qr)).json()).toEqual({ state: "preparing" });
    const m = await env.DB.prepare(`SELECT first_viewed_at FROM messages WHERE order_id=?`).bind(orderId).first();
    expect(m).toEqual({ first_viewed_at: null });
  });

  it("voided (replaced) card", async () => {
    const { qr } = await setup({ link: true, upload: true });
    await env.DB.prepare(`UPDATE cards SET status='void', voided_at=? WHERE qr_token=?`).bind(Date.now(), qr).run();
    expect(await (await req(`/c/${qr}`)).text()).toContain("이 카드는 더 이상 쓰지 않아요");
    expect((await open(qr)).status).toBe(409);
  });

  it("hidden and expired messages", async () => {
    const a = await setup({ link: true, upload: true });
    await env.DB.prepare(`UPDATE messages SET status='hidden' WHERE order_id=?`).bind(a.orderId).run();
    expect(await (await req(`/c/${a.qr}`)).text()).toContain("볼 수 없는 메시지예요");
    const b = await setup({ link: true, upload: true });
    await env.DB.prepare(`UPDATE messages SET deleted_at=? WHERE order_id=?`).bind(Date.now(), b.orderId).run();
    expect(await (await req(`/c/${b.qr}`)).text()).toContain("보관 기간이 끝난 메시지예요");
  });
});

describe("past the deletion date", () => {
  it("is treated as expired even before the cleanup job runs, and is not extended by a first view", async () => {
    const { qr, orderId, uploadToken } = await setup({ link: true, upload: true });
    const past = Date.now() - 1000;
    await env.DB.prepare(`UPDATE messages SET delete_at=? WHERE order_id=?`).bind(past, orderId).run();
    expect(await (await req(`/c/${qr}`)).text()).toContain("보관 기간이 끝난 메시지예요");
    expect(await (await open(qr)).json()).toEqual({ state: "expired" });
    expect((await req(`/api/c/${qr}/download`)).status).toBe(404);
    expect((await req(`/api/u/${uploadToken}/preview`)).status).toBe(410);
    expect((await req(`/api/u/${uploadToken}/download`)).status).toBe(410);
    const m = await env.DB.prepare(`SELECT first_viewed_at, delete_at FROM messages WHERE order_id=?`).bind(orderId).first();
    expect(m).toEqual({ first_viewed_at: null, delete_at: past });
  });
});

describe("playing a message", () => {
  it("page GET alone (e.g. a link preview bot) does not count as viewed; opening does, and sets deletion to +30 days", async () => {
    const { qr, orderId } = await setup({ link: true, upload: true });
    const html = await (await req(`/c/${qr}`)).text();
    expect(html).toContain("이보냄님이 보낸 메시지");
    expect(html).toContain("/assets/view.js");
    let m = await env.DB.prepare(`SELECT first_viewed_at FROM messages WHERE order_id=?`).bind(orderId).first<any>();
    expect(m.first_viewed_at).toBeNull();

    const before = Date.now();
    const res = await open(qr);
    expect(res.status).toBe(200);
    const body = await res.json<any>();
    expect(body).toMatchObject({ senderName: "이보냄", recipientLabel: "엄마", text: "사랑해요", playback: { kind: "audio" }, unlock: null });
    expect(body.playback.src).toMatch(/^\/media\/a\/[\w-]+\?exp=\d+&sig=/);
    m = await env.DB.prepare(`SELECT first_viewed_at, delete_at FROM messages WHERE order_id=?`).bind(orderId).first<any>();
    expect(m.first_viewed_at).toBeGreaterThanOrEqual(before);
    expect(m.delete_at).toBe(m.first_viewed_at + 30 * DAY);

    // 두 번째로 열어도 첫 재생 시각은 그대로
    await open(qr);
    const again = await env.DB.prepare(`SELECT first_viewed_at FROM messages WHERE order_id=?`).bind(orderId).first<any>();
    expect(again.first_viewed_at).toBe(m.first_viewed_at);
  });

  it("after the first view the sender can no longer replace it", async () => {
    const { qr, uploadToken } = await setup({ link: true, upload: true });
    await open(qr);
    const r = await req(`/api/u/${uploadToken}/audio`, { method: "PUT", headers: { "Content-Type": "audio/mp4", "Content-Length": "10" }, body: new Uint8Array(10) });
    expect(r.status).toBe(409);
  });

  it("a replacement that lands between reading the card and the first view is not locked in unseen", async () => {
    const { qr, orderId, uploadToken } = await setup({ link: true, upload: true });
    const { findCard, markFirstView } = await import("../src/db/recipient");
    const { loadConfig } = await import("../src/config");
    const stale = (await findCard(env.DB, qr))!;
    await req(`/api/u/${uploadToken}/audio`, { method: "PUT", headers: { "Content-Type": "audio/mp4", "Content-Length": "100" }, body: new Uint8Array(100) });
    expect(await markFirstView(env.DB, stale, loadConfig(env))).toBe(false);
    const before = await env.DB.prepare(`SELECT first_viewed_at, current_media_id FROM messages WHERE order_id=?`).bind(orderId).first<{ first_viewed_at: number | null; current_media_id: string }>();
    expect(before!.first_viewed_at).toBeNull();
    // 실제 열기는 최신 파일로 확정하고 그 파일에 서명
    const res = await (await open(qr)).json<{ playback: { src: string } }>();
    expect(res.playback.src).toContain(before!.current_media_id);
    const after = await env.DB.prepare(`SELECT first_viewed_at, current_media_id FROM messages WHERE order_id=?`).bind(orderId).first<{ first_viewed_at: number | null; current_media_id: string }>();
    expect(after!.first_viewed_at).not.toBeNull();
    expect(after!.current_media_id).toBe(before!.current_media_id);
  });

  it("video playback is a signed Stream iframe", async () => {
    const { qr, orderId } = await setup({ link: true });
    const msg = (await env.DB.prepare(`SELECT id FROM messages WHERE order_id=?`).bind(orderId).first<{ id: string }>())!;
    await env.DB.prepare(`INSERT INTO media (id, message_id, kind, stream_uid, status, created_at) VALUES ('vid-r1', ?, 'video', 'ffffffffffffffffffffffffffffffff', 'ready', ?)`)
      .bind(msg.id, Date.now())
      .run();
    await env.DB.prepare(`UPDATE messages SET current_media_id='vid-r1', status='ready' WHERE id=?`).bind(msg.id).run();
    // 크기를 모르는 영상은 Stream에 한 번 물어 저장하고, 재생 칸 모양용으로 돌려줍니다(세로 영상).
    const original = globalThis.fetch;
    let asked = 0;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const r = new Request(input, init);
      if (!r.url.startsWith("https://api.cloudflare.com/")) return original(input, init);
      asked++;
      return Response.json({ result: { readyToStream: true, status: { state: "ready" }, duration: 9, input: { width: 1080, height: 1920 } } });
    });
    const body = await (await open(qr)).json<any>();
    expect(body.playback.iframe).toMatch(/^https:\/\/customer-testcode\.cloudflarestream\.com\/[\w-]+\.[\w-]+\.[\w-]+\/iframe$/);
    expect(body.playback.iframe).not.toContain("ffffffff");
    expect(body.playback).toMatchObject({ width: 1080, height: 1920 });
    const again = await (await open(qr)).json<any>();
    expect(again.playback).toMatchObject({ width: 1080, height: 1920 });
    expect(asked).toBe(1);
    spy.mockRestore();
  });
});

describe("PIN", () => {
  it("hides personal text until the right PIN, then remembers via an unlock token", async () => {
    const { qr, orderId } = await setup({ link: true, upload: true, pin: "2468" });
    const html = await (await req(`/c/${qr}`)).text();
    expect(html).not.toContain("이보냄");
    expect(html).not.toContain("사랑해요");

    expect(await (await open(qr)).json()).toEqual({ needPin: true });
    const wrong = await open(qr, { pin: "1111" });
    expect(wrong.status).toBe(401);
    expect((await wrong.json<any>()).error).toContain("4번 남음");
    const m0 = await env.DB.prepare(`SELECT first_viewed_at FROM messages WHERE order_id=?`).bind(orderId).first<any>();
    expect(m0.first_viewed_at).toBeNull();

    const ok = await (await open(qr, { pin: "2468" })).json<any>();
    expect(ok.senderName).toBe("이보냄");
    expect(ok.unlock).toMatch(/^\d+\.[\w-]+$/);
    const again = await open(qr, {}, { "X-Unlock": ok.unlock });
    expect(again.status).toBe(200);
    expect((await open(qr, {}, { "X-Unlock": "123.bad" })).status).toBe(401);
  });

  it("asks only once per phone: the unlock token lasts the whole retention and is bound to the message and PIN", async () => {
    const { qr, orderId } = await setup({ link: true, upload: true, pin: "2468" });
    const ok = await (await open(qr, { pin: "2468" })).json<any>();
    const exp = Number(ok.unlock.split(".")[0]);
    expect(exp * 1000).toBeGreaterThan(Date.now() + 90 * 86400_000);
    // 여러 번 다시 열어도 비밀번호 없이 열림
    for (let i = 0; i < 3; i++) expect((await open(qr, {}, { "X-Unlock": ok.unlock })).status).toBe(200);
    // 다른 메시지의 카드에는 통하지 않음
    const other = await setup({ link: true, upload: true, pin: "1357" });
    expect((await open(other.qr, {}, { "X-Unlock": ok.unlock })).status).toBe(401);
    // 비밀번호가 바뀌면 이전 토큰은 무효
    const other2 = await setup({ link: true, upload: true, pin: "1357" });
    const orig = await env.DB.prepare(`SELECT pin_hash FROM messages WHERE order_id=?`).bind(orderId).first<{ pin_hash: string }>();
    const h = await env.DB.prepare(`SELECT pin_hash FROM messages WHERE order_id=?`).bind(other2.orderId).first<{ pin_hash: string }>();
    await env.DB.prepare(`UPDATE messages SET pin_hash=? WHERE order_id=?`).bind(h!.pin_hash, orderId).run();
    expect((await open(qr, {}, { "X-Unlock": ok.unlock })).status).toBe(401);
    // 메시지가 만료되면 토큰이 있어도 열리지 않음
    await env.DB.prepare(`UPDATE messages SET pin_hash=? WHERE order_id=?`).bind(orig!.pin_hash, orderId).run();
    expect((await open(qr, {}, { "X-Unlock": ok.unlock })).status).toBe(200);
    await env.DB.prepare(`UPDATE messages SET delete_at=? WHERE order_id=?`).bind(Date.now() - 1, orderId).run();
    expect((await open(qr, {}, { "X-Unlock": ok.unlock })).status).toBe(409);
  });

  it("locks for 10 minutes after 5 wrong tries, even with the right PIN", async () => {
    const { qr } = await setup({ link: true, upload: true, pin: "2468" });
    for (let i = 0; i < 4; i++) expect((await open(qr, { pin: "0000" })).status).toBe(401);
    expect((await open(qr, { pin: "0000" })).status).toBe(429);
    const locked = await open(qr, { pin: "2468" });
    expect(locked.status).toBe(429);
    expect((await locked.json<any>()).error).toContain("잠");
  });

  it("the lock expires", async () => {
    const { qr, orderId } = await setup({ link: true, upload: true, pin: "2468" });
    for (let i = 0; i < 5; i++) await open(qr, { pin: "0000" });
    await env.DB.prepare(`UPDATE messages SET pin_locked_until=? WHERE order_id=?`).bind(Date.now() - 1, orderId).run();
    expect((await open(qr, { pin: "2468" })).status).toBe(200);
  });

  it("parallel guesses cannot exceed 5 checks per lock window", async () => {
    const { qr, orderId } = await setup({ link: true, upload: true, pin: "2468" });
    const guesses = Array.from({ length: 20 }, (_, i) => String(1000 + i));
    const results = await Promise.all(guesses.map((pin) => open(qr, { pin })));
    expect(results.filter((r) => r.status === 401).length).toBeLessThanOrEqual(4);
    const msg = (await env.DB.prepare(`SELECT id, pin_locked_until FROM messages WHERE order_id=?`).bind(orderId).first<{ id: string; pin_locked_until: number }>())!;
    const ev = await env.DB.prepare(`SELECT COUNT(*) n FROM events WHERE message_id=? AND type='pin.failed'`).bind(msg.id).first<{ n: number }>();
    expect(ev!.n).toBe(5);
    expect(msg.pin_locked_until).toBeGreaterThan(Date.now());
    expect((await open(qr, { pin: "2468" })).status).toBe(429);
  });

  it("download also needs the unlock token", async () => {
    const { qr } = await setup({ link: true, upload: true, pin: "2468" });
    expect((await req(`/api/c/${qr}/download`)).status).toBe(401);
    const ok = await (await open(qr, { pin: "2468" })).json<any>();
    const dl = await req(`/api/c/${qr}/download`, { headers: { "X-Unlock": ok.unlock } });
    expect(await dl.json()).toMatchObject({ ready: true, url: expect.stringContaining("&dl=1") });
  });
});

describe("download", () => {
  it("audio downloads as an attachment", async () => {
    const { qr } = await setup({ link: true, upload: true });
    const d = await (await req(`/api/c/${qr}/download`)).json<any>();
    const file = await req(d.url);
    expect(file.status).toBe(200);
    expect(file.headers.get("Content-Disposition")).toContain('attachment; filename="blueclova-message.m4a"');
  });

  it("video: asks Stream to build the MP4, reports progress, then returns a signed downloadable link", async () => {
    const { qr, orderId } = await setup({ link: true });
    const msg = (await env.DB.prepare(`SELECT id FROM messages WHERE order_id=?`).bind(orderId).first<{ id: string }>())!;
    await env.DB.prepare(`INSERT INTO media (id, message_id, kind, stream_uid, status, created_at) VALUES ('vid-d1', ?, 'video', 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', 'ready', ?)`)
      .bind(msg.id, Date.now())
      .run();
    await env.DB.prepare(`UPDATE messages SET current_media_id='vid-d1', status='ready' WHERE id=?`).bind(msg.id).run();

    let dl: { status: string; percentComplete: number } | null = null;
    const posts: string[] = [];
    const original = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const r = new Request(input, init);
      if (!r.url.includes("/downloads")) return original(input, init);
      if (r.method === "POST") {
        posts.push(r.url);
        dl = { status: "inprogress", percentComplete: 10 };
      }
      return Response.json({ result: dl ? { default: dl } : {} });
    });

    expect(await (await req(`/api/c/${qr}/download`)).json()).toEqual({ ready: false, percent: 10, error: false });
    expect(posts).toHaveLength(1);
    dl = { status: "ready", percentComplete: 100 };
    const ready = await (await req(`/api/c/${qr}/download`)).json<any>();
    expect(posts).toHaveLength(1);
    expect(ready.url).toMatch(/^https:\/\/customer-testcode\.cloudflarestream\.com\/[\w.-]+\/downloads\/default\.mp4$/);
    const payload = JSON.parse(atob(ready.url.split("/")[3].split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    expect(payload).toMatchObject({ sub: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", downloadable: true });
  });
});

describe("save file (same origin, for iPhone share)", () => {
  it("audio: /file streams the R2 object as an attachment", async () => {
    const { qr } = await setup({ link: true, upload: true });
    const res = await req(`/api/c/${qr}/file`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toContain("attachment");
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it("video: 409 while the MP4 is being made, then proxies the Stream MP4", async () => {
    const { qr, orderId } = await setup({ link: true });
    const msg = (await env.DB.prepare(`SELECT id FROM messages WHERE order_id=?`).bind(orderId).first<{ id: string }>())!;
    await env.DB.prepare(`INSERT INTO media (id, message_id, kind, stream_uid, status, created_at) VALUES ('vid-f1', ?, 'video', '1234567890abcdef1234567890abcdef', 'ready', ?)`)
      .bind(msg.id, Date.now())
      .run();
    await env.DB.prepare(`UPDATE messages SET current_media_id='vid-f1', status='ready' WHERE id=?`).bind(msg.id).run();
    let dl: { status: string; percentComplete: number } = { status: "inprogress", percentComplete: 30 };
    const original = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const r = new Request(input, init);
      if (r.url.endsWith("/downloads/default.mp4")) return new Response(new Uint8Array([1, 2, 3, 4]), { headers: { "Content-Type": "video/mp4", "Content-Length": "4" } });
      if (!r.url.includes("/downloads")) return original(input, init);
      return Response.json({ result: { default: dl } });
    });
    const wait = await req(`/api/c/${qr}/file`);
    expect(wait.status).toBe(409);
    expect(await wait.json()).toEqual({ ready: false, percent: 30, error: false });
    dl = { status: "ready", percentComplete: 100 };
    const res = await req(`/api/c/${qr}/file`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("video/mp4");
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="flower-message-\d{8}\.mp4"; filename\*=UTF-8''.+%EB%A9%94%EC%8B%9C%EC%A7%80_\d{8}\.mp4$/);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it("locked message: /file needs the unlock token", async () => {
    const { qr } = await setup({ link: true, upload: true, pin: "2468" });
    expect((await req(`/api/c/${qr}/file`)).status).toBe(401);
  });
});
