/**
 * 포장 스캔: 영상카드 주문의 송장 → QR 카드 연결.
 * 바쁜 날 직원이 실수하지 않게, 잘못된 연결은 여기서 모두 막고 이유를 짧게 돌려줍니다.
 */
import type { ServiceConfig } from "../config";
import { computeDeleteAt } from "../lib/retention";
import { CARD_TOKEN_PATTERN, normalizeShortCode, TOKEN_PATTERN } from "../lib/random";
import { eventStatement } from "./events";
import { normalizeTracking } from "./orders";

export interface PackRow {
  id: string;
  order_no: string;
  recipient_name: string;
  recipient_hint: string | null;
  tracking_no: string | null;
  ship_date: string | null;
  card_code: string | null;
  message_status: string;
  has_media: number;
}

/**
 * 시험 사이트의 포장 범위. 참가자 하나(created_by)이거나, CAFE24_DEMO_SCOPE면 카페24 실주문번호로 만든 시범 주문 전체
 * (여러 주문을 한 포장 화면에서 고르는 시험용). 관리 화면은 범위 없음.
 */
export const CAFE24_DEMO_SCOPE = "demo-cafe24";
export function orderScope(alias: string, createdBy?: string): { sql: string; binds: string[] } {
  if (!createdBy) return { sql: "", binds: [] };
  if (createdBy === CAFE24_DEMO_SCOPE) return { sql: ` AND ${alias}created_by LIKE 'demo:%' AND ${alias}order_no NOT LIKE 'TEST-%'`, binds: [] };
  return { sql: ` AND ${alias}created_by = ?`, binds: [createdBy] };
}

/** createdBy: 시험 사이트의 시범 포장 화면은 시범 주문만 봅니다. */
export async function packList(db: D1Database, shipDate: string, opts: { createdBy?: string } = {}): Promise<PackRow[]> {
  const { results } = await db
    .prepare(
      `SELECT o.id, o.order_no, o.recipient_name, o.recipient_hint, o.tracking_no, o.ship_date, c.short_code AS card_code,
              m.status AS message_status, (m.current_media_id IS NOT NULL) AS has_media
       FROM orders o JOIN messages m ON m.order_id = o.id
       LEFT JOIN cards c ON c.order_id = o.id AND c.status = 'linked'
       WHERE o.ship_date = ?${orderScope("o.", opts.createdBy).sql}
       ORDER BY (c.id IS NOT NULL), o.recipient_name`,
    )
    .bind(shipDate, ...orderScope("o.", opts.createdBy).binds)
    .all<PackRow>();
  return results;
}

export type LookupResult = { ok: true; order: PackRow } | { ok: false; code: "not_video" | "bad_input"; error: string };

/** 송장 바코드로 영상카드 주문 찾기 */
export async function lookupTracking(db: D1Database, raw: string, opts: { createdBy?: string } = {}): Promise<LookupResult> {
  const tracking = normalizeTracking(raw);
  if (!tracking || !/^[A-Za-z0-9]{6,30}$/.test(tracking)) return { ok: false, code: "bad_input", error: "송장번호를 읽지 못했어요. 다시 찍어 주세요." };
  const order = await db
    .prepare(
      `SELECT o.id, o.order_no, o.recipient_name, o.recipient_hint, o.tracking_no, o.ship_date, c.short_code AS card_code,
              m.status AS message_status, (m.current_media_id IS NOT NULL) AS has_media
       FROM orders o JOIN messages m ON m.order_id = o.id
       LEFT JOIN cards c ON c.order_id = o.id AND c.status = 'linked'
       WHERE o.tracking_no = ?${orderScope("o.", opts.createdBy).sql}`,
    )
    .bind(tracking, ...orderScope("o.", opts.createdBy).binds)
    .first<PackRow>();
  if (!order) return { ok: false, code: "not_video", error: "영상카드 대상이 아닌 송장이에요. 카드를 넣지 마세요." };
  return { ok: true, order };
}

