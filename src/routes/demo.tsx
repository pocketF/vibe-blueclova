/**
 * 시험 사이트 전용 "시범 주문 만들기" (/demo).
 * 직원 관리 화면(로그인) 없이 손님 흐름을 바로 시험하려고 둡니다.
 * 휴대폰 번호를 넣으면 시범 주문 1건(오늘 출고, 시험용 송장번호) + 아직 연결 안 된 QR 카드 1장을 만듭니다.
 * 시험 순서: ① 보내는 분 /start 업로드 → ② 시범 포장 화면(/demo/pack)에서 송장 QR과 카드 QR을 차례로 찍어 연결
 * → ③ 받는 분처럼 카드 QR을 찍어 재생.
 * 시범 주문마다 참가자 키(난수)를 만들어 포장 화면 주소에 넣고, 주문·카드의 created_by를 그 키에서 만든 값으로 둡니다.
 * 시범 포장 API는 그 키의 주문·카드만 보고 연결하므로, 다른 참가자의 시범 주문은 보지도 바꾸지도 못합니다.
 * DEMO_ORDERS가 "on"일 때만 열리고, 실제 서비스(wrangler 최상위 설정)에는 켜지 않습니다.
 */
import { Hono } from "hono";
import { sameOriginWrites } from "../auth/origin";
import { loadConfig } from "../config";
import { cardUrl, createBatch } from "../db/cards";
import { createOrder, normalizeTracking } from "../db/orders";
import type { AppBindings } from "../env";
import { createMiddleware } from "hono/factory";
import { makePackApi } from "./pack";
import { PackPage } from "../pages/pack";
import { qrSvg } from "../lib/qr";
import { kstDate } from "../lib/time";
import { sha256Hex } from "../lib/hash";
import { randomToken } from "../lib/random";
import { computeDeleteAt } from "../lib/retention";
import { DemoFormPage, DemoResultPage } from "../pages/demo";
import { LabelsPrintPage, parseLabelSize } from "../pages/labels";

/** 하루(한국 날짜)에 만들 수 있는 시범 주문 수. 시험 사이트라도 무한히 쌓이지 않게 막습니다. */
export const DEMO_DAILY_LIMIT = 30;
const GENERATED_MARK = " · 시험용 송장";
/** 시범 주문·카드의 created_by 앞머리. 뒤에 참가자 키의 해시가 붙습니다. */
export const DEMO_ACTOR_PREFIX = "demo:";
const KEY_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export async function demoActor(key: string): Promise<string> {
  return DEMO_ACTOR_PREFIX + (await sha256Hex(`demo|${key}`)).slice(0, 32);
}

const demoOnly = createMiddleware<AppBindings>(async (c, next) => {
  if ((c.env.DEMO_ORDERS ?? "").trim() !== "on") return c.json({ error: "찾을 수 없습니다." }, 404);
  await next();
  c.header("Cache-Control", "no-store");
});

export const demoPages = new Hono<AppBindings>();
demoPages.use("*", demoOnly, sameOriginWrites);

demoPages.get("/", (c) => c.html(<DemoFormPage cfg={loadConfig(c.env)} />));

/** 시범 포장 화면: 관리 화면의 포장 스캔과 같은 화면, API만 /api/demo/pack */
demoPages.get("/pack/:key", (c) => {
  const key = c.req.param("key");
  if (!KEY_PATTERN.test(key)) return c.json({ error: "찾을 수 없습니다." }, 404);
  return c.html(<PackPage staff="시범" api={`/api/demo/pack/${key}`} backHref="/demo" backLabel="시범 주문" />);
});

/** /api/demo/pack/<참가자 키>: 로그인 대신 그 참가자로 보고, 그 참가자의 시범 주문·카드만 다룹니다. */
export const demoPackApi = new Hono<AppBindings>();
demoPackApi.use("*", demoOnly, sameOriginWrites);
demoPackApi.use("/:key/*", async (c, next) => {
  const key = c.req.param("key");
  if (!KEY_PATTERN.test(key)) return c.json({ error: "찾을 수 없습니다." }, 404);
  const actor = await demoActor(key);
  c.set("staff", { email: actor });
  c.set("packScope", actor);
  await next();
});
demoPackApi.route("/:key", makePackApi());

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
  // 실물 송장(로젠 바코드·컬리 QR)으로 시험하려면 송장번호를 직접 넣습니다. 비우면 시험용 번호를 만듭니다.
  const ownTracking = typeof form.tracking === "string" ? normalizeTracking(form.tracking.slice(0, 60)) : null;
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

  const key = randomToken();
  const actor = await demoActor(key);
  let order: Awaited<ReturnType<typeof createOrder>> | null = null;
  let trackingNo = "";
  for (let i = 0; i < 3; i++) {
    const orderNo = `TEST-${kstDate(now).replace(/-/g, "")}-${randomDigits(6)}`;
    // 직접 넣지 않았으면 로젠택배 송장처럼 숫자 11자리(시험용은 9로 시작)
    trackingNo = ownTracking ?? `9${randomDigits(10)}`;
    order = await createOrder(
      c.env.DB,
      { orderNo, recipientName: recipient, buyerName: "시범 주문", buyerPhone: phone, shipDate: kstDate(now), trackingNo },
      { staff: actor, dataKey: c.env.DATA_KEY, now },
    );
    if (order.ok) break;
    if (order.error === "다른 주문에 이미 있는 송장번호입니다." && ownTracking) {
      order = { ok: false, orderNo: order.orderNo, error: "이 송장번호는 이미 다른 시범 주문에 썼어요. 다른 송장으로 해 주세요." };
      break;
    }
    if (order.error !== "이미 등록된 주문입니다." && order.error !== "다른 주문에 이미 있는 송장번호입니다.") break;
  }
  if (!order || !order.ok) {
    await refund();
    return c.html(<DemoFormPage cfg={cfg} error={order?.error ?? "시범 주문을 만들지 못했어요."} />, 400);
  }

  // 포장 단계를 건너뛰어도 올린 파일이 남지 않게, 만들 때부터 삭제 기한을 둡니다(안 열린 메시지 기준).
  const deleteAt = computeDeleteAt({ shippedAt: now, firstViewedAt: null }, cfg);
  await c.env.DB.prepare(`UPDATE messages SET delete_at = ? WHERE order_id = ? AND delete_at IS NULL`).bind(deleteAt, order.orderId).run();

  // 묶음 메모에 시험용 송장인지 남겨 결과 화면이 송장 QR을 그릴지 정합니다.
  await createBatch(c.env.DB, 1, { staff: actor, note: `시범 주문 ${order.orderNo}${ownTracking ? "" : GENERATED_MARK}`, now });
  // 결과 화면은 주소(/demo/r/<키>)로 보냅니다. 새로고침해도 시범 주문이 또 생기지 않고, 나중에 다시 열 수 있습니다.
  return c.redirect(`/demo/r/${key}`, 303);
});

