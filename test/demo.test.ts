import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Env } from "../src/env";
import { DEMO_ACTOR, DEMO_DAILY_LIMIT } from "../src/routes/demo";

const BASE = "https://msg.test";
const onEnv = { ...env, DEMO_ORDERS: "on", PUBLIC_BASE_URL: BASE } as Env;

async function req(path: string, init?: RequestInit, e: Env = onEnv) {
  const ctx = createExecutionContext();
  const res = await app.fetch(new Request(BASE + path, init), e, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

function post(body: Record<string, string>, origin: string | null = BASE, e: Env = onEnv) {
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  if (origin) headers.Origin = origin;
  return req("/demo", { method: "POST", headers, body: new URLSearchParams(body).toString(), redirect: "manual" }, e);
}

describe("시험 사이트 전용 시범 주문 /demo", () => {
  it("DEMO_ORDERS가 on이 아니면 없는 주소처럼 막습니다(실제 서비스 기본값)", async () => {
    expect((await req("/demo", undefined, env as Env)).status).toBe(404);
    expect((await post({ phone: "010-1234-5678" }, BASE, { ...env, DEMO_ORDERS: "" } as Env)).status).toBe(404);
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders WHERE created_by = ?`).bind(DEMO_ACTOR).first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it("다른 사이트에서 보낸 폼은 받지 않습니다", async () => {
    expect((await post({ phone: "010-1234-5678" }, "https://evil.example")).status).toBe(403);
    expect((await post({ phone: "010-1234-5678" }, null)).status).toBe(403);
  });

  it("주문 + 연결된 카드를 만들고, 그 주문번호·번호로 /start 업로드와 QR 화면이 열립니다", async () => {
    const form = await req("/demo");
    expect(form.status).toBe(200);
    expect(await form.text()).toContain("시범 주문 만들기");

    const res = await post({ phone: "010-1234-5678", recipient: "엄마" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const html = await res.text();
    const orderNo = html.match(/id="orderNo">([^<]+)</)![1]!;
    expect(orderNo).toMatch(/^TEST-\d{8}-\d{6}$/);
    expect(html).toContain(`/start?order=${orderNo}`);
    const qrUrl = html.match(/id="qrLink" href="([^"]+)"/)![1]!;
    expect(qrUrl).toMatch(new RegExp(`^${BASE}/c/[A-Za-z0-9_-]{22}$`));
    expect(html).toContain("<svg");

    // 카드는 연결(포장 완료) 상태이고 삭제 기한이 잡혀 있습니다.
    const row = await env.DB.prepare(
      `SELECT o.shipped_at, m.delete_at, c.status FROM orders o JOIN messages m ON m.order_id = o.id JOIN cards c ON c.order_id = o.id WHERE o.order_no = ?`,
    )
      .bind(orderNo)
      .first<{ shipped_at: number | null; delete_at: number | null; status: string }>();
    expect(row!.status).toBe("linked");
    expect(row!.shipped_at).not.toBeNull();
    expect(row!.delete_at).not.toBeNull();

    // 손님처럼 고정 링크에서 확인하면 업로드 화면으로 갑니다.
    const start = await req("/start", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "CF-Connecting-IP": "10.9.9.9" },
      body: new URLSearchParams({ orderNo, phone: "01012345678" }).toString(),
      redirect: "manual",
    });
    expect(start.status).toBe(303);
    const upload = await req(start.headers.get("Location")!);
    expect(upload.status).toBe(200);
    expect(await upload.text()).toContain("엄마님께 보낼 메시지");

    // 받는 분 QR 주소도 열립니다(아직 올린 영상이 없을 때의 화면).
    const qr = await req(new URL(qrUrl).pathname);
    expect(qr.status).toBe(200);
  });

  it("휴대폰 번호가 틀리면 만들지 않고 알려 줍니다", async () => {
    const res = await post({ phone: "12345" });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("휴대폰 번호가 올바르지 않습니다");
  });

  it("하루에 정해진 건수까지만 만듭니다", async () => {
    const before = await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders WHERE created_by = ?`).bind(DEMO_ACTOR).first<{ n: number }>();
    for (let i = before!.n; i < DEMO_DAILY_LIMIT; i++) expect((await post({ phone: "010-1234-5678" })).status).toBe(200);
    const res = await post({ phone: "010-1234-5678" });
    expect(res.status).toBe(429);
  });
});
