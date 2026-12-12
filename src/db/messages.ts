import { eventStatement } from "./events";
import { hashPin, PIN_PATTERN, sha256Hex } from "../lib/hash";
import { TOKEN_PATTERN } from "../lib/random";

export const MAX_UPLOADS_PER_MESSAGE = 10;
/** tus 업로드 주소 수명(6시간)이 지나도록 끝나지 않은 업로드는 실패로 봅니다. */
export const STALE_UPLOAD_MS = 6 * 3600_000;

export interface MessageRow {
  id: string;
  order_id: string;
  status: "awaiting_upload" | "processing" | "ready" | "hidden" | "expired";
  sender_name: string | null;
  recipient_label: string | null;
  text: string | null;
  pin_hash: string | null;
  current_media_id: string | null;
  consent_version: string | null;
  consented_at: number | null;
  first_viewed_at: number | null;
  delete_at: number | null;
  deleted_at: number | null;
  recipient_name: string;
}

export interface MediaRow {
  id: string;
  message_id: string;
  kind: "video" | "audio";
  stream_uid: string | null;
  r2_key: string | null;
  duration_s: number | null;
  size_bytes: number | null;
  status: "uploading" | "processing" | "ready" | "failed" | "deleted";
  created_at: number;
}

export async function findByUploadToken(db: D1Database, token: string): Promise<MessageRow | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  return db
    .prepare(
      `SELECT m.id, m.order_id, m.status, m.sender_name, m.recipient_label, m.text, m.pin_hash, m.current_media_id,
              m.consent_version, m.consented_at, m.first_viewed_at, m.delete_at, m.deleted_at, o.recipient_name
       FROM messages m JOIN orders o ON o.id = m.order_id
       WHERE m.upload_token_hash = ?`,
    )
    .bind(await sha256Hex(token))
    .first<MessageRow>();
}

export async function getMedia(db: D1Database, id: string): Promise<MediaRow | null> {
  return db.prepare(`SELECT * FROM media WHERE id = ?`).bind(id).first<MediaRow>();
}

export async function latestPendingMedia(db: D1Database, messageId: string): Promise<MediaRow | null> {
  return db
    .prepare(`SELECT * FROM media WHERE message_id = ? AND status IN ('uploading','processing') ORDER BY created_at DESC LIMIT 1`)
    .bind(messageId)
    .first<MediaRow>();
}

/** 보내는 분이 더 바꿀 수 없는 이유. null이면 수정 가능. */
export function lockReason(m: Pick<MessageRow, "status" | "first_viewed_at" | "deleted_at" | "delete_at">, now = Date.now()): string | null {
  if (m.deleted_at || m.status === "expired" || (m.delete_at !== null && m.delete_at <= now)) return "보관 기간이 끝나 삭제된 메시지입니다.";
  if (m.status === "hidden") return "이 메시지는 숨김 처리되었습니다. 매장으로 문의해 주세요.";
  if (m.first_viewed_at) return "받는 분이 이미 메시지를 열어 보셔서 더 바꿀 수 없습니다.";
  return null;
}

export interface DetailsInput {
  senderName: string;
  recipientLabel: string;
  text: string;
  /** undefined: 그대로, "": PIN 끄기, "1234": 설정 */
  pin?: string;
  consentVersion: string;
}

export const LIMITS = { senderName: 20, recipientLabel: 20, text: 80 };