/** 시범 주문 결과·진행 화면. 키를 가진 사람만 열 수 있고, 새로고침하면 진행 상태가 갱신됩니다. */
demoPages.get("/r/:key", async (c) => {
  const key = c.req.param("key");
  if (!KEY_PATTERN.test(key)) return c.json({ error: "찾을 수 없습니다." }, 404);
  const actor = await demoActor(key);
  const row = await c.env.DB.prepare(
    `SELECT o.order_no, o.tracking_no, o.shipped_at, m.current_media_id IS NOT NULL AS has_media, m.first_viewed_at
     FROM orders o JOIN messages m ON m.order_id = o.id WHERE o.created_by = ?`,
  )
    .bind(actor)
    .first<{ order_no: string; tracking_no: string; shipped_at: number | null; has_media: number; first_viewed_at: number | null }>();
  const card = await c.env.DB.prepare(
    `SELECT c.qr_token, c.short_code, b.note FROM cards c JOIN card_batches b ON b.id = c.batch_id WHERE b.created_by = ? ORDER BY c.created_at LIMIT 1`,
  )
    .bind(actor)
    .first<{ qr_token: string; short_code: string; note: string | null }>();
  if (!row || !card) return c.json({ error: "찾을 수 없습니다." }, 404);
  const cfg = loadConfig(c.env);
  const base = c.env.PUBLIC_BASE_URL.replace(/\/+$/, "");
  const qrUrl = cardUrl(base, card.qr_token);
  const startUrl = `${base}/start?order=${encodeURIComponent(row.order_no)}`;
  const packUrl = `${base}/demo/pack/${key}`;
  const t = row.tracking_no;
  const generated = (card.note ?? "").endsWith(GENERATED_MARK);
  const trackingShown = /^\d{11}$/.test(t) ? `${t.slice(0, 3)}-${t.slice(3, 7)}-${t.slice(7)}` : t;
  return c.html(
    <DemoResultPage
      cfg={cfg}
      orderNo={row.order_no}
      startUrl={startUrl}
      startQrSvg={qrSvg(startUrl)}
      packUrl={packUrl}
      packQrSvg={qrSvg(packUrl)}
      trackingNo={trackingShown}
      trackingQrSvg={generated ? qrSvg(t) : null}
      cardCode={card.short_code}
      labelUrl={`/demo/r/${key}/label`}
      qrUrl={qrUrl}
      qrSvg={qrSvg(qrUrl)}
      progress={{ uploaded: !!row.has_media, packed: row.shipped_at !== null, viewed: row.first_viewed_at !== null }}
    />,
  );
});

/**
 * 시범 카드 1장을 라벨 프린터(Xprinter, 40x30mm)로 시험 인쇄하는 화면.
 * 관리 화면의 "인쇄하기"와 같은 라벨 화면을 씁니다. ?w=&h=(mm)로 크기를 바꿀 수 있어요.
 */
demoPages.get("/r/:key/label", async (c) => {
  const key = c.req.param("key");
  if (!KEY_PATTERN.test(key)) return c.json({ error: "찾을 수 없습니다." }, 404);
  const actor = await demoActor(key);
  const card = await c.env.DB.prepare(
    `SELECT c.qr_token, c.short_code FROM cards c JOIN card_batches b ON b.id = c.batch_id WHERE b.created_by = ? ORDER BY c.created_at LIMIT 1`,
  )
    .bind(actor)
    .first<{ qr_token: string; short_code: string }>();
  if (!card) return c.json({ error: "찾을 수 없습니다." }, 404);
  const base = c.env.PUBLIC_BASE_URL.replace(/\/+$/, "");
  c.header("Cache-Control", "no-store");
  return c.html(
    <LabelsPrintPage cards={[{ url: cardUrl(base, card.qr_token), code: card.short_code }]} size={parseLabelSize(c.req.query("w"), c.req.query("h"))} brand={loadConfig(c.env).brandName} />,
  );
});
