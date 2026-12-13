import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import type { Env } from "../src/env";
import { createOrder } from "../src/db/orders";
import { verifyPin } from "../src/lib/hash";

const BASE = "https://msg.test";
let testEnv: Env;
const ALL_CONSENTS = { collect: true, overseas: true, responsibility: true };

beforeAll(async () => {
  const kp = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  testEnv = { ...env, STREAM_SIGNING_KEY_ID: "key1", STREAM_SIGNING_JWK: btoa(JSON.stringify(jwk)) } as Env;
});

afterEach(() => vi.restoreAllMocks());

async function req(path: string, init?: RequestInit) {
  const ctx = createExecutionContext();
  const res = await app.fetch(new Request(BASE + path, init), testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

async function newOrder(orderNo: string) {
  const r = await createOrder(env.DB, { orderNo, recipientName: "김받는", buyerPhone: "01012345678" }, { staff: "s", dataKey: env.DATA_KEY });
  if (!r.ok) throw new Error(r.error);
  return r;
}

async function consent(token: string, extra: Record<string, unknown> = {}) {
  return req(`/api/u/${token}/details`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ senderName: "이보냄", recipientLabel: "엄마", text: "사랑해요", consents: ALL_CONSENTS, ...extra }),
  });
}

/** Stream API 흉내: 업로드 주소 발급, 영상 조회, 삭제 */
function mockStream(videos: Record<string, { state: string; ready: boolean; duration?: number }>) {
  const calls: { method: string; url: string; headers: Headers }[] = [];
  const original = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = new Request(input, init);
    if (!r.url.startsWith("https://api.cloudflare.com/")) return original(input, init);
    calls.push({ method: r.method, url: r.url, headers: r.headers });
    if (r.method === "POST" && r.url.includes("direct_user=true")) {
      const uid = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
      videos[uid] ??= { state: "pendingupload", ready: false };
      return new Response(null, { status: 201, headers: { Location: `https://upload.videodelivery.net/tus/${uid}?tusv2=true`, "stream-media-id": uid } });
    }
    const uid = r.url.split("/stream/")[1]!;
    if (r.method === "DELETE") return new Response(null, { status: 200 });
    const v = videos[uid];
    if (!v) return new Response("{}", { status: 404 });
    return Response.json({ result: { readyToStream: v.ready, status: { state: v.state }, duration: v.duration ?? 12.5, size: 1000 } });
  });
  return calls;
}

describe("sender page", () => {
  it("unknown token shows a friendly 404", async () => {
    const res = await req("/u/AAAAAAAAAAAAAAAAAAAAAA");
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("링크를 확인해 주세요");
  });

  it("valid token shows the recipient name and loads the upload script", async () => {
    const o = await newOrder("S-1");
    const html = await (await req(`/u/${o.uploadToken}`)).text();
    expect(html).toContain("김받는님께 보낼 메시지");
    expect(html).toContain("/assets/upload.js");
  });
});

describe("details and consent", () => {
  it("requires every consent and a sender name", async () => {
    const o = await newOrder("S-2");
    const noConsent = await req(`/api/u/${o.uploadToken}/details`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ senderName: "a", consents: { collect: true } }),
    });
    expect(noConsent.status).toBe(400);
    expect((await consent(o.uploadToken, { senderName: "  " })).status).toBe(400);
    const ok = await consent(o.uploadToken);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ consented: true, senderName: "이보냄", hasPin: false, locked: null });
  });

  it("stores an optional PIN as a hash, and can turn it off", async () => {
    const o = await newOrder("S-3");
    expect((await consent(o.uploadToken, { pin: "12a4" })).status).toBe(400);
    expect(await (await consent(o.uploadToken, { pin: "4321" })).json()).toMatchObject({ hasPin: true });
    const row = await env.DB.prepare(`SELECT pin_hash FROM messages WHERE order_id=?`).bind(o.orderId).first<{ pin_hash: string }>();
    expect(row!.pin_hash).not.toContain("4321");
    expect(await verifyPin("4321", row!.pin_hash)).toBe(true);
    expect(await (await consent(o.uploadToken)).json()).toMatchObject({ hasPin: true }); // 안 보내면 그대로
    expect(await (await consent(o.uploadToken, { pin: "" })).json()).toMatchObject({ hasPin: false });
  });
});

