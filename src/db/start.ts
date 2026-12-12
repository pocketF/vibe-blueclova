/**
 * 고정 링크(/start): 카페24 주문 알림톡에는 주문마다 다른 링크를 넣을 수 없으므로,
 * 보내는 분이 주문번호와 주문자 휴대폰 번호를 입력해 자기 주문의 업로드 화면을 엽니다.
 * 주문번호는 짐작할 수 있으므로 틀린 시도 횟수를 주문번호별·IP별로 제한합니다.
 */
import { eventStatement } from "./events";
import { normalizeMobile } from "../lib/phone";
import { unseal } from "../lib/sealed";

/** 같은 주문번호로 이 횟수만큼 틀리면 잠깐 막습니다. */
export const ORDER_MAX_FAILURES = 5;
export const ORDER_WINDOW_MS = 30 * 60_000;
export const ORDER_LOCK_MS = 30 * 60_000;
/** 같은 IP에서 여러 주문번호를 바꿔 가며 시도하는 경우 */
export const IP_MAX_FAILURES = 20;
export const IP_WINDOW_MS = 60 * 60_000;
export const IP_LOCK_MS = 60 * 60_000;

export type VerifyResult =
  | { ok: true; orderId: string; messageId: string; tokenHash: string }
  | { ok: false; reason: "invalid_input" | "mismatch" | "locked" };

/** 주문번호 비교용: 공백·하이픈을 빼고 대문자로 */
export function normalizeOrderNo(input: string): string {
  return input.replace(/[\s-]/g, "").toUpperCase();
}

/**
 * 시도 1번을 먼저 "예약"합니다(실패한 것으로 미리 셈). 확인 전에 원자적으로 세므로
 * 동시에 여러 요청이 들어와도 한도를 넘지 못합니다. 한도를 넘은 시도는 잠금을 걸고 거절합니다.
 * 맞으면 예약을 되돌립니다(주문번호 기록 삭제, IP는 1 감소).
 */
function reserveStatement(db: D1Database, key: string, max: number, windowMs: number, lockMs: number, now: number): D1PreparedStatement {
  // 창(window)이 지났으면 1부터 다시 셉니다. DO UPDATE 안의 열 이름은 갱신 전 값입니다.
  return db
    .prepare(
      `INSERT INTO verify_attempts (key, failures, window_start, locked_until) VALUES (?1, 1, ?2, CASE WHEN 1 > ?4 THEN ?2 + ?5 END)
       ON CONFLICT(key) DO UPDATE SET
         failures = CASE WHEN window_start <= ?2 - ?3 THEN 1 ELSE failures + 1 END,
         window_start = CASE WHEN window_start <= ?2 - ?3 THEN ?2 ELSE window_start END,
         locked_until = CASE
           WHEN locked_until > ?2 THEN locked_until
           WHEN window_start > ?2 - ?3 AND failures + 1 > ?4 THEN ?2 + ?5
           ELSE NULL END
       RETURNING locked_until`,
    )
    .bind(key, now, windowMs, max, lockMs);
}

function refundStatement(db: D1Database, key: string): D1PreparedStatement {
  return db.prepare(`UPDATE verify_attempts SET failures = max(failures - 1, 0) WHERE key = ?`).bind(key);
}

export async function verifyBuyer(
  db: D1Database,
  input: { orderNo: string; phone: string; ipHash: string },
  dataKey: string,
  now = Date.now(),
): Promise<VerifyResult> {
  const orderNo = normalizeOrderNo(input.orderNo ?? "");
  const phone = normalizeMobile(input.phone ?? "");
  if (!orderNo || orderNo.length > 40 || !phone) return { ok: false, reason: "invalid_input" };

  const orderKey = `o:${orderNo}`;
  const ipKey = `ip:${input.ipHash}`;
  // IP를 먼저 예약합니다. 막힌 IP는 주문번호 쪽 횟수를 쓰지 못하게(남의 주문을 잠그는 데 쓰이지 않게) 여기서 끝냅니다.
  const ipLock = await reserveStatement(db, ipKey, IP_MAX_FAILURES, IP_WINDOW_MS, IP_LOCK_MS, now).first<number | null>("locked_until");
  if ((ipLock ?? 0) > now) return { ok: false, reason: "locked" };
  const orderLock = await reserveStatement(db, orderKey, ORDER_MAX_FAILURES, ORDER_WINDOW_MS, ORDER_LOCK_MS, now).first<number | null>("locked_until");
  if ((orderLock ?? 0) > now) {
    // 이미 잠긴 주문번호에 대한 시도는 확인하지 않았으므로 IP 횟수는 돌려줍니다.
    await refundStatement(db, ipKey).run();
    return { ok: false, reason: "locked" };
  }

  const { results } = await db
    .prepare(
      `SELECT o.id AS order_id, o.buyer_phone_enc, m.id AS message_id, m.upload_token_hash
       FROM orders o JOIN messages m ON m.order_id = o.id
       WHERE upper(replace(replace(o.order_no, '-', ''), ' ', '')) = ? LIMIT 2`,
    )
    .bind(orderNo)
    .all<{ order_id: string; buyer_phone_enc: string | null; message_id: string; upload_token_hash: string }>();

  // 번호가 같아 보이는 주문이 둘이면(형식만 다른 주문번호) 어느 쪽인지 모르므로 열지 않습니다.
  const row = results.length === 1 ? results[0]! : null;
  let match = false;
  if (row?.buyer_phone_enc) {
    try {
      match = (await unseal(row.buyer_phone_enc, dataKey)) === phone;
    } catch (err) {
      console.error("주문자 번호 복호화 실패", err);
    }
  }

  if (!row || !match) return { ok: false, reason: "mismatch" }; // 예약해 둔 실패가 그대로 남습니다.

  await db.batch([
    db.prepare(`DELETE FROM verify_attempts WHERE key = ?`).bind(orderKey),
    refundStatement(db, ipKey),
    eventStatement(db, { type: "start.verified", actor: "sender", orderId: row.order_id, messageId: row.message_id }, now),
  ]);
  return { ok: true, orderId: row.order_id, messageId: row.message_id, tokenHash: row.upload_token_hash };
}

/** 오래된 시도 기록 청소(보관기간 정리 작업에서 호출) */
export async function pruneVerifyAttempts(db: D1Database, now = Date.now()): Promise<void> {
  const horizon = now - Math.max(ORDER_WINDOW_MS, IP_WINDOW_MS);
  await db
    .prepare(`DELETE FROM verify_attempts WHERE window_start < ?1 AND (locked_until IS NULL OR locked_until < ?2)`)
    .bind(horizon, now)
    .run();
}
