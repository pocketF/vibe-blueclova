/**
 * 시험 사이트 전용 "시범 주문 만들기" (/demo).
 * 직원 관리 화면(로그인) 없이 손님 흐름을 바로 시험하려고 둡니다.
 * 휴대폰 번호를 넣으면 시범 주문 1건 + QR 카드 1장을 만들고 카드를 바로 연결(포장 완료 상태)합니다.
 * DEMO_ORDERS가 "on"일 때만 열리고, 실제 서비스(wrangler 최상위 설정)에는 켜지 않습니다.
 */
import { Hono } from "hono";
import { sameOriginWrites } from "../auth/origin";
import { loadConfig } from "../config";
import { cardUrl, createBatch } from "../db/cards";
import { createOrder } from "../db/orders";
import { linkCard } from "../db/pack";
import type { AppBindings } from "../env";
import { qrSvg } from "../lib/qr";
import { kstDate } from "../lib/time";
import { DemoFormPage, DemoResultPage } from "../pages/demo";

/** 하루(한국 날짜)에 만들 수 있는 시범 주문 수. 시험 사이트라도 무한히 쌓이지 않게 막습니다. */
export const DEMO_DAILY_LIMIT = 30;
export const DEMO_ACTOR = "demo";

export const demoPages = new Hono<AppBindings>();

demoPages.use("*", async (c, next) => {
  if ((c.env.DEMO_ORDERS ?? "").trim() !== "on") return c.json({ error: "찾을 수 없습니다." }, 404);
  await next();
  c.header("Cache-Control", "no-store");
});
demoPages.use("*", sameOriginWrites);

demoPages.get("/", (c) => c.html(<DemoFormPage cfg={loadConfig(c.env)} />));

/** 한국 날짜 기준 오늘 0시(UTC 밀리초) */
function kstDayStart(now: number): number {
  return Date.parse(`${kstDate(now)}T00:00:00+09:00`);
}

function randomDigits(n: number): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(buf[0]! % 10 ** n).padStart(n, "0");
}

demoPages.post("/", async (c) => {
  const cfg = loadConfig(c.env);
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const phone = typeof form.phone === "string" ? form.phone.slice(0, 30) : "";
  const recipient = typeof form.recipient === "string" && form.recipient.trim() ? form.recipient.slice(0, 40) : "시험 받는 분";
  const now = Date.now();

  const count = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM orders WHERE created_by = ? AND created_at >= ?`)
    .bind(DEMO_ACTOR, kstDayStart(now))
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= DEMO_DAILY_LIMIT) {
    return c.html(<DemoFormPage cfg={cfg} error={`오늘은 시범 주문을 ${DEMO_DAILY_LIMIT}건까지 만들 수 있어요. 내일 다시 해 주세요.`} />, 429);
  }

  let order: Awaited<ReturnType<typeof createOrder>> | null = null;
  for (let i = 0; i < 3; i++) {
    const orderNo = `TEST-${kstDate(now).replace(/-/g, "")}-${randomDigits(6)}`;
    order = await createOrder(c.env.DB, { orderNo, recipientName: recipient, buyerName: "시범 주문", buyerPhone: phone }, { staff: DEMO_ACTOR, dataKey: c.env.DATA_KEY, now });
    if (order.ok || order.error !== "이미 등록된 주문입니다.") break;
  }
  if (!order || !order.ok) {
    return c.html(<DemoFormPage cfg={cfg} error={order?.error ?? "시범 주문을 만들지 못했어요."} />, 400);
  }

  const batchId = await createBatch(c.env.DB, 1, { staff: DEMO_ACTOR, note: `시범 주문 ${order.orderNo}`, now });
  const card = await c.env.DB.prepare(`SELECT qr_token FROM cards WHERE batch_id = ?`).bind(batchId).first<{ qr_token: string }>();
  const link = await linkCard(c.env.DB, { orderId: order.orderId, card: card!.qr_token }, { staff: DEMO_ACTOR, cfg, now });
  if (!link.ok) return c.html(<DemoFormPage cfg={cfg} error={link.error} />, 500);

  const qrUrl = cardUrl(c.env.PUBLIC_BASE_URL, card!.qr_token);
  return c.html(<DemoResultPage cfg={cfg} orderNo={order.orderNo} startUrl={`/start?order=${encodeURIComponent(order.orderNo)}`} qrUrl={qrUrl} qrSvg={qrSvg(qrUrl)} />);
});
