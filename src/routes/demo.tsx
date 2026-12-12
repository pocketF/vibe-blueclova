/**
 * 시험 사이트 전용 "시범 주문 만들기" (/demo).
 * 직원 관리 화면(로그인) 없이 손님 흐름을 바로 시험하려고 둡니다.
 * 휴대폰 번호를 넣으면 시범 주문 1건(오늘 출고, 시험용 송장번호) + 아직 연결 안 된 QR 카드 1장을 만듭니다.
 * 시험 순서: ① 보내는 분 /start 업로드 → ② 시범 포장 화면(/demo/pack)에서 송장 QR과 카드 QR을 차례로 찍어 연결
 * → ③ 받는 분처럼 카드 QR을 찍어 재생. 시범 포장 API는 시범 주문·시범 카드끼리만 연결합니다.
 * DEMO_ORDERS가 "on"일 때만 열리고, 실제 서비스(wrangler 최상위 설정)에는 켜지 않습니다.
 */
import { Hono } from "hono";
import { sameOriginWrites } from "../auth/origin";
import { loadConfig } from "../config";
import { cardUrl, createBatch } from "../db/cards";
import { createOrder } from "../db/orders";
import type { AppBindings } from "../env";
import { createMiddleware } from "hono/factory";
import { makePackApi } from "./pack";
import { PackPage } from "../pages/pack";
import { qrSvg } from "../lib/qr";
import { kstDate } from "../lib/time";
import { DemoFormPage, DemoResultPage } from "../pages/demo";

/** 하루(한국 날짜)에 만들 수 있는 시범 주문 수. 시험 사이트라도 무한히 쌓이지 않게 막습니다. */
export const DEMO_DAILY_LIMIT = 30;
export const DEMO_ACTOR = "demo";

const demoOnly = createMiddleware<AppBindings>(async (c, next) => {
  if ((c.env.DEMO_ORDERS ?? "").trim() !== "on") return c.json({ error: "찾을 수 없습니다." }, 404);
  await next();
  c.header("Cache-Control", "no-store");
});

export const demoPages = new Hono<AppBindings>();
demoPages.use("*", demoOnly, sameOriginWrites);

demoPages.get("/", (c) => c.html(<DemoFormPage cfg={loadConfig(c.env)} />));

/** 시범 포장 화면: 관리 화면의 포장 스캔과 같은 화면, API만 /api/demo/pack */
demoPages.get("/pack", (c) => c.html(<PackPage staff="시범" api="/api/demo/pack" backHref="/demo" backLabel="시범 주문" />));

/** /api/demo/pack: 로그인 대신 "demo" 직원으로 보고, 시범 주문·시범 카드만 다룹니다. */
export const demoPackApi = new Hono<AppBindings>();
demoPackApi.use("*", demoOnly, sameOriginWrites, async (c, next) => {
  c.set("staff", { email: DEMO_ACTOR });
  await next();
});
demoPackApi.route("/", makePackApi({ createdBy: DEMO_ACTOR }));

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

  // 하루 한도는 읽고 비교하지 않고, 한 문장(upsert)으로 자리를 먼저 잡아 동시 요청에도 넘지 않게 합니다.
  // verify_attempts 표를 함께 쓰며, locked_until을 그날 끝으로 두어 정리 작업이 그날 기록을 지우지 않게 합니다.
  const dayStart = kstDayStart(now);
  const quotaKey = `demo|${kstDate(now)}`;
  const reserved = await c.env.DB.prepare(
    `INSERT INTO verify_attempts (key, failures, window_start, locked_until) VALUES (?1, 1, ?2, ?3)
     ON CONFLICT(key) DO UPDATE SET failures = failures + 1
     RETURNING failures`,
  )
    .bind(quotaKey, dayStart, dayStart + 86_400_000)
    .first<{ failures: number }>();
  const refund = () => c.env.DB.prepare(`UPDATE verify_attempts SET failures = max(failures - 1, 0) WHERE key = ?`).bind(quotaKey).run();
  if ((reserved?.failures ?? Infinity) > DEMO_DAILY_LIMIT) {
    await refund();
    return c.html(<DemoFormPage cfg={cfg} error={`오늘은 시범 주문을 ${DEMO_DAILY_LIMIT}건까지 만들 수 있어요. 내일 다시 해 주세요.`} />, 429);
  }

  let order: Awaited<ReturnType<typeof createOrder>> | null = null;
  let trackingNo = "";
  for (let i = 0; i < 3; i++) {
    const orderNo = `TEST-${kstDate(now).replace(/-/g, "")}-${randomDigits(6)}`;
    // 로젠택배 송장처럼 숫자 11자리(시험용은 9로 시작)
    trackingNo = `9${randomDigits(10)}`;
    order = await createOrder(
      c.env.DB,
      { orderNo, recipientName: recipient, buyerName: "시범 주문", buyerPhone: phone, shipDate: kstDate(now), trackingNo },
      { staff: DEMO_ACTOR, dataKey: c.env.DATA_KEY, now },
    );
    if (order.ok || (order.error !== "이미 등록된 주문입니다." && order.error !== "다른 주문에 이미 있는 송장번호입니다.")) break;
  }
  if (!order || !order.ok) {
    await refund();
    return c.html(<DemoFormPage cfg={cfg} error={order?.error ?? "시범 주문을 만들지 못했어요."} />, 400);
  }

  const batchId = await createBatch(c.env.DB, 1, { staff: DEMO_ACTOR, note: `시범 주문 ${order.orderNo}`, now });
  const card = await c.env.DB.prepare(`SELECT qr_token, short_code FROM cards WHERE batch_id = ?`).bind(batchId).first<{ qr_token: string; short_code: string }>();

  const base = c.env.PUBLIC_BASE_URL.replace(/\/+$/, "");
  const qrUrl = cardUrl(base, card!.qr_token);
  const startUrl = `${base}/start?order=${encodeURIComponent(order.orderNo)}`;
  const packUrl = `${base}/demo/pack`;
  const trackingShown = `${trackingNo.slice(0, 3)}-${trackingNo.slice(3, 7)}-${trackingNo.slice(7)}`;
  return c.html(
    <DemoResultPage
      cfg={cfg}
      orderNo={order.orderNo}
      startUrl={startUrl}
      startQrSvg={qrSvg(startUrl)}
      packUrl={packUrl}
      packQrSvg={qrSvg(packUrl)}
      trackingNo={trackingShown}
      trackingQrSvg={qrSvg(trackingNo)}
      cardCode={card!.short_code}
      qrUrl={qrUrl}
      qrSvg={qrSvg(qrUrl)}
    />,
  );
});