describe("video upload via Stream", () => {
  it("refuses upload before consent", async () => {
    const o = await newOrder("S-4");
    const res = await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "1000" } });
    expect(res.status).toBe(409);
  });

  it("issues a signed-only, length-limited tus URL and becomes playable when Stream is ready", async () => {
    const videos: Record<string, { state: string; ready: boolean }> = {};
    const calls = mockStream(videos);
    const o = await newOrder("S-5");
    await consent(o.uploadToken);

    expect((await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": String(3 * 1024 ** 3) } })).status).toBe(413);

    const res = await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "5000000" } });
    expect(res.status).toBe(201);
    expect(res.headers.get("Location")).toMatch(/^https:\/\/upload\.videodelivery\.net\/tus\//);
    const meta = calls[0]!.headers.get("Upload-Metadata")!;
    expect(meta).toContain(`maxDurationSeconds ${btoa("300")}`);
    expect(meta).toContain("requiresignedurls");

    let state = await (await req(`/api/u/${o.uploadToken}`)).json<any>();
    expect(state).toMatchObject({ current: null, pending: { kind: "video" } });

    const uid = Object.keys(videos)[0]!;
    videos[uid] = { state: "ready", ready: true };
    state = await (await req(`/api/u/${o.uploadToken}`)).json<any>();
    expect(state).toMatchObject({ current: { kind: "video", durationS: 12.5 }, pending: null });

    const preview = await (await req(`/api/u/${o.uploadToken}/preview`)).json<any>();
    expect(preview.kind).toBe("video");
    expect(preview.iframe).toMatch(/^https:\/\/customer-testcode\.cloudflarestream\.com\/[\w-]+\.[\w-]+\.[\w-]+\/iframe$/);
    expect(preview.iframe).not.toContain(uid); // 영상 ID는 서명 토큰 안에만
    const payload = JSON.parse(atob(preview.iframe.split("/")[3].split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    expect(payload).toMatchObject({ sub: uid, kid: "key1" });
  });

  it("예비 경로: 서명된 주소로만 Stream 업로드 주소에 HEAD/PATCH를 전달합니다", async () => {
    const videos: Record<string, { state: string; ready: boolean }> = {};
    mockStream(videos);
    const forwarded: { method: string; url: string; offset: string | null; size: number }[] = [];
    const original = globalThis.fetch;
    const spy = vi.spyOn(globalThis, "fetch");
    const prev = spy.getMockImplementation()!;
    spy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const r = new Request(input, init);
      if (r.url.startsWith("https://upload.videodelivery.net/")) {
        const size = r.method === "PATCH" ? (await r.arrayBuffer()).byteLength : 0;
        forwarded.push({ method: r.method, url: r.url, offset: r.headers.get("Upload-Offset"), size });
        if (r.method === "HEAD") return new Response(null, { status: 200, headers: { "Upload-Offset": "0", "Upload-Length": "5000000", "Tus-Resumable": "1.0.0" } });
        return new Response(null, { status: 204, headers: { "Upload-Offset": String(Number(r.headers.get("Upload-Offset")) + size), "Tus-Resumable": "1.0.0" } });
      }
      return prev(input, init);
    });
    void original;
    const o = await newOrder("S-PX");
    await consent(o.uploadToken);
    const res = await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "5000000" } });
    const direct = res.headers.get("Location")!;
    const proxy = res.headers.get("X-Proxy-Location")!;
    expect(proxy).toMatch(new RegExp(`^/api/u/${o.uploadToken}/tus-proxy/[0-9a-f-]{36}\\?u=`));

    const head = await req(proxy, { method: "HEAD", headers: { "Tus-Resumable": "1.0.0" } });
    expect(head.status).toBe(200);
    expect(head.headers.get("Upload-Offset")).toBe("0");
    const chunk = new Uint8Array(1234);
    const patch = await req(proxy, {
      method: "PATCH",
      headers: { "Tus-Resumable": "1.0.0", "Upload-Offset": "0", "Content-Type": "application/offset+octet-stream", Origin: BASE },
      body: chunk,
    });
    expect(patch.status).toBe(204);
    expect(patch.headers.get("Upload-Offset")).toBe("1234");
    expect(forwarded.map((f) => [f.method, f.url, f.size])).toEqual([
      ["HEAD", direct, 0],
      ["PATCH", direct, 1234],
    ]);

    // 주소를 바꾸거나 서명이 틀리면 거절, 다른 곳으로는 보내지 않습니다.
    const other = proxy.replace(/u=[^&]+/, `u=${encodeURIComponent("https://evil.example/tus/x")}`);
    expect((await req(other, { method: "HEAD" })).status).toBe(403);
    expect((await req(proxy.replace(/sig=.{4}/, "sig=AAAA"), { method: "HEAD" })).status).toBe(403);
    // 새 업로드로 바뀌면 이전 자리는 410
    await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "5000000" } });
    expect((await req(proxy, { method: "HEAD" })).status).toBe(410);
    expect(forwarded).toHaveLength(2);
  });

  it("끝까지 못 올라간 시도는 다시 올리기 횟수에 세지 않습니다(전체 30번까지)", async () => {
    mockStream({});
    const o = await newOrder("S-LIM");
    await consent(o.uploadToken);
    const msgId = (await env.DB.prepare(`SELECT m.id FROM messages m WHERE m.order_id = ?`).bind(o.orderId).first<{ id: string }>())!.id;
    const insert = (i: number, status: string) =>
      env.DB.prepare(`INSERT INTO media (id, message_id, kind, stream_uid, status, created_at) VALUES (?, ?, 'video', ?, ?, ?)`)
        .bind(`lim-${i}`, msgId, i.toString(16).padStart(32, "0"), status, i)
        .run();
    // 실패 시도 12번(정리 작업이 지운 것 포함: deleted인데 ready_at 없음)
    for (let i = 1; i <= 6; i++) await insert(i, "failed");
    for (let i = 7; i <= 12; i++) await insert(i, "deleted");
    const ok = await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "1000" } });
    expect(ok.status).toBe(201);
    for (let i = 13; i <= 40; i++) await insert(i, "failed");
    const capped = await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "1000" } });
    expect(capped.status).toBe(409);
  });

  it("끝까지 올라간 업로드는 나중에 지워져도 10번 횟수에 셉니다", async () => {
    mockStream({});
    const o = await newOrder("S-LIM2");
    await consent(o.uploadToken);
    const msgId = (await env.DB.prepare(`SELECT m.id FROM messages m WHERE m.order_id = ?`).bind(o.orderId).first<{ id: string }>())!.id;
    for (let i = 1; i <= 10; i++) {
      await env.DB.prepare(`INSERT INTO media (id, message_id, kind, stream_uid, status, created_at, ready_at) VALUES (?, ?, 'video', ?, 'deleted', ?, ?)`)
        .bind(`rdy-${i}`, msgId, (1000 + i).toString(16).padStart(32, "0"), i, i)
        .run();
    }
    const res = await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "1000" } });
    expect(res.status).toBe(409);
  });

  it("re-upload replaces the old video and deletes it from Stream", async () => {
    const videos: Record<string, { state: string; ready: boolean }> = {};
    const calls = mockStream(videos);
    const o = await newOrder("S-6");
    await consent(o.uploadToken);
    await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "100" } });
    const first = Object.keys(videos)[0]!;
    videos[first] = { state: "ready", ready: true };
    await req(`/api/u/${o.uploadToken}`);
    await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "100" } });
    const second = Object.keys(videos).find((k) => k !== first)!;
    // 새 영상 변환 중에는 이전 영상이 그대로 현재 메시지
    expect(await (await req(`/api/u/${o.uploadToken}`)).json()).toMatchObject({ current: { kind: "video" }, pending: { kind: "video" } });
    videos[second] = { state: "ready", ready: true };
    await req(`/api/u/${o.uploadToken}`);
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith(first))).toBe(true);
    const rows = await env.DB.prepare(`SELECT m.stream_uid, m.status FROM media m JOIN messages g ON g.id=m.message_id WHERE g.order_id=? ORDER BY m.created_at`).bind(o.orderId).all();
    expect(rows.results).toEqual([
      { stream_uid: first, status: "deleted" },
      { stream_uid: second, status: "ready" },
    ]);
  });

  it("Stream error marks the upload failed and lets the sender try again", async () => {
    const videos: Record<string, { state: string; ready: boolean }> = {};
    mockStream(videos);
    const o = await newOrder("S-7");
    await consent(o.uploadToken);
    await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "100" } });
    videos[Object.keys(videos)[0]!] = { state: "error", ready: false };
    expect(await (await req(`/api/u/${o.uploadToken}`)).json()).toMatchObject({ current: null, pending: null });
    const msg = await env.DB.prepare(`SELECT status FROM messages WHERE order_id=?`).bind(o.orderId).first();
    expect(msg).toEqual({ status: "awaiting_upload" });
  });
});

