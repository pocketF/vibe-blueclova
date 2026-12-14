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
import { CAFE24_DEMO_SCOPE, linkCard } from "../db/pack";
import { PackPage } from "../pages/pack";
import { qrSvg } from "../lib/qr";
import { kstDate } from "../lib/time";
import { sha256Hex } from "../lib/hash";
import { randomToken } from "../lib/random";
import { computeDeleteAt } from "../lib/retention";
import { DemoBatchPage, DemoFormPage, DemoResultPage } from "../pages/demo";
import { LabelsPrintPage, parseLabelSize } from "../pages/labels";

/** 하루(한국 날짜)에 만들 수 있는 시범 주문 수. 시험 사이트라도 무한히 쌓이지 않게 막습니다. */
export const DEMO_DAILY_LIMIT = 60;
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
demoPages.use("*", demoOnly);
// /demo/prefill은 카페24 주문완료 화면(다른 사이트)에서 폼으로 넘어오는 "미리 채우기"라 저장하는 일이 없어 출처 검사를 하지 않습니다.
demoPages.use("*", (c, next) => (c.req.method === "POST" && c.req.path.replace(/\/+$/, "").endsWith("/demo/prefill") ? next() : sameOriginWrites(c, next)));

// 카페24 주문완료 화면의 "영상 메시지 올리기" 버튼이 ?order=<주문번호>로 엽니다. 번호를 미리 채워 둡니다.
demoPages.get("/", (c) => c.html(<DemoFormPage cfg={loadConfig(c.env)} prefill={{ orderNo: (c.req.query("order") ?? "").trim().slice(0, 40) }} />));

/**
 * 카페24 주문완료 화면의 "영상 메시지 올리기" 버튼이 주문번호와 수령인(이름·전화·주소)을 POST로 보냅니다.
 * 개인정보가 주소창에 남지 않게 GET 대신 POST로 받고, 여기서는 아무것도 저장하지 않고 폼만 채워 보여 줍니다.
 */
demoPages.post("/prefill", async (c) => {
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const str = (k: string, max: number) => (typeof form[k] === "string" ? (form[k] as string).trim().slice(0, max) : "");
  c.header("Cache-Control", "no-store");
  return c.html(
    <DemoFormPage
      cfg={loadConfig(c.env)}
      prefill={{ orderNo: str("orderNo", 40), recipient: str("rname", 40), rphone: str("rphone", 20), raddr: str("raddr", 120) }}
    />,
  );
});

/** 시범 포장 화면: 관리 화면의 포장 스캔과 같은 화면, API만 /api/demo/pack */
demoPages.get("/pack/:key", (c) => {
  const key = c.req.param("key");
  if (key !== "cafe24" && !KEY_PATTERN.test(key)) return c.json({ error: "찾을 수 없습니다." }, 404);
  return c.html(
    <PackPage
      staff="시범"
      api={`/api/demo/pack/${key}`}
      backHref="/demo"
      backLabel="시범 주문"
      manifest={`/demo/pack/${key}/app.webmanifest`}
    />,
  );
});

