import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import type { Env } from "../src/env";
import { accessToken, cafe24Status, keepAlive } from "../src/cafe24/auth";
import { createOrder } from "../src/db/orders";
import { runRetention } from "../src/jobs/retention";
import { smsBytes } from "../src/sms/cafe24";
import { smsSender, SmsConfigError, type SmsMessage, type SmsSender } from "../src/sms";

const ORIGIN = "https://msg.test";
const DAY = 86400_000;
const cafeEnv = {
  ...env,
  ENVIRONMENT: "development",
  DEV_STAFF_EMAIL: "staff@test",
  BRAND_NAME: "테스트꽃집",
  SMS_PROVIDER: "cafe24",
  CAFE24_MALL_ID: "testmall",
  CAFE24_CLIENT_ID: "client-id",
  CAFE24_CLIENT_SECRET: "client-secret",
  CAFE24_SMS_SENDER_NO: "3",
} as Env;

interface Call {
  method: string;
  url: string;
  headers: Headers;
  body: string;
}

/** 카페24 API 흉내. refresh token은 쓰면 바뀌고, 이전 것은 무효가 됩니다. */
function mockCafe24(opts: { smsStatus?: number } = {}) {
  const calls: Call[] = [];
  let seq = 0;
  let validRefresh = new Set<string>();
  let validAccess = new Set<string>();
  const issue = () => {
    const access = `access-${++seq}`;
    const refresh = `refresh-${seq}`;
    validAccess.add(access);
    validRefresh = new Set([refresh]);
    return { access_token: access, refresh_token: refresh, mall_id: "testmall", scopes: ["mall.read_notification", "mall.write_notification"] };
  };
  const original = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = new Request(input, init);
    if (!r.url.startsWith("https://testmall.cafe24api.com/")) return original(input, init);
    const body = await r.text();
    calls.push({ method: r.method, url: r.url, headers: r.headers, body });
    const path = new URL(r.url).pathname;
    if (path === "/api/v2/oauth/token") {
      if (r.headers.get("Authorization") !== `Basic ${btoa("client-id:client-secret")}`) return Response.json({ error: "invalid_client" }, { status: 401 });
      const p = new URLSearchParams(body);
      if (p.get("grant_type") === "authorization_code" && p.get("code") === "good-code") return Response.json(issue());
      if (p.get("grant_type") === "refresh_token" && validRefresh.has(p.get("refresh_token")!)) return Response.json(issue());
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    const token = r.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
    if (!validAccess.has(token)) return Response.json({ error: { code: 401, message: "invalid token" } }, { status: 401 });
    if (path === "/api/v2/admin/sms/senders") return Response.json({ senders: [{ shop_no: 1, sender_no: 3, sender: "0212345678", auth_status: "T" }] });
    if (path === "/api/v2/admin/sms" && r.method === "POST") {
      if (opts.smsStatus) return Response.json({ error: { code: opts.smsStatus, message: "fail" } }, { status: opts.smsStatus });
      return Response.json({ sms: { queue_code: `q-${calls.length}` } }, { status: 201 });
    }
    return Response.json({ error: { code: 404 } }, { status: 404 });
  });
  return {
    calls,
    revokeAccess: () => (validAccess = new Set()),
  };
}

function post(path: string, form: Record<string, string> = {}) {
  return app.request(`${ORIGIN}${path}`, { method: "POST", body: new URLSearchParams(form), headers: { Origin: ORIGIN }, redirect: "manual" }, cafeEnv);
}
const get = (path: string) => app.request(`${ORIGIN}${path}`, { redirect: "manual" }, cafeEnv);

async function connect() {
  const res = await post("/admin/cafe24/connect");
  expect(res.status).toBe(303);
  const loc = new URL(res.headers.get("Location")!);
  expect(loc.origin).toBe("https://testmall.cafe24api.com");
  expect(loc.pathname).toBe("/api/v2/oauth/authorize");
  expect(loc.searchParams.get("client_id")).toBe("client-id");
  expect(loc.searchParams.get("redirect_uri")).toBe("https://msg.blueclova.com/admin/cafe24/callback");
  expect(loc.searchParams.get("scope")).toBe("mall.read_notification mall.write_notification");
  const state = loc.searchParams.get("state")!;
  const cb = await get(`/admin/cafe24/callback?code=good-code&state=${state}`);
  expect(cb.status).toBe(303);
  return state;
}

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare(`DELETE FROM cafe24_auth`), env.DB.prepare(`DELETE FROM oauth_states`)]);
});
afterEach(() => vi.restoreAllMocks());

