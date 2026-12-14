import { Hono } from "hono";
import { loadConfig } from "../config";
import { attachCandidates, attachTracking, CAFE24_DEMO_SCOPE, linkCard, orderScope, lookupTracking, packList, parseCardInput, type PackRow } from "../db/pack";
import type { AppBindings } from "../env";
import { maskName } from "../lib/invoice";
import { trackingTail } from "../lib/scan";
import { kstDate, normalizeDate } from "../lib/time";
import { PackPage } from "../pages/pack";

/** /admin/pack (화면) — adminPages 아래에 붙어 로그인·출처 검사를 함께 받습니다. */
export const packPage = new Hono<AppBindings>();
packPage.get("/", (c) => {
  c.header("Cache-Control", "no-store");
  return c.html(<PackPage staff={c.get("staff").email} />);
});

/**
 * 스캔 화면이 부르는 API. 관리 화면은 /api/admin/pack(전체 주문),
 * 시험 사이트의 시범 포장 화면은 /api/demo/pack/<참가자 키>에 붙고, 앞 단계에서 packScope를 정해
 * 그 참가자가 만든 시범 주문·카드만 다룹니다.
 */
export function makePackApi() {
const packApi = new Hono<AppBindings>();
const scopeOf = (c: { get: (k: "packScope") => string | undefined }) => ({ createdBy: c.get("packScope") });

packApi.get("/list", async (c) => {
  const date = normalizeDate(c.req.query("date") ?? "") ?? kstDate();
  const rows = await packList(c.env.DB, date, scopeOf(c));
  return c.json({
    date,
    total: rows.length,
    linked: rows.filter((r) => r.card_code).length,
    orders: rows.map((r) => ({
      id: r.id,
      recipientName: maskName(r.recipient_name),
      hint: r.recipient_hint,
      trackingLast4: trackingTail(r.tracking_no),
      cardCode: r.card_code,
      uploaded: !!r.has_media,
    })),
  });
});

packApi.post("/lookup", async (c) => {
  const body = await c.req.json<{ tracking?: unknown }>().catch(() => ({}) as { tracking?: unknown });
  const r = await lookupTracking(c.env.DB, typeof body.tracking === "string" ? body.tracking : "", scopeOf(c));
  if (!r.ok) {
    if (r.code !== "not_video") return c.json(r, 400);
    // 처음 보는 송장: 붙일 수 있는 주문(카드 없고 출고 전)을 함께 돌려주면 직원이 받는 분 이름을 눌러 붙입니다.
    const cands = await attachCandidates(c.env.DB, scopeOf(c));
    if (!cands.length) return c.json(r, 404);
    return c.json(
      {
        ok: false,
        code: "unknown_tracking",
        error: "처음 보는 송장이에요",
        candidates: cands.map((x) => ({
          id: x.id,
          recipientName: maskName(x.recipient_name),
          hint: x.recipient_hint,
          orderTail: x.order_no.slice(-4),
          trackingLast4: trackingTail(x.tracking_no),
          uploaded: !!x.has_media,
        })),
      },
      404,
    );
  }
  return c.json(orderJson(r.order));
});

packApi.post("/attach", async (c) => {
  const body = await c.req.json<{ orderId?: unknown; tracking?: unknown }>().catch(() => ({}) as Record<string, unknown>);
  if (typeof body.orderId !== "string" || typeof body.tracking !== "string") return c.json({ ok: false, code: "bad_input", error: "잘못된 요청입니다." }, 400);
  const r = await attachTracking(
    c.env.DB,
    { orderId: body.orderId, tracking: body.tracking },
    { staff: c.get("staff").email, createdBy: scopeOf(c).createdBy, today: kstDate() },
  );
  if (!r.ok) return c.json(r, r.code === "bad_input" ? 400 : 409);
  return c.json(orderJson(r.order));
});

function orderJson(o: PackRow) {
  return {
    ok: true,
    order: {
      id: o.id,
      recipientName: maskName(o.recipient_name),
      hint: o.recipient_hint,
      trackingLast4: trackingTail(o.tracking_no),
      shipDate: o.ship_date,
      cardCode: o.card_code,
      uploaded: !!o.has_media,
    },
  };
}

packApi.post("/link", async (c) => {
  const body = await c.req.json<{ orderId?: unknown; card?: unknown; replace?: unknown; tracking?: unknown }>().catch(() => ({}) as Record<string, unknown>);
  if (typeof body.orderId !== "string" || typeof body.card !== "string") return c.json({ ok: false, code: "bad_input", error: "잘못된 요청입니다." }, 400);
  const scope = scopeOf(c);
  if (scope.createdBy && !(await inScope(c.env.DB, body.orderId, body.card, scope.createdBy))) {
    return c.json({ ok: false, code: "unknown_card", error: "시범 주문과 시범 카드끼리만 연결할 수 있어요." }, 409);
  }
  const r = await linkCard(
    c.env.DB,
    { orderId: body.orderId, card: body.card, replace: body.replace === true, tracking: typeof body.tracking === "string" ? body.tracking : null },
    { staff: c.get("staff").email, cfg: loadConfig(c.env) },
  );
  return c.json(r, r.ok ? 200 : 409);
});
return packApi;
}

export const packApi = makePackApi();

/** 범위 제한(시범 포장): 주문과 카드(묶음)가 모두 같은 생성자일 때만 */
async function inScope(db: D1Database, orderId: string, card: string, createdBy: string): Promise<boolean> {
  const sc = orderScope("", createdBy);
  const order = await db.prepare(`SELECT 1 FROM orders WHERE id = ?${sc.sql}`).bind(orderId, ...sc.binds).first();
  if (!order) return false;
  const parsed = parseCardInput(card);
  if (!parsed) return true; // 형식 오류는 linkCard가 알맞은 문구로 돌려줍니다.
  const row = await db
    .prepare(
      `SELECT b.created_by FROM cards c JOIN card_batches b ON b.id = c.batch_id WHERE ${parsed.qrToken ? "c.qr_token" : "c.short_code"} = ?`,
    )
    .bind(parsed.qrToken ?? parsed.shortCode)
    .first<{ created_by: string }>();
  if (!row) return true;
  return createdBy === CAFE24_DEMO_SCOPE ? row.created_by.startsWith("demo:") : row.created_by === createdBy;
}