/** 회사폰 홈 화면에 추가하면 이 포장 화면이 앱처럼 바로 열리도록 하는 설명 파일 */
demoPages.get("/pack/:key/app.webmanifest", (c) => {
  const key = c.req.param("key");
  if (key !== "cafe24" && !KEY_PATTERN.test(key)) return c.json({ error: "찾을 수 없습니다." }, 404);
  c.header("Content-Type", "application/manifest+json; charset=utf-8");
  c.header("Cache-Control", "no-store");
  return c.body(
    JSON.stringify({
      name: "포장 스캔 (시험)",
      short_name: "포장 스캔",
      id: `/demo/pack/${key}`,
      start_url: `/demo/pack/${key}`,
      scope: `/demo/pack/${key}`,
      display: "standalone",
      orientation: "portrait",
      background_color: "#ffffff",
      theme_color: "#ffffff",
      lang: "ko",
      icons: [
        { src: "/assets/pack-192.png", sizes: "192x192", type: "image/png" },
        { src: "/assets/pack-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
      ],
    }),
  );
});

/** /api/demo/pack/<참가자 키>: 로그인 대신 그 참가자로 보고, 그 참가자의 시범 주문·카드만 다룹니다. */
export const demoPackApi = new Hono<AppBindings>();
demoPackApi.use("*", demoOnly, sameOriginWrites);
demoPackApi.use("/:key/*", async (c, next) => {
  const key = c.req.param("key");
  if (key === "cafe24") {
    // 카페24 실주문번호로 만든 시범 주문을 한 화면에서 모두 포장(여러 주문 중 받는 분 고르기 시험)
    c.set("staff", { email: "demo:cafe24" });
    c.set("packScope", CAFE24_DEMO_SCOPE);
    return next();
  }
  if (!KEY_PATTERN.test(key)) return c.json({ error: "찾을 수 없습니다." }, 404);
  const actor = await demoActor(key);
  c.set("staff", { email: actor });
  c.set("packScope", actor);
  await next();
});
demoPackApi.route("/:key", makePackApi());

/** 한국 날짜 기준 오늘 0시(UTC 밀리초) */
export function kstDayStart(now: number): number {
  return Date.parse(`${kstDate(now)}T00:00:00+09:00`);
}

function randomDigits(n: number): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(buf[0]! % 10 ** n).padStart(n, "0");
}

/**
 * 하루 한도는 읽고 비교하지 않고, 한 문장(upsert)으로 n건 자리를 먼저 잡아 동시 요청에도 넘지 않게 합니다.
 * verify_attempts 표를 함께 쓰며, locked_until을 그날 끝으로 두어 정리 작업이 그날 기록을 지우지 않게 합니다.
 * 넘치면 잡은 자리를 바로 돌려놓고 ok=false. 만들다 실패하면 refund()로 돌려놓습니다.
 */
async function reserveQuota(db: D1Database, n: number, now: number) {
  const dayStart = kstDayStart(now);
  const quotaKey = `demo|${kstDate(now)}`;
  const reserved = await db
    .prepare(
      `INSERT INTO verify_attempts (key, failures, window_start, locked_until) VALUES (?1, ?4, ?2, ?3)
       ON CONFLICT(key) DO UPDATE SET failures = failures + ?4
       RETURNING failures`,
    )
    .bind(quotaKey, dayStart, dayStart + 86_400_000, n)
    .first<{ failures: number }>();
  const refund = async (k = n) => {
    if (k > 0) await db.prepare(`UPDATE verify_attempts SET failures = max(failures - ?, 0) WHERE key = ?`).bind(k, quotaKey).run();
  };
  if ((reserved?.failures ?? Infinity) > DEMO_DAILY_LIMIT) {
    await refund();
    return { ok: false as const, refund };
  }
  return { ok: true as const, refund };
}