describe("카페24 연결", () => {
  it("승인 후 토큰을 암호화해 저장하고, 상태 화면에 발신번호 목록을 보여 줍니다", async () => {
    mockCafe24();
    await connect();
    const row = (await env.DB.prepare(`SELECT * FROM cafe24_auth`).first<Record<string, string>>())!;
    expect(row.access_token_enc).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toContain("access-1");
    expect(JSON.stringify(row)).not.toContain("refresh-1");
    expect(row.connected_by).toBe("staff@test");
    const html = await (await get("/admin/cafe24")).text();
    expect(html).toContain("연결됨");
    expect(html).toContain("0212345678");
    expect(html).not.toContain("client-secret");
  });

  it("state가 없거나 다시 쓰이면 연결하지 않습니다", async () => {
    mockCafe24();
    const state = await connect();
    await env.DB.prepare(`DELETE FROM cafe24_auth`).run();
    expect((await get(`/admin/cafe24/callback?code=good-code&state=${state}`)).status).toBe(400);
    expect((await get(`/admin/cafe24/callback?code=good-code&state=forged`)).status).toBe(400);
    expect((await cafe24Status(cafeEnv)).connected).toBe(false);
  });

  it("다른 직원이 만든 state나 10분 지난 state는 받지 않습니다", async () => {
    mockCafe24();
    await env.DB.prepare(`INSERT INTO oauth_states (state, staff, created_at) VALUES ('s-other', 'other@test', ?), ('s-old', 'staff@test', ?)`)
      .bind(Date.now(), Date.now() - 11 * 60_000)
      .run();
    expect((await get(`/admin/cafe24/callback?code=good-code&state=s-other`)).status).toBe(400);
    expect((await get(`/admin/cafe24/callback?code=good-code&state=s-old`)).status).toBe(400);
  });

  it("로그인 없이, 또는 다른 사이트에서는 연결을 시작할 수 없습니다", async () => {
    expect((await app.request(`${ORIGIN}/admin/cafe24`, {}, { ...cafeEnv, ENVIRONMENT: "production" } as Env)).status).toBe(503);
    const res = await app.request(`${ORIGIN}/admin/cafe24/connect`, { method: "POST", headers: { Origin: "https://evil.example" } }, cafeEnv);
    expect(res.status).toBe(403);
  });

  it("접근 토큰이 만료되면 갱신하고, 갱신 토큰도 새것으로 바꿉니다", async () => {
    const m = mockCafe24();
    await connect();
    await env.DB.prepare(`UPDATE cafe24_auth SET access_expires_at = ?`).bind(Date.now() - 1).run();
    expect(await accessToken(cafeEnv)).toBe("access-2");
    expect(await accessToken(cafeEnv)).toBe("access-2");
    expect(m.calls.filter((c) => c.url.endsWith("/oauth/token")).length).toBe(2);
  });

  it("다른 곳이 갱신 중이면 카페24에 두 번 요청하지 않습니다", async () => {
    const m = mockCafe24();
    await connect();
    await env.DB.prepare(`UPDATE cafe24_auth SET access_expires_at = ?`).bind(Date.now() - 1).run();
    const [a, b] = await Promise.all([accessToken(cafeEnv), accessToken(cafeEnv)]);
    expect(a).toBe("access-2");
    expect(b).toBe("access-2");
    expect(m.calls.filter((c) => c.url.endsWith("/oauth/token")).length).toBe(2);
  });

  it("매시 작업이 갱신 토큰이 오래되기 전에 미리 갱신합니다", async () => {
    mockCafe24();
    await connect();
    expect(await keepAlive(cafeEnv)).toBe(false);
    await env.DB.prepare(`UPDATE cafe24_auth SET refresh_expires_at = ?`).bind(Date.now() + 6 * DAY).run();
    expect(await keepAlive(cafeEnv)).toBe(true);
    const row = (await env.DB.prepare(`SELECT refresh_expires_at FROM cafe24_auth`).first<{ refresh_expires_at: number }>())!;
    expect(row.refresh_expires_at).toBeGreaterThan(Date.now() + 13 * DAY);
  });

  it("설정이 빠지면 문자 발송 설정 오류를 알려 줍니다", () => {
    expect(() => smsSender({ ...cafeEnv, CAFE24_CLIENT_SECRET: "" })).toThrow(SmsConfigError);
    expect(() => smsSender({ ...cafeEnv, CAFE24_SMS_SENDER_NO: "" })).toThrow(SmsConfigError);
    expect(smsSender(cafeEnv).name).toBe("cafe24");
  });
});