export interface Candidate {
  id: string;
  order_no: string;
  recipient_name: string;
  recipient_hint: string | null;
  tracking_no: string | null;
  has_media: number;
}

/** 처음 보는 송장을 붙일 수 있는 주문: 아직 카드가 없고 출고 전인 최근 30일 영상카드 주문 전부(올린 주문 먼저). 하루 영상 주문은 많아야 수십 건이라 넉넉한 상한(300)만 둡니다. */
export async function attachCandidates(db: D1Database, opts: { createdBy?: string; now?: number } = {}): Promise<Candidate[]> {
  const since = (opts.now ?? Date.now()) - 30 * 86_400_000;
  const { results } = await db
    .prepare(
      `SELECT o.id, o.order_no, o.recipient_name, o.recipient_hint, o.tracking_no, (m.current_media_id IS NOT NULL) AS has_media
       FROM orders o JOIN messages m ON m.order_id = o.id
       WHERE o.shipped_at IS NULL AND o.created_at >= ?
         AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.order_id = o.id AND c.status = 'linked')${orderScope("o.", opts.createdBy).sql}
       ORDER BY has_media DESC, o.created_at DESC LIMIT 300`,
    )
    .bind(since, ...orderScope("o.", opts.createdBy).binds)
    .all<Candidate>();
  return results;
}

export type AttachResult = { ok: true; order: PackRow } | { ok: false; code: "bad_input" | "unknown_order" | "in_use" | "done"; error: string };

/**
 * 포장 중 찍은 송장번호를 고른 주문에 붙입니다. 이 가게는 출고를 다 끝낸 뒤에야 카페24에 송장번호를 넣으므로,
 * 포장 시점에는 송장번호를 모릅니다. 처음 보는 송장이면 직원이 받는 분 이름을 눌러 여기서 연결합니다.
 */
export async function attachTracking(
  db: D1Database,
  input: { orderId: string; tracking: string },
  ctx: { staff: string; createdBy?: string; today: string; now?: number },
): Promise<AttachResult> {
  const now = ctx.now ?? Date.now();
  const tracking = normalizeTracking(input.tracking);
  if (!tracking || !/^[A-Za-z0-9]{6,30}$/.test(tracking)) return { ok: false, code: "bad_input", error: "송장번호를 읽지 못했어요. 다시 찍어 주세요." };
  const other = await db.prepare(`SELECT id FROM orders WHERE tracking_no = ?`).bind(tracking).first<{ id: string }>();
  if (other && other.id !== input.orderId) return { ok: false, code: "in_use", error: "이 송장은 이미 다른 주문에 연결돼 있어요." };
  const upd = await db
    .prepare(
      `UPDATE orders SET tracking_no = ?, ship_date = ?
       WHERE id = ? AND shipped_at IS NULL${orderScope("", ctx.createdBy).sql}
         AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.order_id = orders.id AND c.status = 'linked')`,
    )
    .bind(tracking, ctx.today, input.orderId, ...orderScope("", ctx.createdBy).binds)
    .run()
    .catch((e: unknown) => {
      if (e instanceof Error && /UNIQUE/i.test(e.message)) return null;
      throw e;
    });
  if (upd === null) return { ok: false, code: "in_use", error: "이 송장은 이미 다른 주문에 연결돼 있어요." };
  if (!upd.meta.changes) {
    const exists = await db
      .prepare(`SELECT 1 FROM orders WHERE id = ?${orderScope("", ctx.createdBy).sql}`)
      .bind(input.orderId, ...orderScope("", ctx.createdBy).binds)
      .first();
    return exists
      ? { ok: false, code: "done", error: "이미 카드가 연결된 주문이에요. 목록을 새로고침해 주세요." }
      : { ok: false, code: "unknown_order", error: "주문을 찾지 못했어요. 목록에서 다시 골라 주세요." };
  }
  await eventStatement(db, { type: "order.tracking_attached", actor: ctx.staff, orderId: input.orderId, detail: { tracking } }, now).run();
  const r = await lookupTracking(db, tracking, { createdBy: ctx.createdBy });
  if (!r.ok) return { ok: false, code: "unknown_order", error: "주문을 찾지 못했어요. 목록에서 다시 골라 주세요." };
  return { ok: true, order: r.order };
}