describe("audio upload via R2", () => {
  it("stores audio, plays only through a short-lived signed URL with range support", async () => {
    const o = await newOrder("S-8");
    await consent(o.uploadToken);
    const bytes = new Uint8Array(4000).map((_, i) => i % 251);
    const put = await req(`/api/u/${o.uploadToken}/audio`, {
      method: "PUT",
      headers: { "Content-Type": "audio/mp4", "Content-Length": String(bytes.length), "X-Duration-Seconds": "42.0" },
      body: bytes,
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ current: { kind: "audio", durationS: 42 } });

    const preview = await (await req(`/api/u/${o.uploadToken}/preview`)).json<any>();
    expect(preview.src).toMatch(/^\/media\/a\/[\w-]+\?exp=\d+&sig=[\w-]+$/);
    const full = await req(preview.src);
    expect(full.status).toBe(200);
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(bytes);
    const part = await req(preview.src, { headers: { Range: "bytes=100-199" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("Content-Range")).toBe("bytes 100-199/4000");
    expect((await part.arrayBuffer()).byteLength).toBe(100);
    expect((await req(preview.src.replace(/sig=.{4}/, "sig=AAAA"))).status).toBe(403);
    expect((await req(preview.src.replace(/exp=\d+/, "exp=1"))).status).toBe(403);
  });

  it("rejects non-audio files and too-long recordings", async () => {
    const o = await newOrder("S-9");
    await consent(o.uploadToken);
    const body = new Uint8Array(10);
    expect((await req(`/api/u/${o.uploadToken}/audio`, { method: "PUT", headers: { "Content-Type": "text/html", "Content-Length": "10" }, body })).status).toBe(415);
    expect(
      (await req(`/api/u/${o.uploadToken}/audio`, { method: "PUT", headers: { "Content-Type": "audio/mp4", "Content-Length": "10", "X-Duration-Seconds": "400" }, body })).status,
    ).toBe(400);
  });
});

describe("locking", () => {
  it("after the recipient opens it, nothing can be changed", async () => {
    const o = await newOrder("S-10");
    await consent(o.uploadToken);
    await env.DB.prepare(`UPDATE messages SET first_viewed_at=? WHERE order_id=?`).bind(Date.now(), o.orderId).run();
    expect((await consent(o.uploadToken)).status).toBe(400);
    expect((await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "100" } })).status).toBe(409);
    expect(await (await req(`/api/u/${o.uploadToken}`)).json()).toMatchObject({ locked: expect.stringContaining("열어 보셔서") });
  });

  it("limits the number of uploads per message", async () => {
    const o = await newOrder("S-11");
    await consent(o.uploadToken);
    const body = new Uint8Array(10);
    for (let i = 0; i < 10; i++) {
      const r = await req(`/api/u/${o.uploadToken}/audio`, { method: "PUT", headers: { "Content-Type": "audio/mp4", "Content-Length": "10" }, body });
      expect(r.status).toBe(200);
    }
    const r = await req(`/api/u/${o.uploadToken}/audio`, { method: "PUT", headers: { "Content-Type": "audio/mp4", "Content-Length": "10" }, body });
    expect(r.status).toBe(409);
  });

  it("a reissued link replaces the old one", async () => {
    const o = await newOrder("S-12");
    const { reissueUploadToken } = await import("../src/db/orders");
    await reissueUploadToken(env.DB, o.orderId, { staff: "s" });
    expect((await req(`/api/u/${o.uploadToken}`)).status).toBe(404);
  });
});

