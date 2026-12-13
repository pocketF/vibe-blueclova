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
  tracking_no: string | null;
  ship_date: string | null;
  card_code: string | null;
  message_status: string;
  has_media: number;
}

/** createdBy: 시험 사이트의 시범 포장 화면은 시범 주문만 봅니다. */
export async function packList(db: D1Database, shipDate: string, opts: { createdBy?: string } = {}): Promise<PackRow[]> {
  const { results } = await db
    .prepare(
      `SELECT o.id, o.order_no, o.recipient_name, o.tracking_no, o.ship_date, c.short_code AS card_code,
              m.status AS message_status, (m.current_media_id IS NOT NULL) AS has_media
       FROM orders o JOIN messages m ON m.order_id = o.id
       LEFT JOIN cards c ON c.order_id = o.id AND c.status = 'linked'
       WHERE o.ship_date = ?${opts.createdBy ? " AND o.created_by = ?" : ""}
       ORDER BY (c.id IS NOT NULL), o.recipient_name`,
    )
    .bind(...(opts.createdBy ? [shipDate, opts.createdBy] : [shipDate]))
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
      `SELECT o.id, o.order_no, o.recipient_name, o.tracking_no, o.ship_date, c.short_code AS card_code,
              m.status AS message_status, (m.current_media_id IS NOT NULL) AS has_media
       FROM orders o JOIN messages m ON m.order_id = o.id
       LEFT JOIN cards c ON c.order_id = o.id AND c.status = 'linked'
       WHERE o.tracking_no = ?${opts.createdBy ? " AND o.created_by = ?" : ""}`,
    )
    .bind(...(opts.createdBy ? [tracking, opts.createdBy] : [tracking]))
    .first<PackRow>();
  if (!order) return { ok: false, code: "not_video", error: "영상카드 대상이 아닌 송장이에요. 카드를 넣지 마세요." };
  return { ok: true, order };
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
  conflict: "다른 기기에서 같은 카드를 방금 썼어요. 다른 카드를 쓰세요.",
};

export async function linkCard(
  db: D1Database,
  input: { orderId: string; card: string; replace?: boolean },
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
      `SELECT o.id, o.shipped_at, m.id AS message_id, m.first_viewed_at, c.id AS live_card_id, c.short_code AS live_code
       FROM orders o JOIN messages m ON m.order_id = o.id
       LEFT JOIN cards c ON c.order_id = o.id AND c.status = 'linked'
       WHERE o.id = ?`,
    )
    .bind(input.orderId)
    .first<{ id: string; shipped_at: number | null; message_id: string; first_viewed_at: number | null; live_card_id: string | null; live_code: string | null }>();
  if (!order) return { ok: false, code: "unknown_order", error: MSG.unknown_order };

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