function clean(s: string, max: number): string {
  // 제어 문자 제거, 공백 정리
  return s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export async function saveDetails(db: D1Database, msg: MessageRow, input: DetailsInput, now = Date.now()): Promise<{ ok: true } | { ok: false; error: string }> {
  const locked = lockReason(msg);
  if (locked) return { ok: false, error: locked };
  const senderName = clean(input.senderName ?? "", LIMITS.senderName);
  if (!senderName) return { ok: false, error: "보내는 분 이름을 적어 주세요." };
  const recipientLabel = clean(input.recipientLabel ?? "", LIMITS.recipientLabel) || null;
  const text = clean(input.text ?? "", LIMITS.text) || null;
  let pinHash = msg.pin_hash;
  if (input.pin !== undefined) {
    if (input.pin === "") pinHash = null;
    else if (!PIN_PATTERN.test(input.pin)) return { ok: false, error: "비밀번호는 숫자 4자리로 정해 주세요." };
    else pinHash = await hashPin(input.pin);
  }
  await db.batch([
    db
      .prepare(
        `UPDATE messages SET sender_name = ?, recipient_label = ?, text = ?, pin_hash = ?,
           consent_version = ?, consented_at = COALESCE(consented_at, ?), updated_at = ?
         WHERE id = ? AND first_viewed_at IS NULL`,
      )
      .bind(senderName, recipientLabel, text, pinHash, input.consentVersion, now, now, msg.id),
    eventStatement(db, { type: "message.details_saved", actor: "sender", messageId: msg.id, orderId: msg.order_id, detail: { pin: pinHash ? "on" : "off" } }, now),
  ]);
  return { ok: true };
}

export async function uploadAllowed(db: D1Database, msg: MessageRow): Promise<string | null> {
  const locked = lockReason(msg);
  if (locked) return locked;
  if (!msg.consented_at) return "먼저 이름을 적고 동의해 주세요.";
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM media WHERE message_id = ?`).bind(msg.id).first<{ n: number }>();
  if ((row?.n ?? 0) >= MAX_UPLOADS_PER_MESSAGE) return "다시 올리기 횟수를 모두 쓰셨습니다. 매장으로 문의해 주세요.";
  return null;
}

/** 새 업로드 시작. 이전에 끝나지 않은 업로드는 실패 처리합니다(한 번에 하나만). */
export async function addPendingMedia(
  db: D1Database,
  msg: MessageRow,
  m: { kind: "video" | "audio"; streamUid?: string; r2Key?: string; sizeBytes: number },
  now = Date.now(),
): Promise<string> {
  const id = crypto.randomUUID();
  await db.batch([
    db.prepare(`UPDATE media SET status = 'failed' WHERE message_id = ? AND status IN ('uploading','processing')`).bind(msg.id),
    db
      .prepare(`INSERT INTO media (id, message_id, kind, stream_uid, r2_key, size_bytes, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'uploading', ?)`)
      .bind(id, msg.id, m.kind, m.streamUid ?? null, m.r2Key ?? null, m.sizeBytes, now),
    db
      .prepare(`UPDATE messages SET status = CASE WHEN current_media_id IS NULL THEN 'processing' ELSE status END, updated_at = ? WHERE id = ?`)
      .bind(now, msg.id),
    eventStatement(db, { type: "media.upload_started", actor: "sender", messageId: msg.id, orderId: msg.order_id, detail: { kind: m.kind, mediaId: id, size: m.sizeBytes } }, now),
  ]);
  return id;
}

export async function markProcessing(db: D1Database, mediaId: string): Promise<void> {
  await db.prepare(`UPDATE media SET status = 'processing' WHERE id = ? AND status = 'uploading'`).bind(mediaId).run();
}

/**
 * 변환 완료: 이 파일을 현재 메시지로 지정. 받는 분이 이미 열어 본 뒤라면 바꾸지 않습니다.
 * 반환값은 이제 필요 없어진 이전 파일. 저장소에서 지운 뒤 markMediaDeleted를 부릅니다.
 * (지우기에 실패해도 '현재가 아닌 ready 파일'은 보관기간 정리 작업이 다시 지웁니다.)
 */
export async function markReady(db: D1Database, mediaId: string, durationS: number | null, now = Date.now()): Promise<MediaRow | null> {
  const media = await getMedia(db, mediaId);
  if (!media || media.status === "ready" || media.status === "deleted") return null;
  const msg = await db
    .prepare(`SELECT id, order_id, current_media_id, first_viewed_at FROM messages WHERE id = ?`)
    .bind(media.message_id)
    .first<{ id: string; order_id: string; current_media_id: string | null; first_viewed_at: number | null }>();
  if (!msg) return null;
  if (msg.first_viewed_at) {
    await db.prepare(`UPDATE media SET status = 'failed' WHERE id = ?`).bind(mediaId).run();
    return media;
  }
  const previous = msg.current_media_id ? await getMedia(db, msg.current_media_id) : null;
  await db.batch([
    db.prepare(`UPDATE media SET status = 'ready', ready_at = ?, duration_s = ? WHERE id = ?`).bind(now, durationS, mediaId),
    db
      .prepare(`UPDATE messages SET current_media_id = ?, status = 'ready', updated_at = ? WHERE id = ? AND first_viewed_at IS NULL`)
      .bind(mediaId, now, msg.id),
    eventStatement(db, { type: "media.ready", actor: "system", messageId: msg.id, orderId: msg.order_id, detail: { mediaId, durationS } }, now),
  ]);
  return previous;
}

export async function markFailed(db: D1Database, mediaId: string, reason: string, now = Date.now()): Promise<void> {
  const media = await getMedia(db, mediaId);
  if (!media || media.status === "ready" || media.status === "deleted") return;
  await db.batch([
    db.prepare(`UPDATE media SET status = 'failed' WHERE id = ?`).bind(mediaId),
    db
      .prepare(`UPDATE messages SET status = CASE WHEN current_media_id IS NULL THEN 'awaiting_upload' ELSE status END, updated_at = ? WHERE id = ?`)
      .bind(now, media.message_id),
    eventStatement(db, { type: "media.failed", actor: "system", messageId: media.message_id, detail: { mediaId, reason } }, now),
  ]);
}

export async function findMediaByStreamUid(db: D1Database, uid: string): Promise<MediaRow | null> {
  return db.prepare(`SELECT * FROM media WHERE stream_uid = ?`).bind(uid).first<MediaRow>();
}

export async function markMediaDeleted(db: D1Database, mediaId: string, now = Date.now()): Promise<void> {
  await db.prepare(`UPDATE media SET status = 'deleted', deleted_at = ? WHERE id = ?`).bind(now, mediaId).run();
}