describe("Stream webhook", () => {
  async function sign(body: string, time = Math.floor(Date.now() / 1000)) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("test-webhook-secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${time}.${body}`)));
    return `time=${time},sig1=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  }

  it("rejects bad or old signatures and marks media ready on a good one", async () => {
    const videos: Record<string, { state: string; ready: boolean }> = {};
    mockStream(videos);
    const o = await newOrder("S-13");
    await consent(o.uploadToken);
    await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "100" } });
    const uid = Object.keys(videos)[0]!;
    const body = JSON.stringify({ uid, readyToStream: true, duration: 30, status: { state: "ready" } });
    expect((await req("/api/webhooks/stream", { method: "POST", body, headers: { "Webhook-Signature": "time=1,sig1=00" } })).status).toBe(401);
    expect((await req("/api/webhooks/stream", { method: "POST", body, headers: { "Webhook-Signature": await sign(body, 1000) } })).status).toBe(401);
    expect((await req("/api/webhooks/stream", { method: "POST", body, headers: { "Webhook-Signature": await sign(body) } })).status).toBe(200);
    const msg = await env.DB.prepare(`SELECT status FROM messages WHERE order_id=?`).bind(o.orderId).first();
    expect(msg).toEqual({ status: "ready" });
  });
  async function readyHook(uid: string) {
    const body = JSON.stringify({ uid, readyToStream: true, duration: 30, status: { state: "ready" } });
    return req("/api/webhooks/stream", { method: "POST", body, headers: { "Webhook-Signature": await sign(body) } });
  }

  async function mediaRows(orderId: string) {
    const rows = await env.DB.prepare(
      `SELECT m.stream_uid, m.status, (g.current_media_id = m.id) AS current FROM media m JOIN messages g ON g.id=m.message_id WHERE g.order_id=? ORDER BY m.created_at`,
    ).bind(orderId).all();
    return rows.results;
  }

  it("if the recipient opened the old video first, a late new upload is dropped and the old video is kept", async () => {
    const videos: Record<string, { state: string; ready: boolean }> = {};
    const calls = mockStream(videos);
    const o = await newOrder("S-14");
    await consent(o.uploadToken);
    await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "100" } });
    const first = Object.keys(videos)[0]!;
    expect((await readyHook(first)).status).toBe(200);
    await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "100" } });
    const second = Object.keys(videos).find((k) => k !== first)!;
    await env.DB.prepare(`UPDATE messages SET first_viewed_at=? WHERE order_id=?`).bind(Date.now(), o.orderId).run();
    expect((await readyHook(second)).status).toBe(200);
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith(first))).toBe(false);
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith(second))).toBe(true);
    expect(await mediaRows(o.orderId)).toEqual([
      { stream_uid: first, status: "ready", current: 1 },
      { stream_uid: second, status: "deleted", current: 0 },
    ]);
  });

  it("a duplicate completion for the file that already became current deletes nothing", async () => {
    const videos: Record<string, { state: string; ready: boolean }> = {};
    const calls = mockStream(videos);
    const o = await newOrder("S-16");
    await consent(o.uploadToken);
    await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "100" } });
    const uid = Object.keys(videos)[0]!;
    // 다른 처리(조회 또는 웹훅)가 교체까지 끝낸 직후의 상태를 재현
    await env.DB.prepare(
      `UPDATE messages SET current_media_id=(SELECT id FROM media WHERE stream_uid=?), status='ready' WHERE order_id=?`,
    ).bind(uid, o.orderId).run();
    expect((await readyHook(uid)).status).toBe(200);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    const rows = await mediaRows(o.orderId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ stream_uid: uid, current: 1 });
    expect(rows[0]!.status).not.toBe("failed");
  });

  it("a late 'ready' for a replaced upload is ignored and never deletes the newer one", async () => {
    const videos: Record<string, { state: string; ready: boolean }> = {};
    const calls = mockStream(videos);
    const o = await newOrder("S-15");
    await consent(o.uploadToken);
    await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "100" } });
    const first = Object.keys(videos)[0]!;
    // 변환이 끝나기 전에 다시 올림: 첫 업로드는 대체됨
    await req(`/api/u/${o.uploadToken}/tus`, { method: "POST", headers: { "Upload-Length": "100" } });
    const second = Object.keys(videos).find((k) => k !== first)!;
    expect((await readyHook(second)).status).toBe(200);
    // 대체된 첫 업로드의 늦은 완료 알림
    expect((await readyHook(first)).status).toBe(200);
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith(second))).toBe(false);
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith(first))).toBe(true);
    expect(await mediaRows(o.orderId)).toEqual([
      { stream_uid: first, status: "deleted", current: 0 },
      { stream_uid: second, status: "ready", current: 1 },
    ]);
  });
});

describe("upload client log", () => {
  it("휴대폰 업로드 문제 기록을 남기고, 1시간에 20건까지만 저장합니다", async () => {
    const o = await newOrder("LOG-1");
    const post = (body: unknown) =>
      req(`/api/u/${o.uploadToken}/client-log`, { method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 (Linux; Android 14; SM-S918N)" }, body: JSON.stringify(body) });
    expect((await post({ event: "stall", fileType: "video/mp4", fileSize: 33524554, sent: 0, seconds: 45 })).status).toBe(204);
    const row = await env.DB.prepare(`SELECT detail FROM events WHERE type = 'upload.client' AND order_id = ?`).bind(o.orderId).first<{ detail: string }>();
    expect(JSON.parse(row!.detail)).toMatchObject({ event: "stall", fileSize: 33524554, ua: expect.stringContaining("Android") });
    expect((await post({ event: "nope" })).status).toBe(400);
    // 오류 문구 속 업로드 토큰·Stream 업로드 주소는 저장하지 않습니다.
    await post({ event: "error", message: `tus: failed to create upload, caused by [object], originated from request (method: POST, url: https://msg.test/api/u/${o.uploadToken}/tus, response code: n/a) and https://upload.videodelivery.net/tus/abc123?tusv2=true; /api/u/${o.uploadToken}/tus` });
    const all = await env.DB.prepare(`SELECT detail FROM events WHERE type = 'upload.client' AND order_id = ?`).bind(o.orderId).all<{ detail: string }>();
    const last = all.results.map((r) => r.detail).join("\n");
    expect(last).not.toContain(o.uploadToken);
    expect(last).not.toContain("abc123");
    expect(last).toContain("msg.test/api/…");
    for (let i = 0; i < 25; i++) await post({ event: "error", message: "x".repeat(1000) });
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM events WHERE type = 'upload.client' AND order_id = ?`).bind(o.orderId).first<{ n: number }>();
    expect(n!.n).toBe(20);
    expect((await req(`/api/u/AAAAAAAAAAAAAAAAAAAAAA/client-log`, { method: "POST", body: "{}" })).status).toBe(404);
  });
});