demoPages.post("/", async (c) => {
  const cfg = loadConfig(c.env);
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const phone = typeof form.phone === "string" ? form.phone.slice(0, 30) : "";
  const recipient = typeof form.recipient === "string" && form.recipient.trim() ? form.recipient.slice(0, 40) : "시험 받는 분";
  // 실물 송장(로젠 바코드·컬리 QR)으로 시험하려면 송장번호를 직접 넣습니다. 비우면 시험용 번호를 만듭니다.
  // 카페24에서 실제로 낸 주문번호로 시험하려면 직접 넣습니다. 비우면 TEST-로 시작하는 번호를 만듭니다.
  const ownOrderNo = typeof form.orderNo === "string" ? form.orderNo.trim().slice(0, 40) : "";
  const ownTracking = typeof form.tracking === "string" ? normalizeTracking(form.tracking.slice(0, 60)) : null;
  const rphone = typeof form.rphone === "string" ? form.rphone.slice(0, 30) : "";
  const raddr = typeof form.raddr === "string" ? form.raddr.slice(0, 200) : "";
  const now = Date.now();

  const quota = await reserveQuota(c.env.DB, 1, now);
  const refund = quota.refund;
  if (!quota.ok) {
    return c.html(<DemoFormPage cfg={cfg} error={`오늘은 시범 주문을 ${DEMO_DAILY_LIMIT}건까지 만들 수 있어요. 내일 다시 해 주세요.`} />, 429);
  }

  const key = randomToken();
  const actor = await demoActor(key);
  let order: Awaited<ReturnType<typeof createOrder>> | null = null;
  let trackingNo = "";
  for (let i = 0; i < 3; i++) {
    const orderNo = ownOrderNo || `TEST-${kstDate(now).replace(/-/g, "")}-${randomDigits(6)}`;
    // 직접 넣지 않았으면 로젠택배 송장처럼 숫자 11자리(시험용은 9로 시작)
    trackingNo = ownTracking ?? `9${randomDigits(10)}`;
    order = await createOrder(
      c.env.DB,
      { orderNo, recipientName: recipient, buyerName: "시범 주문", buyerPhone: phone, shipDate: kstDate(now), trackingNo, recipientPhone: rphone, recipientAddress: raddr },
      { staff: actor, dataKey: c.env.DATA_KEY, now },
    );
    if (order.ok) break;
    if (order.error === "다른 주문에 이미 있는 송장번호입니다." && ownTracking) {
      order = { ok: false, orderNo: order.orderNo, error: "이 송장번호는 이미 다른 시범 주문에 썼어요. 다른 송장으로 해 주세요." };
      break;
    }
    if (order.error === "이미 등록된 주문입니다." && ownOrderNo) {
      order = { ok: false, orderNo: order.orderNo, error: "이 주문번호는 이미 넣었어요. 처음 만든 시범 화면을 이어서 쓰거나 다른 주문번호로 해 주세요." };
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
  // 카페24 실주문번호로 만든 시범 주문은 한 포장 화면(/demo/pack/cafe24)에서 함께 고릅니다.
  const packUrl = row.order_no.startsWith("TEST-") ? `${base}/demo/pack/${key}` : `${base}/demo/pack/cafe24`;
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
 * 시범 카드 1장을 라벨 프린터(Argox, 40x30mm)로 시험 인쇄하는 화면.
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
    <LabelsPrintPage cards={[{ url: cardUrl(base, card.qr_token), code: card.short_code }]} size={parseLabelSize(c.req.query("w"), c.req.query("h"), c.req.query("r"))} brand={loadConfig(c.env).brandName} />,
  );
});

/** 묶음 시험에서 한 번에 만드는 최대 주문·스티커 수 */
export const DEMO_BATCH_MAX = 10;
const PER_ORDER_MARK = " · 주문별 출력";

/**
 * 묶음 시험: 시범 주문 N건(시험용 송장 포함)과 서로 다른 QR 스티커 N장을 한 번에 만듭니다.
 * 스티커와 시험 송장을 라벨 프린터로 뽑아, 포장 화면에서 송장 → 스티커를 찍어 주문과 연결해 보는 용도입니다.
 * 모두 같은 참가자 키에 묶여, 시범 포장 화면은 이 주문·스티커만 다룹니다.
 */
demoPages.post("/batch", async (c) => {
  const cfg = loadConfig(c.env);
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const phone = typeof form.phone === "string" ? form.phone.slice(0, 30) : "";
  const count = Number(typeof form.count === "string" ? form.count : "");
  // premap: 스티커를 미리 뽑아 포장 때 송장 → 스티커로 연결(지금 방식)
  // perorder: 주문마다 그 주문 전용 스티커를 바로 뽑음(만들 때 이미 연결, 포장 스캔 없음)
  const perOrder = form.mode === "perorder";
  if (!Number.isInteger(count) || count < 1 || count > DEMO_BATCH_MAX) {
    return c.html(<DemoFormPage cfg={cfg} batchError={`장수는 1~${DEMO_BATCH_MAX}장으로 넣어 주세요.`} />, 400);
  }
  const now = Date.now();
  const quota = await reserveQuota(c.env.DB, count, now);
  if (!quota.ok) {
    return c.html(<DemoFormPage cfg={cfg} batchError={`오늘 만들 수 있는 시범 주문(${DEMO_DAILY_LIMIT}건)을 넘어요. 장수를 줄이거나 내일 해 주세요.`} />, 429);
  }

  const key = randomToken();
  const actor = await demoActor(key);
  const deleteAt = computeDeleteAt({ shippedAt: now, firstViewedAt: null }, cfg);
  const date = kstDate(now).replace(/-/g, "");
  let made = 0;
  const orderIds: string[] = [];
  for (let n = 1; n <= count; n++) {
    let ok = false;
    for (let i = 0; i < 3 && !ok; i++) {
      const order = await createOrder(
        c.env.DB,
        { orderNo: `TEST-${date}-${randomDigits(6)}`, recipientName: `시험 받는 분 ${n}`, buyerName: "시범 주문", buyerPhone: phone, shipDate: kstDate(now), trackingNo: `9${randomDigits(10)}` },
        { staff: actor, dataKey: c.env.DATA_KEY, now },
      );
      if (order.ok) {
        ok = true;
        orderIds.push(order.orderId);
        await c.env.DB.prepare(`UPDATE messages SET delete_at = ? WHERE order_id = ? AND delete_at IS NULL`).bind(deleteAt, order.orderId).run();
      } else if (order.error !== "이미 등록된 주문입니다." && order.error !== "다른 주문에 이미 있는 송장번호입니다.") {
        // 휴대폰 번호 오류 같은 것은 다시 해도 같으므로 멈춥니다(첫 건에서만 날 수 있음).
        await quota.refund(count - made);
        return c.html(<DemoFormPage cfg={cfg} batchError={order.error} />, 400);
      }
    }
    if (!ok) break;
    made++;
  }
  if (made < count) await quota.refund(count - made);
  if (made === 0) return c.html(<DemoFormPage cfg={cfg} batchError="시범 주문을 만들지 못했어요. 다시 해 주세요." />, 500);
  const batchId = await createBatch(c.env.DB, made, { staff: actor, note: `시범 묶음 ${made}건${perOrder ? PER_ORDER_MARK : ""}`, now });
  if (perOrder) {
    // 주문서마다 출력하는 방식: 만들 때 n번 주문에 n번째 스티커를 바로 연결합니다(포장 스캔과 같은 연결 함수).
    const tokens = await c.env.DB.prepare(`SELECT qr_token FROM cards WHERE batch_id = ? ORDER BY rowid`).bind(batchId).all<{ qr_token: string }>();
    for (let i = 0; i < orderIds.length; i++) {
      await linkCard(c.env.DB, { orderId: orderIds[i]!, card: tokens.results[i]!.qr_token }, { staff: actor, cfg, now });
    }
  }
  return c.redirect(`/demo/b/${key}`, 303);
});

interface BatchRow {
  order_id: string;
  order_no: string;
  tracking_no: string;
  recipient_name: string | null;
  has_media: number;
  first_viewed_at: number | null;
  card_code: string | null;
  card_token: string | null;
}

async function loadBatch(db: D1Database, actor: string) {
  const orders = await db
    .prepare(
      `SELECT o.id AS order_id, o.order_no, o.tracking_no, o.recipient_name, m.current_media_id IS NOT NULL AS has_media, m.first_viewed_at,
              (SELECT c.short_code FROM cards c WHERE c.order_id = o.id AND c.status = 'linked') AS card_code,
              (SELECT c.qr_token FROM cards c WHERE c.order_id = o.id AND c.status = 'linked') AS card_token
       FROM orders o JOIN messages m ON m.order_id = o.id WHERE o.created_by = ? ORDER BY o.created_at, o.rowid`,
    )
    .bind(actor)
    .all<BatchRow>();
  const cards = await db
    .prepare(`SELECT c.qr_token, c.short_code, b.note FROM cards c JOIN card_batches b ON b.id = c.batch_id WHERE b.created_by = ? ORDER BY c.short_code`)
    .bind(actor)
    .all<{ qr_token: string; short_code: string; note: string | null }>();
  const perOrder = (cards.results[0]?.note ?? "").endsWith(PER_ORDER_MARK);
  return { orders: orders.results, cards: cards.results, perOrder };
}

const trackingTail = (t: string) => t.slice(-4);

demoPages.get("/b/:key", async (c) => {
  const key = c.req.param("key");
  if (!KEY_PATTERN.test(key)) return c.json({ error: "찾을 수 없습니다." }, 404);
  const { orders, cards, perOrder } = await loadBatch(c.env.DB, await demoActor(key));
  if (orders.length === 0 || cards.length === 0) return c.json({ error: "찾을 수 없습니다." }, 404);
  const base = c.env.PUBLIC_BASE_URL.replace(/\/+$/, "");
  return c.html(
    <DemoBatchPage
      cfg={loadConfig(c.env)}
      perOrder={perOrder}
      stickersUrl={`/demo/b/${key}/stickers`}
      invoicesUrl={`/demo/b/${key}/invoices`}
      packUrl={`${base}/demo/pack/${key}`}
      packQrSvg={qrSvg(`${base}/demo/pack/${key}`)}
      cardCount={cards.length}
      rows={orders.map((o, i) => ({
        n: i + 1,
        orderNo: o.order_no,
        trackingTail: trackingTail(o.tracking_no),
        startUrl: `${base}/start?order=${encodeURIComponent(o.order_no)}`,
        cardCode: o.card_code,
        cardUrl: o.card_token ? cardUrl(base, o.card_token) : null,
        uploaded: !!o.has_media,
        viewed: o.first_viewed_at !== null,
      }))}
    />,
  );
});

/** 묶음의 QR 스티커 전부(서로 다른 코드)를 라벨 프린터로 인쇄 */
demoPages.get("/b/:key/stickers", async (c) => {
  const key = c.req.param("key");
  if (!KEY_PATTERN.test(key)) return c.json({ error: "찾을 수 없습니다." }, 404);
  const { orders, cards, perOrder } = await loadBatch(c.env.DB, await demoActor(key));
  if (cards.length === 0) return c.json({ error: "찾을 수 없습니다." }, 404);
  const base = c.env.PUBLIC_BASE_URL.replace(/\/+$/, "");
  const brand = loadConfig(c.env).brandName;
  // 주문별 출력: 주문 순서대로, 라벨에 주문 순번과 송장 끝 4자리를 찍어 어느 주문에 붙일지 보이게 합니다.
  const items = perOrder
    ? orders.filter((o) => o.card_token).map((o, i) => ({ url: cardUrl(base, o.card_token!), code: o.card_code ?? "", lines: [brand || "영상 메시지", `${i + 1}번`, trackingTail(o.tracking_no)] }))
    : cards.map((x) => ({ url: cardUrl(base, x.qr_token), code: x.short_code }));
  return c.html(
    <LabelsPrintPage
      title={perOrder ? "주문별 QR 스티커 인쇄" : undefined}
      cards={items}
      size={parseLabelSize(c.req.query("w"), c.req.query("h"), c.req.query("r"))}
      brand={brand}
    />,
  );
});

/** 묶음의 시험 송장(송장번호 QR + 순번)을 같은 라벨 프린터로 인쇄. 실제 송장 대신 포장 화면에서 찍습니다. */
demoPages.get("/b/:key/invoices", async (c) => {
  const key = c.req.param("key");
  if (!KEY_PATTERN.test(key)) return c.json({ error: "찾을 수 없습니다." }, 404);
  const { orders } = await loadBatch(c.env.DB, await demoActor(key));
  if (orders.length === 0) return c.json({ error: "찾을 수 없습니다." }, 404);
  return c.html(
    <LabelsPrintPage
      title="시험 송장 인쇄"
      cards={orders.map((o, i) => ({ url: o.tracking_no, code: "", lines: ["시험 송장", `${i + 1}번`, trackingTail(o.tracking_no)] }))}
      size={parseLabelSize(c.req.query("w"), c.req.query("h"), c.req.query("r"))}
      brand={loadConfig(c.env).brandName}
    />,
  );
});