describe("카페24 문자 발송", () => {
  it("문자 길이를 한글 2바이트로 셉니다", () => {
    expect(smsBytes("abc")).toBe(3);
    expect(smsBytes("안녕")).toBe(4);
  });

  it("접근 토큰이 거부되면 한 번 갱신하고 다시 보냅니다", async () => {
    const m = mockCafe24();
    await connect();
    m.revokeAccess();
    const sms = smsSender(cafeEnv);
    const r = await sms.send({ to: "01012345678", text: "짧은 안내", kind: "test" });
    expect(r.ok).toBe(true);
    const sent = m.calls.filter((c) => c.url.endsWith("/admin/sms"));
    expect(sent.length).toBe(2);
    const body = JSON.parse(sent[1]!.body);
    expect(body).toEqual({ shop_no: 1, request: { sender_no: 3, content: "짧은 안내", recipients: ["01012345678"], exclude_unsubscriber: "F", type: "SMS" } });
    expect(sent[1]!.headers.get("X-Cafe24-Api-Version")).toBeTruthy();
  });

  it("긴 문자는 LMS로 매장 이름을 제목으로 보냅니다", async () => {
    const m = mockCafe24();
    await connect();
    const r = await smsSender(cafeEnv).send({ to: "01012345678", text: "가".repeat(46), kind: "test" });
    expect(r.ok).toBe(true);
    const body = JSON.parse(m.calls.filter((c) => c.url.endsWith("/admin/sms")).pop()!.body);
    expect(body.request.type).toBe("LMS");
    expect(body.request.title).toBe("테스트꽃집");
  });

  it("카페24가 거부하면 실패로 돌려줍니다", async () => {
    mockCafe24({ smsStatus: 422 });
    await connect();
    const r = await smsSender(cafeEnv).send({ to: "01012345678", text: "안내", kind: "test" });
    expect(r).toEqual({ ok: false, error: "cafe24_422_422" });
  });

  it("연결 전이면 안내 문자 단계를 건너뛰고 표시도 남기지 않습니다", async () => {
    mockCafe24();
    const o = await createOrder(env.DB, { orderNo: "C-ready", recipientName: "김받는", buyerPhone: "01012345678", shipDate: "2026-12-12" }, { staff: "s", dataKey: env.DATA_KEY });
    if (!o.ok) throw new Error(o.error);
    const now = Date.parse("2026-12-12T03:00:00Z"); // 한국 12시
    const report = await runRetention(cafeEnv, now);
    expect(report.noticesSent + report.noticesFailed).toBe(0);
    const row = await env.DB.prepare(`SELECT upload_reminder_sent_at FROM messages WHERE order_id = ?`).bind(o.orderId).first<{ upload_reminder_sent_at: number | null }>();
    expect(row!.upload_reminder_sent_at).toBeNull();
  });

  it("문자 설정이 잘못돼도 보관기간 삭제는 계속됩니다", async () => {
    const report = await runRetention({ ...cafeEnv, CAFE24_SMS_SENDER_NO: "x" } as Env, Date.now());
    expect(report.errors).toBe(1);
  });
});

