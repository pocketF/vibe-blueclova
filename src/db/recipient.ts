/** 받는 분: QR 카드 → 주문 → 메시지 */
import type { ServiceConfig } from "../config";
import { computeDeleteAt } from "../lib/retention";
import { TOKEN_PATTERN } from "../lib/random";
import { verifyPin } from "../lib/hash";
import { eventStatement } from "./events";

export const PIN_MAX_FAILURES = 5;
export const PIN_LOCK_MS = 10 * 60 * 1000;

export interface CardView {
  card_id: string;
  card_status: "unused" | "linked" | "void";
  order_id: string | null;
  shipped_at: number | null;
  message_id: string | null;
  status: "awaiting_upload" | "processing" | "ready" | "hidden" | "expired" | null;
  sender_name: string | null;
  recipient_label: string | null;
  text: string | null;
  pin_hash: string | null;
  pin_failures: number;
  pin_locked_until: number | null;
  current_media_id: string | null;
  first_viewed_at: number | null;
  delete_at: number | null;
  deleted_at: number | null;
}

export async function findCard(db: D1Database, qrToken: string): Promise<CardView | null> {
  if (!TOKEN_PATTERN.test(qrToken)) return null;
  return db
    .prepare(
      `SELECT c.id AS card_id, c.status AS card_status, c.order_id, o.shipped_at,
              m.id AS message_id, m.status, m.sender_name, m.recipient_label, m.text, m.pin_hash,
              COALESCE(m.pin_failures, 0) AS pin_failures, m.pin_locked_until, m.current_media_id, m.first_viewed_at, m.delete_at, m.deleted_at
       FROM cards c
       LEFT JOIN orders o ON o.id = c.order_id
       LEFT JOIN messages m ON m.order_id = c.order_id
       WHERE c.qr_token = ?`,
    )
    .bind(qrToken)
    .first<CardView>();
}

export type ViewState =
  | "unknown" // 없는 카드
  | "void" // 교체·폐기된 카드
  | "unlinked" // 아직 주문에 연결 안 된 카드
  | "preparing" // 메시지 준비 중(업로드 전·변환 중)
  | "hidden"
  | "expired"
  | "ready";

export function viewState(v: CardView | null, now = Date.now()): ViewState {
  if (!v) return "unknown";
  if (v.card_status === "void") return "void";
  if (v.card_status === "unused" || !v.message_id) return "unlinked";
  // 삭제 기한이 지났으면 정리 작업이 아직 안 돌았어도 보여 주지 않습니다.
  if (v.deleted_at || v.status === "expired" || (v.delete_at !== null && v.delete_at <= now)) return "expired";
  if (v.status === "hidden") return "hidden";
  if (!v.current_media_id) return "preparing";
  return "ready";
}

export type PinResult = { ok: true } | { ok: false; error: string; lockedUntil?: number; remaining?: number };

/**
 * PIN 확인. 5번 틀리면 10분 잠금. 잠금 시간이 지나면 다시 5번 기회.
 * 검증 전에 DB에서 "시도 1회"를 원자적으로 예약하므로, 동시에 여러 요청을 보내도
 * 잠금 창마다 최대 5번만 검증합니다.
 */
export async function checkPin(db: D1Database, v: CardView, pin: string, now = Date.now()): Promise<PinResult> {
  if (!v.pin_hash || !v.message_id) return { ok: true };
  const reserved = await db
    .prepare(
      `UPDATE messages SET
         pin_failures = CASE WHEN pin_locked_until IS NOT NULL AND pin_locked_until <= ?1 THEN 1 ELSE pin_failures + 1 END,
         pin_locked_until = CASE WHEN pin_locked_until IS NOT NULL AND pin_locked_until <= ?1 THEN NULL ELSE pin_locked_until END
       WHERE id = ?2
         AND ((pin_locked_until IS NOT NULL AND pin_locked_until <= ?1)
              OR (pin_locked_until IS NULL AND pin_failures < ?3))
       RETURNING pin_failures`,
    )
    .bind(now, v.message_id, PIN_MAX_FAILURES)
    .first<{ pin_failures: number }>();
  if (!reserved) {
    return { ok: false, error: "비밀번호를 여러 번 틀려 잠시 잠겼어요. 10분 뒤 다시 시도해 주세요.", lockedUntil: v.pin_locked_until ?? now + PIN_LOCK_MS };
  }
  if (/^\d{4}$/.test(pin) && (await verifyPin(pin, v.pin_hash))) {
    await db.prepare(`UPDATE messages SET pin_failures = 0, pin_locked_until = NULL WHERE id = ?`).bind(v.message_id).run();
    return { ok: true };
  }
  const failures = reserved.pin_failures;
  const locked = failures >= PIN_MAX_FAILURES;
  if (locked) {
    await db.prepare(`UPDATE messages SET pin_failures = 0, pin_locked_until = ? WHERE id = ?`).bind(now + PIN_LOCK_MS, v.message_id).run();
  }
  await eventStatement(db, { type: "pin.failed", actor: "recipient", messageId: v.message_id, orderId: v.order_id, detail: { failures, locked } }, now).run();
  if (locked) return { ok: false, error: "비밀번호를 여러 번 틀려 10분 동안 잠겼어요.", lockedUntil: now + PIN_LOCK_MS };
  return { ok: false, error: `비밀번호가 맞지 않아요. (${PIN_MAX_FAILURES - failures}번 남음)`, remaining: PIN_MAX_FAILURES - failures };
}

/** 처음 재생: 보관 기한을 "첫 재생 + 30일"로 정합니다. 이미 열린 메시지는 그대로. */
/** 첫 열람 기록. 읽어 둔 current_media_id가 그대로일 때만 기록합니다(그 사이 교체됐다면 false). */
export async function markFirstView(db: D1Database, v: CardView, cfg: ServiceConfig, now = Date.now()): Promise<boolean> {
  if (v.first_viewed_at || !v.message_id) return false;
  const deleteAt = computeDeleteAt({ shippedAt: v.shipped_at, firstViewedAt: now }, cfg);
  const res = await db
    .prepare(`UPDATE messages SET first_viewed_at = ?, delete_at = ?, updated_at = ? WHERE id = ? AND first_viewed_at IS NULL AND current_media_id = ? AND (delete_at IS NULL OR delete_at > ?)`)
    .bind(now, deleteAt, now, v.message_id, v.current_media_id, now)
    .run();
  if (!res.meta.changes) return false;
  await eventStatement(db, { type: "message.first_viewed", actor: "recipient", messageId: v.message_id, orderId: v.order_id, cardId: v.card_id }, now).run();
  return true;
}
