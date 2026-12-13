import { eventStatement } from "./events";
import { CARD_TOKEN_PATTERN, normalizeShortCode, randomCardToken, randomShortCode } from "../lib/random";

export const MAX_BATCH = 2000;

export interface BatchRow {
  id: string;
  quantity: number;
  note: string | null;
  created_at: number;
  created_by: string;
  unused: number;
  linked: number;
  void: number;
}

/**
 * QR 스티커 묶음 발급. 코드가 겹치면(극히 드묾) 그 장만 새로 뽑습니다.
 */
export async function createBatch(
  db: D1Database,
  quantity: number,
  ctx: { staff: string; note?: string | null; now?: number },
): Promise<string> {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_BATCH) {
    throw new RangeError(`수량은 1~${MAX_BATCH}장 사이로 입력해 주세요.`);
  }
  const now = ctx.now ?? Date.now();
  const batchId = crypto.randomUUID();
  await db
    .prepare(`INSERT INTO card_batches (id, quantity, note, created_at, created_by) VALUES (?, ?, ?, ?, ?)`)
    .bind(batchId, quantity, ctx.note?.trim().slice(0, 100) || null, now, ctx.staff)
    .run();

  const insert = db.prepare(
    `INSERT OR IGNORE INTO cards (id, batch_id, qr_token, short_code, created_at) VALUES (?, ?, ?, ?, ?)`,
  );
  let remaining = quantity;
  for (let attempt = 0; remaining > 0 && attempt < 5; attempt++) {
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < remaining; i++) {
      stmts.push(insert.bind(crypto.randomUUID(), batchId, randomCardToken(), randomShortCode(), now));
    }
    // D1 batch는 한 번에 너무 많으면 무거우므로 나눠 보냅니다.
    for (let i = 0; i < stmts.length; i += 200) await db.batch(stmts.slice(i, i + 200));
    const row = await db.prepare(`SELECT COUNT(*) AS n FROM cards WHERE batch_id = ?`).bind(batchId).first<{ n: number }>();
    remaining = quantity - (row?.n ?? 0);
  }
  if (remaining > 0) throw new Error("코드 생성에 실패했습니다. 다시 시도해 주세요.");
  await eventStatement(db, { type: "card_batch.created", actor: ctx.staff, detail: { batchId, quantity } }, now).run();
  return batchId;
}

export async function listBatches(db: D1Database): Promise<BatchRow[]> {
  const { results } = await db
    .prepare(
      `SELECT b.id, b.quantity, b.note, b.created_at, b.created_by,
              SUM(c.status = 'unused') AS unused, SUM(c.status = 'linked') AS linked, SUM(c.status = 'void') AS void
       FROM card_batches b LEFT JOIN cards c ON c.batch_id = b.id
       GROUP BY b.id ORDER BY b.created_at DESC LIMIT 100`,
    )
    .all<BatchRow>();
  return results;
}

/**
 * 카드 QR에 담는 주소. 새 12자 토큰은 "HTTPS://도메인/토큰"처럼 모두 대문자로 만들어
 * QR 대문자 영숫자 모드로 짧게 담습니다(주소의 scheme·도메인은 대소문자를 가리지 않음).
 * 예전 22자 토큰은 …/c/토큰 그대로입니다.
 */
export function cardUrl(baseUrl: string, qrToken: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  if (CARD_TOKEN_PATTERN.test(qrToken)) return `${base.toUpperCase()}/${qrToken}`;
  return `${base}/c/${qrToken}`;
}

/**
 * 라벨 프린터 프로그램(P-touch Editor, BarTender 등)에 넣는 CSV.
 * 각 줄: 번호, 짧은 코드, QR 주소. 프로그램에서 "QR 주소" 열을 QR 코드로 지정합니다.
 * 엑셀에서 한글이 깨지지 않도록 BOM을 붙입니다.
 */
export async function exportBatchCsv(db: D1Database, batchId: string, baseUrl: string): Promise<string | null> {
  const results = await unusedCards(db, batchId);
  if (!results) return null;
  const lines = ["번호,코드,QR주소"];
  results.forEach((c, i) => lines.push(`${i + 1},${c.short_code},${cardUrl(baseUrl, c.qr_token)}`));
  return `﻿${lines.join("\r\n")}\r\n`;
}

export type VoidResult = { ok: true } | { ok: false; error: string };

/**
 * 쓰기 전 카드 폐기(인쇄 불량·분실). 이미 주문에 연결된 카드는 받는 분 손에 있을 수 있으므로
 * 여기서는 막고, 포장 화면의 "카드 바꾸기"로만 교체합니다.
 */
export async function voidCardByShortCode(
  db: D1Database,
  input: string,
  ctx: { staff: string; reason?: string; now?: number },
): Promise<VoidResult> {
  const code = normalizeShortCode(input);
  if (!code) return { ok: false, error: "코드 형식이 올바르지 않습니다(예: A7K2-9QXM)." };
  const card = await db
    .prepare(`SELECT id, status, order_id FROM cards WHERE short_code = ?`)
    .bind(code)
    .first<{ id: string; status: string; order_id: string | null }>();
  if (!card) return { ok: false, error: "없는 카드 코드입니다." };
  if (card.status === "void") return { ok: false, error: "이미 폐기된 카드입니다." };
  if (card.status === "linked") {
    return { ok: false, error: "주문에 연결된 카드입니다. 교체는 포장 화면의 '카드 바꾸기'를 쓰세요." };
  }
  const now = ctx.now ?? Date.now();
  await db.batch([
    db.prepare(`UPDATE cards SET status = 'void', voided_at = ? WHERE id = ? AND status = 'unused'`).bind(now, card.id),
    eventStatement(db, { type: "card.voided", actor: ctx.staff, cardId: card.id, orderId: card.order_id, detail: { reason: ctx.reason ?? null } }, now),
  ]);
  return { ok: true };
}

export async function unusedCards(db: D1Database, batchId: string): Promise<{ qr_token: string; short_code: string }[] | null> {
  const batch = await db.prepare(`SELECT id FROM card_batches WHERE id = ?`).bind(batchId).first();
  if (!batch) return null;
  const { results } = await db
    .prepare(`SELECT qr_token, short_code FROM cards WHERE batch_id = ? AND status = 'unused' ORDER BY short_code`)
    .bind(batchId)
    .all<{ qr_token: string; short_code: string }>();
  return results;
}