/** QR 주소(…/c/토큰), 토큰, 스티커 8자리 코드 중 무엇이든 받아 카드를 찾습니다. */
export function parseCardInput(raw: string): { qrToken?: string; shortCode?: string } | null {
  const s = raw.trim();
  const m = s.match(/\/c\/([A-Za-z0-9_-]{22}|[0-9A-Z]{12})(?:[?#].*)?$/);
  if (m) return { qrToken: m[1] };
  const short = s.match(/^https?:\/\/[^/\s]+\/([0-9A-Za-z]{12})(?:[?#].*)?$/i);
  if (short) return { qrToken: short[1]!.toUpperCase() };
  if (TOKEN_PATTERN.test(s)) return { qrToken: s };
  if (CARD_TOKEN_PATTERN.test(s.toUpperCase()) && /[A-Za-z]/.test(s)) return { qrToken: s.toUpperCase() };
  const code = normalizeShortCode(s);
  return code ? { shortCode: code } : null;
}

export type LinkError =
  | "bad_card"
  | "unknown_card"
  | "card_void"
  | "card_in_use" // 다른 주문에 이미 연결된 카드
  | "already_linked" // 이 주문에 이미 다른 카드가 있음 (교체하려면 replace)
  | "same_card" // 이미 이 주문에 연결된 그 카드
  | "unknown_order"
  | "tracking_changed" // 송장을 찍고 고른 뒤, 다른 기기가 이 주문에 다른 송장을 붙였음
  | "conflict";

export type LinkResult = { ok: true; cardCode: string; replaced: string | null } | { ok: false; code: LinkError; error: string; cardCode?: string };

const MSG: Record<LinkError, string> = {
  bad_card: "카드 QR을 읽지 못했어요. 다시 찍어 주세요.",
  unknown_card: "우리 매장 카드가 아니에요. 다른 카드를 쓰세요.",
  card_void: "폐기된 카드예요. 다른 카드를 쓰세요.",
  card_in_use: "이미 다른 주문에 쓴 카드예요. 다른 카드를 쓰세요.",
  already_linked: "이 주문에는 이미 카드가 연결돼 있어요.",
  same_card: "이미 이 주문에 연결된 카드예요.",
  unknown_order: "주문을 찾지 못했어요. 목록에서 다시 골라 주세요.",
  tracking_changed: "다른 기기에서 이 주문에 다른 송장을 붙였어요. 송장을 다시 찍어 주세요.",
  conflict: "다른 기기에서 같은 카드를 방금 썼어요. 다른 카드를 쓰세요.",
};

export async function linkCard(
  db: D1Database,
  /** tracking: 송장을 찍어 이 주문을 골랐다면 그 송장 값. 그 사이 주문의 송장이 바뀌었으면 연결하지 않습니다. */
  input: { orderId: string; card: string; replace?: boolean; tracking?: string | null },
  ctx: { staff: string; cfg: ServiceConfig; now?: number },
): Promise<LinkResult> {
  const now = ctx.now ?? Date.now();
  const parsed = parseCardInput(input.card);
  if (!parsed) return { ok: false, code: "bad_card", error: MSG.bad_card };
  const card = await db
    .prepare(`SELECT id, short_code, status, order_id FROM cards WHERE ${parsed.qrToken ? "qr_token" : "short_code"} = ?`)
    .bind(parsed.qrToken ?? parsed.shortCode)
    .first<{ id: string; short_code: string; status: string; order_id: string | null }>();
  if (!card) return { ok: false, code: "unknown_card", error: MSG.unknown_card };
  if (card.status === "void") return { ok: false, code: "card_void", error: MSG.card_void, cardCode: card.short_code };

  const order = await db
    .prepare(
      `SELECT o.id, o.shipped_at, o.tracking_no, m.id AS message_id, m.first_viewed_at, c.id AS live_card_id, c.short_code AS live_code
       FROM orders o JOIN messages m ON m.order_id = o.id
       LEFT JOIN cards c ON c.order_id = o.id AND c.status = 'linked'
       WHERE o.id = ?`,
    )
    .bind(input.orderId)
    .first<{ id: string; shipped_at: number | null; tracking_no: string | null; message_id: string; first_viewed_at: number | null; live_card_id: string | null; live_code: string | null }>();
  if (!order) return { ok: false, code: "unknown_order", error: MSG.unknown_order };
  if (input.tracking && normalizeTracking(input.tracking) !== order.tracking_no) {
    return { ok: false, code: "tracking_changed", error: MSG.tracking_changed };
  }

  if (card.status === "linked") {
    if (card.order_id === order.id) return { ok: false, code: "same_card", error: MSG.same_card, cardCode: card.short_code };
    return { ok: false, code: "card_in_use", error: MSG.card_in_use, cardCode: card.short_code };
  }
  if (order.live_card_id && !input.replace) {
    return { ok: false, code: "already_linked", error: `${MSG.already_linked} (카드 ${order.live_code})`, cardCode: order.live_code ?? undefined };
  }

  // 1) 카드 연결(교체면 이전 카드 폐기와 한 묶음). 카드가 아직 unused일 때만 연결됩니다.
  const linkStmts: D1PreparedStatement[] = [];
  if (order.live_card_id) {
    linkStmts.push(db.prepare(`UPDATE cards SET status = 'void', voided_at = ? WHERE id = ? AND status = 'linked'`).bind(now, order.live_card_id));
  }
  linkStmts.push(
    db
      .prepare(`UPDATE cards SET status = 'linked', order_id = ?, linked_at = ?, linked_by = ? WHERE id = ? AND status = 'unused'`)
      .bind(order.id, now, ctx.staff, card.id),
  );
  const linked = await db.batch(linkStmts);
  if (!linked[linkStmts.length - 1]!.meta.changes) {
    // 그 사이 다른 기기가 이 카드를 썼음: 바꾸려던 이전 카드를 되살리고 실패로 알립니다.
    if (order.live_card_id) {
      await db.prepare(`UPDATE cards SET status = 'linked', voided_at = NULL WHERE id = ? AND status = 'void'`).bind(order.live_card_id).run();
    }
    return { ok: false, code: "conflict", error: MSG.conflict };
  }

  // 2) 출고 시각 = 처음 카드를 연결한 때. 아직 안 열린 메시지는 출고 + 90일 삭제 기한.
  const shippedAt = order.shipped_at ?? now;
  const deleteAt = order.first_viewed_at ? null : computeDeleteAt({ shippedAt, firstViewedAt: null }, ctx.cfg);
  const after: D1PreparedStatement[] = [
    db.prepare(`UPDATE orders SET shipped_at = COALESCE(shipped_at, ?) WHERE id = ?`).bind(now, order.id),
    eventStatement(
      db,
      {
        type: order.live_card_id ? "card.replaced" : "card.linked",
        actor: ctx.staff,
        orderId: order.id,
        messageId: order.message_id,
        cardId: card.id,
        detail: order.live_card_id ? { previous: order.live_code } : undefined,
      },
      now,
    ),
  ];
  if (deleteAt !== null) {
    after.push(db.prepare(`UPDATE messages SET delete_at = COALESCE(delete_at, ?) WHERE id = ? AND first_viewed_at IS NULL`).bind(deleteAt, order.message_id));
  }
  await db.batch(after);
  return { ok: true, cardCode: card.short_code, replaced: order.live_code };
}