describe("안내 문자 종류", () => {
  function recorder(): SmsSender & { sent: SmsMessage[] } {
    const sent: SmsMessage[] = [];
    return { name: "test", enabled: true, sent, async send(m) { sent.push(m); return { ok: true }; } };
  }
  let n = 0;
  async function order(shipDate: string) {
    const o = await createOrder(env.DB, { orderNo: `N-${++n}`, recipientName: "김받는", buyerPhone: "01012345678", shipDate }, { staff: "s", dataKey: env.DATA_KEY });
    if (!o.ok) throw new Error(o.error);
    const m = (await env.DB.prepare(`SELECT id FROM messages WHERE order_id = ?`).bind(o.orderId).first<{ id: string }>())!;
    return { ...o, messageId: m.id };
  }

  it("출고일 오전 9시(한국)부터 아직 안 올린 주문에 한 번 안내합니다", async () => {
    const o = await order("2026-12-20");
    const sms = recorder();
    const before9 = Date.parse("2026-12-19T23:30:00Z"); // 한국 12/20 08:30
    await runRetention(cafeEnv, before9, undefined, sms);
    expect(sms.sent.filter((m) => m.text.includes(o.orderNo))).toHaveLength(0);
    const after9 = Date.parse("2026-12-20T00:30:00Z"); // 한국 09:30
    await runRetention(cafeEnv, after9, undefined, sms);
    await runRetention(cafeEnv, after9 + 3600_000, undefined, sms);
    const mine = sms.sent.filter((m) => m.text.includes(encodeURIComponent(o.orderNo)));
    expect(mine).toHaveLength(1);
    expect(mine[0]!.kind).toBe("upload_reminder");
    expect(mine[0]!.text).toContain("[테스트꽃집]");
    expect(mine[0]!.text).toContain(`https://msg.blueclova.com/start?order=${o.orderNo}`);
  });

  it("이미 올렸거나 올리는 중이면 미업로드 안내를 보내지 않습니다", async () => {
    const o = await order("2026-12-21");
    await env.DB.prepare(`INSERT INTO media (id, message_id, kind, r2_key, status, created_at) VALUES (?, ?, 'audio', ?, 'uploading', ?)`)
      .bind(crypto.randomUUID(), o.messageId, `k-${o.messageId}`, Date.now())
      .run();
    const sms = recorder();
    await runRetention(cafeEnv, Date.parse("2026-12-21T01:00:00Z"), undefined, sms);
    expect(sms.sent.filter((m) => m.text.includes(o.orderNo))).toHaveLength(0);
  });

  it("받는 분이 처음 열면 하루 안에 한 번 알리고, 오래된 재생은 보내지 않습니다", async () => {
    const now = Date.now();
    const fresh = await order("2026-11-01");
    const old = await order("2026-11-01");
    const mediaFor = async (messageId: string) => {
      const id = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO media (id, message_id, kind, r2_key, status, created_at) VALUES (?, ?, 'audio', ?, 'ready', ?)`).bind(id, messageId, `k-${id}`, now),
        env.DB.prepare(`UPDATE messages SET current_media_id = ?, status = 'ready' WHERE id = ?`).bind(id, messageId),
      ]);
    };
    await mediaFor(fresh.messageId);
    await mediaFor(old.messageId);
    await env.DB.batch([
      env.DB.prepare(`UPDATE messages SET first_viewed_at = ?, delete_at = ? WHERE id = ?`).bind(now - 3600_000, now + 30 * DAY, fresh.messageId),
      env.DB.prepare(`UPDATE messages SET first_viewed_at = ?, delete_at = ? WHERE id = ?`).bind(now - 2 * DAY, now + 28 * DAY, old.messageId),
    ]);
    const sms = recorder();
    await runRetention(cafeEnv, now, undefined, sms);
    await runRetention(cafeEnv, now + 1000, undefined, sms);
    const views = sms.sent.filter((m) => m.kind === "first_view_notice");
    expect(views.filter((m) => m.text.includes(fresh.orderNo))).toHaveLength(1);
    expect(views.filter((m) => m.text.includes(old.orderNo))).toHaveLength(0);
    expect(views[0]!.text).toContain("김받는님이");
  });
});
