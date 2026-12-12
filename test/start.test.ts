import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Env } from "../src/env";
import { createOrder, reissueUploadToken } from "../src/db/orders";
import { IP_MAX_FAILURES, ORDER_LOCK_MS, ORDER_MAX_FAILURES, pruneVerifyAttempts, verifyBuyer } from "../src/db/start";
import { signStartAccess } from "../src/lib/signed-url";
import { runRetention } from "../src/jobs/retention";

const BASE = "https://msg.test";
const testEnv = { ...env, BRAND_NAME: "테스트꽃집" } as Env;
let seq = 0;
let ipSeq = 0;

async function req(path: string, init?: RequestInit) {
  const ctx = createExecutionContext();
  const res = await app.fetch(new Request(BASE + path, init), testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

function submit(orderNo: string, phone: string, ip = `10.0.0.${++ipSeq}`) {
  return req("/start", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "CF-Connecting-IP": ip },
    body: new URLSearchParams({ orderNo, phone }).toString(),
    redirect: "manual",
  });
}

async function newOrder(phone = "010-2222-3333") {
  const orderNo = `20261212-${String(++seq).padStart(7, "0")}`;
  const r = await createOrder(env.DB, { orderNo, recipientName: "김받는", buyerPhone: phone }, { staff: "s", dataKey: env.DATA_KEY });
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe("고정 링크 /start", () => {
  it("화면을 보여 주고, 주소의 주문번호를 미리 채웁니다", async () => {
    const res = await req("/start?order=20261212-0000099");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain("테스트꽃집");
    expect(html).toContain('value="20261212-0000099"');
  });

  it("주문번호와 휴대폰 번호가 맞으면 업로드 화면으로 보내고, 그 주소로 업로드 API를 쓸 수 있습니다", async () => {
    const o = await newOrder();
    // 하이픈·공백 없이 입력해도, 국가번호로 입력해도 됩니다.
    const res = await submit(o.orderNo.replace("-", ""), "+82 10 2222 3333");
    expect(res.status).toBe(303);
    const loc = res.headers.get("Location")!;
    expect(loc).toMatch(/^\/u\/s1\./);
    const page = await req(loc);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("김받는님께 보낼 메시지");
    // 삭제 안내 문자의 링크가 이 화면으로 오므로 저장 버튼이 있어야 합니다.
    expect(html).toContain('id="download"');
    // 올린 뒤 마무리할 "완료" 버튼과 마무리 화면
    expect(html).toContain('id="finish"');
    expect(html).toContain('id="step-finished"');
    const token = loc.split("/").pop()!;
    const api = await req(`/api/u/${token}`);
    expect(api.status).toBe(200);
    expect(((await api.json()) as { recipientName: string }).recipientName).toBe("김받는");
    const ev = await env.DB.prepare(`SELECT count(*) AS n FROM events WHERE type = 'start.verified' AND order_id = ?`).bind(o.orderId).first<{ n: number }>();
    expect(ev!.n).toBe(1);
  });

  it("번호가 틀리거나 없는 주문이면 같은 안내를 보여 주고, 주문이 있는지는 알려 주지 않습니다", async () => {
    const o = await newOrder();
    const wrong = await submit(o.orderNo, "010-9999-9999");
    const missing = await submit("20991231-0000001", "010-2222-3333");
    expect(wrong.status).toBe(401);
    expect(missing.status).toBe(401);
    const a = (await wrong.text()).replace(/value="[^"]*"/g, "");
    const b = (await missing.text()).replace(/value="[^"]*"/g, "");
    expect(a).toBe(b);
    expect(a).toContain("맞지 않습니다");
  });

  it("형식이 틀린 입력은 시도 횟수에 넣지 않습니다", async () => {
    const o = await newOrder();
    const res = await submit(o.orderNo, "123");
    expect(res.status).toBe(400);
    const row = await env.DB.prepare(`SELECT failures FROM verify_attempts WHERE key = ?`).bind(`o:${o.orderNo.replace("-", "")}`).first();
    expect(row).toBeNull();
  });

  it(`같은 주문번호로 ${ORDER_MAX_FAILURES}번 틀리면 맞는 번호도 잠시 막고, 시간이 지나면 다시 열립니다`, async () => {
    const o = await newOrder();
    const now = Date.now();
    for (let i = 0; i < ORDER_MAX_FAILURES; i++) {
      const r = await verifyBuyer(env.DB, { orderNo: o.orderNo, phone: "01099999999", ipHash: `ip-a${i}` }, env.DATA_KEY, now + i);
      expect(r).toEqual({ ok: false, reason: "mismatch" });
    }
    const locked = await verifyBuyer(env.DB, { orderNo: o.orderNo, phone: "01022223333", ipHash: "ip-b" }, env.DATA_KEY, now + 10);
    expect(locked).toEqual({ ok: false, reason: "locked" });
    const res = await submit(o.orderNo, "010-2222-3333");
    expect(res.status).toBe(429);
    const later = await verifyBuyer(env.DB, { orderNo: o.orderNo, phone: "01022223333", ipHash: "ip-b" }, env.DATA_KEY, now + ORDER_LOCK_MS + 1000);
    expect(later.ok).toBe(true);
    // 성공하면 그 주문번호의 틀린 기록은 지워집니다.
    const row = await env.DB.prepare(`SELECT 1 FROM verify_attempts WHERE key = ?`).bind(`o:${o.orderNo.replace("-", "")}`).first();
    expect(row).toBeNull();
  });

  it("동시에 여러 번 시도해도 한도보다 많이 확인하지 않습니다", async () => {
    const o = await newOrder();
    const now = Date.now();
    const phones = Array.from({ length: 12 }, (_, i) => (i === 11 ? "01022223333" : `0109999${String(1000 + i)}`));
    const results = await Promise.all(phones.map((phone, i) => verifyBuyer(env.DB, { orderNo: o.orderNo, phone, ipHash: `ip-par${i}` }, env.DATA_KEY, now)));
    const checked = results.filter((r) => r.ok || r.reason === "mismatch");
    expect(checked.length).toBeLessThanOrEqual(ORDER_MAX_FAILURES);
    expect(results.filter((r) => !r.ok && r.reason === "locked").length).toBeGreaterThanOrEqual(12 - ORDER_MAX_FAILURES);
  });

  it("막힌 IP의 시도는 다른 주문번호의 횟수를 쓰지 않습니다", async () => {
    const o = await newOrder();
    const now = Date.now();
    for (let i = 0; i < IP_MAX_FAILURES; i++) {
      await verifyBuyer(env.DB, { orderNo: `Y-${i}-${seq}`, phone: "01011112222", ipHash: "ip-blocked" }, env.DATA_KEY, now + i);
    }
    for (let i = 0; i < ORDER_MAX_FAILURES + 1; i++) {
      expect(await verifyBuyer(env.DB, { orderNo: o.orderNo, phone: "01099999999", ipHash: "ip-blocked" }, env.DATA_KEY, now + 100 + i)).toEqual({ ok: false, reason: "locked" });
    }
    expect(await env.DB.prepare(`SELECT 1 FROM verify_attempts WHERE key = ?`).bind(`o:${o.orderNo.replace("-", "")}`).first()).toBeNull();
    const buyer = await verifyBuyer(env.DB, { orderNo: o.orderNo, phone: "01022223333", ipHash: "ip-buyer" }, env.DATA_KEY, now + 200);
    expect(buyer.ok).toBe(true);
  });

  it("잠긴 주문번호에 대한 시도는 IP 횟수를 쓰지 않습니다", async () => {
    const o = await newOrder();
    const now = Date.now();
    for (let i = 0; i < ORDER_MAX_FAILURES; i++) {
      await verifyBuyer(env.DB, { orderNo: o.orderNo, phone: "01099999999", ipHash: `ip-x${i}` }, env.DATA_KEY, now + i);
    }
    for (let i = 0; i < 3; i++) await verifyBuyer(env.DB, { orderNo: o.orderNo, phone: "01099999999", ipHash: "ip-late" }, env.DATA_KEY, now + 10 + i);
    const row = await env.DB.prepare(`SELECT failures FROM verify_attempts WHERE key = 'ip:ip-late'`).first<{ failures: number }>();
    expect(row!.failures).toBe(0);
  });

  it("맞게 확인하면 IP 시도 횟수에서 빼 줍니다", async () => {
    const o = await newOrder();
    const now = Date.now();
    for (let i = 0; i < 3; i++) await verifyBuyer(env.DB, { orderNo: o.orderNo, phone: "01022223333", ipHash: "ip-good" }, env.DATA_KEY, now + i);
    const row = await env.DB.prepare(`SELECT failures FROM verify_attempts WHERE key = 'ip:ip-good'`).first<{ failures: number }>();
    expect(row!.failures).toBe(0);
  });

  it("한 IP에서 여러 주문번호를 바꿔 가며 틀리면 그 IP를 막습니다", async () => {
    const o = await newOrder();
    const now = Date.now();
    for (let i = 0; i < IP_MAX_FAILURES; i++) {
      await verifyBuyer(env.DB, { orderNo: `X-${i}-${seq}`, phone: "01011112222", ipHash: "ip-scan" }, env.DATA_KEY, now + i);
    }
    const r = await verifyBuyer(env.DB, { orderNo: o.orderNo, phone: "01022223333", ipHash: "ip-scan" }, env.DATA_KEY, now + 100);
    expect(r).toEqual({ ok: false, reason: "locked" });
    const other = await verifyBuyer(env.DB, { orderNo: o.orderNo, phone: "01022223333", ipHash: "ip-other" }, env.DATA_KEY, now + 100);
    expect(other.ok).toBe(true);
  });

  it("보관 기간이 끝나 주문자 번호가 지워진 주문은 열리지 않습니다", async () => {
    const o = await newOrder();
    await env.DB.prepare(`UPDATE orders SET buyer_phone_enc = NULL WHERE id = ?`).bind(o.orderId).run();
    expect((await submit(o.orderNo, "010-2222-3333")).status).toBe(401);
  });

  it("관리자가 링크를 재발급하면 확인 후 받은 주소도 무효가 됩니다", async () => {
    const o = await newOrder();
    const loc = (await submit(o.orderNo, "010-2222-3333")).headers.get("Location")!;
    const token = loc.split("/").pop()!;
    expect((await req(`/api/u/${token}`)).status).toBe(200);
    await reissueUploadToken(env.DB, o.orderId, { staff: "s" });
    expect((await req(`/api/u/${token}`)).status).toBe(404);
  });

  it("만료됐거나 서명이 틀린 주소는 받지 않습니다", async () => {
    const o = await newOrder();
    const row = (await env.DB.prepare(`SELECT id, upload_token_hash FROM messages WHERE order_id = ?`).bind(o.orderId).first<{ id: string; upload_token_hash: string }>())!;
    const old = await signStartAccess(env.MEDIA_URL_SECRET!, row.id, row.upload_token_hash, 60, Date.now() - 3600_000);
    expect((await req(`/api/u/${old}`)).status).toBe(404);
    const forged = await signStartAccess("other-secret", row.id, row.upload_token_hash, 3600);
    expect((await req(`/api/u/${forged}`)).status).toBe(404);
    const good = await signStartAccess(env.MEDIA_URL_SECRET!, row.id, row.upload_token_hash, 3600);
    expect((await req(`/api/u/${good}`)).status).toBe(200);
    // 다른 주문의 메시지 ID로 바꿔 끼우면 서명이 맞지 않습니다.
    const other = await newOrder();
    const otherId = (await env.DB.prepare(`SELECT id FROM messages WHERE order_id = ?`).bind(other.orderId).first<{ id: string }>())!.id;
    expect((await req(`/api/u/${good.replace(row.id, otherId)}`)).status).toBe(404);
  });

  it("보관기간 정리 작업이 오래된 시도 기록을 지웁니다", async () => {
    const now = Date.now();
    await env.DB.prepare(`INSERT INTO verify_attempts (key, failures, window_start, locked_until) VALUES ('o:OLD', 3, ?, NULL), ('o:LOCKED', 9, ?, ?)`)
      .bind(now - 2 * 3600_000, now - 2 * 3600_000, now + 3600_000)
      .run();
    await pruneVerifyAttempts(env.DB, now);
    expect(await env.DB.prepare(`SELECT 1 FROM verify_attempts WHERE key = 'o:OLD'`).first()).toBeNull();
    expect(await env.DB.prepare(`SELECT 1 FROM verify_attempts WHERE key = 'o:LOCKED'`).first()).not.toBeNull();
    const report = await runRetention(testEnv, now);
    expect(report.errors).toBe(0);
  });
});
