import { eventStatement } from "./events";
import { hashPin, PIN_PATTERN, sha256Hex } from "../lib/hash";
import { TOKEN_PATTERN } from "../lib/random";

export const MAX_UPLOADS_PER_MESSAGE = 10;
/** 실패한 시도까지 포함한 전체 상한(끝까지 못 올라간 시도는 위 횟수에 세지 않음, 무한 생성만 막음). */
export const MAX_UPLOAD_ATTEMPTS_PER_MESSAGE = 30;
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
  width?: number | null;
  height?: number | null;
  status: "uploading" | "processing" | "ready" | "failed" | "deleted";
  created_at: number;
}

const MESSAGE_COLUMNS = `m.id, m.order_id, m.status, m.sender_name, m.recipient_label, m.text, m.pin_hash, m.current_media_id,
              m.consent_version, m.consented_at, m.first_viewed_at, m.delete_at, m.deleted_at, o.recipient_name`;

export async function findByUploadToken(db: D1Database, token: string): Promise<MessageRow | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  return db
    .prepare(
      `SELECT ${MESSAGE_COLUMNS}
       FROM messages m JOIN orders o ON o.id = m.order_id
       WHERE m.upload_token_hash = ?`,
    )
    .bind(await sha256Hex(token))
    .first<MessageRow>();
}

/** 고정 링크 확인용: 메시지 ID로 찾고, 서명 확인에 쓰는 현재 업로드 토큰 해시도 함께 돌려줍니다. */
export async function findByMessageId(db: D1Database, id: string): Promise<(MessageRow & { upload_token_hash: string }) | null> {
  return db
    .prepare(
      `SELECT ${MESSAGE_COLUMNS}, m.upload_token_hash
       FROM messages m JOIN orders o ON o.id = m.order_id
       WHERE m.id = ?`,
    )
    .bind(id)
    .first<MessageRow & { upload_token_hash: string }>();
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
  // PIN 해시 계산 중에 받는 분이 열었거나 보관 기간이 끝났을 수 있어, 저장 조건을 한 문장에서 다시 확인합니다.
  const saved = await db
    .prepare(
      `UPDATE messages SET sender_name = ?1, recipient_label = ?2, text = ?3, pin_hash = ?4,
         consent_version = ?5, consented_at = COALESCE(consented_at, ?6), updated_at = ?6
       WHERE id = ?7 AND first_viewed_at IS NULL AND deleted_at IS NULL AND (delete_at IS NULL OR delete_at > ?6)`,
    )
    .bind(senderName, recipientLabel, text, pinHash, input.consentVersion, now, msg.id)
    .run();
  if (!saved.meta.changes) return { ok: false, error: "이제 메시지를 바꿀 수 없습니다. 화면을 새로 고쳐 주세요." };
  await eventStatement(db, { type: "message.details_saved", actor: "sender", messageId: msg.id, orderId: msg.order_id, detail: { pin: pinHash ? "on" : "off" } }, now).run();
  return { ok: true };
}

export async function uploadAllowed(db: D1Database, msg: MessageRow): Promise<string | null> {
  const locked = lockReason(msg);
  if (locked) return locked;
  if (!msg.consented_at) return "먼저 이름을 적고 동의해 주세요.";
  // 휴대폰 망 문제 등으로 끝까지 못 올라간 시도는 다시 올리기 횟수에 세지 않습니다.
  // 한 번이라도 준비 완료된 업로드(ready_at 있음, 나중에 지워져도)와 지금 진행 중인 것만 셉니다.
  // 실패한 시도가 정리 작업으로 'deleted'가 되어도 ready_at이 없으니 세지 않습니다.
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n, SUM(CASE WHEN ready_at IS NOT NULL OR status IN ('uploading','processing') THEN 1 ELSE 0 END) AS counted FROM media WHERE message_id = ?`,
    )
    .bind(msg.id)
    .first<{ n: number; counted: number | null }>();
  if ((row?.counted ?? 0) >= MAX_UPLOADS_PER_MESSAGE || (row?.n ?? 0) >= MAX_UPLOAD_ATTEMPTS_PER_MESSAGE) {
    return "다시 올리기 횟수를 모두 쓰셨습니다. 매장으로 문의해 주세요.";
  }
  return null;
}

/**
 * 새 업로드 시작. 이전에 끝나지 않은 업로드는 실패 처리합니다(한 번에 하나만).
 * 메시지가 그 사이 만료·삭제됐으면 아무것도 만들지 않고 null을 돌려줍니다(호출한 쪽이 만든 파일을 지웁니다).
 */
export async function addPendingMedia(
  db: D1Database,
  msg: MessageRow,
  m: { kind: "video" | "audio"; streamUid?: string; r2Key?: string; sizeBytes: number },
  now = Date.now(),
): Promise<string | null> {
  const id = crypto.randomUUID();
  const [inserted] = await db.batch([
    db
      .prepare(
        `INSERT INTO media (id, message_id, kind, stream_uid, r2_key, size_bytes, status, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, 'uploading', ?7 FROM messages
         WHERE id = ?2 AND deleted_at IS NULL AND first_viewed_at IS NULL AND (delete_at IS NULL OR delete_at > ?7)`,
      )
      .bind(id, msg.id, m.kind, m.streamUid ?? null, m.r2Key ?? null, m.sizeBytes, now),
    db
      .prepare(
        `UPDATE media SET status = 'failed'
         WHERE message_id = ?1 AND id != ?2 AND status IN ('uploading','processing') AND EXISTS (SELECT 1 FROM media WHERE id = ?2)`,
      )
      .bind(msg.id, id),
    db
      .prepare(
        `UPDATE messages SET status = CASE WHEN current_media_id IS NULL THEN 'processing' ELSE status END, updated_at = ?1
         WHERE id = ?2 AND EXISTS (SELECT 1 FROM media WHERE id = ?3)`,
      )
      .bind(now, msg.id, id),
  ]);
  if (!inserted!.meta.changes) return null;
  await eventStatement(db, { type: "media.upload_started", actor: "sender", messageId: msg.id, orderId: msg.order_id, detail: { kind: m.kind, mediaId: id, size: m.sizeBytes } }, now).run();
  return id;
}

export async function markProcessing(db: D1Database, mediaId: string): Promise<void> {
  await db.prepare(`UPDATE media SET status = 'processing' WHERE id = ? AND status = 'uploading'`).bind(mediaId).run();
}

async function isCurrent(db: D1Database, messageId: string, mediaId: string): Promise<boolean> {
  const row = await db.prepare(`SELECT 1 AS x FROM messages WHERE id = ? AND current_media_id = ?`).bind(messageId, mediaId).first();
  return !!row;
}

/**
 * 변환 완료: 이 파일을 현재 메시지로 지정합니다.
 * - 아직 유효한 업로드(uploading/processing)일 때만 적용합니다. 새 업로드로 대체되어 failed가 된
 *   예전 업로드의 늦은 완료 알림은 무시합니다.
 * - 받는 분이 이미 열어 본 뒤라면 바꾸지 않습니다.
 * 반환값은 저장소에서 지워야 할 파일들입니다: 교체에 성공하면 이전 파일, 거부되면 이 새 파일.
 * 지운 뒤 markMediaDeleted가 불립니다(지우기에 실패해도 정리 작업이 '현재가 아닌 파일'을 다시 지웁니다).
 */
export async function markReady(db: D1Database, mediaId: string, durationS: number | null, now = Date.now()): Promise<MediaRow[]> {
  const media = await getMedia(db, mediaId);
  if (!media || media.status === "ready") return [];
  // 정리 작업이 업로드 도중 행을 지운 뒤 파일 쓰기가 끝난 경우: 새로 생긴 파일을 다시 지웁니다.
  // 이 삭제가 실패해도 정리 작업이 다시 지우도록 먼저 '실패'(청소 대상)로 되돌려 둡니다.
  if (media.status === "deleted") {
    await db.prepare(`UPDATE media SET status = 'failed', deleted_at = NULL WHERE id = ? AND status = 'deleted'`).bind(mediaId).run();
    return [{ ...media, status: "failed" }];
  }
  if (media.status === "failed") return (await isCurrent(db, media.message_id, mediaId)) ? [] : [media]; // 이미 대체된 업로드: 파일만 정리
  const before = await db
    .prepare(`SELECT id, order_id, current_media_id FROM messages WHERE id = ?`)
    .bind(media.message_id)
    .first<{ id: string; order_id: string; current_media_id: string | null }>();
  if (!before) return [];
  if (before.current_media_id === mediaId) {
    // 다른 처리가 이미 이 파일로 교체함(중복 완료 알림): 상태만 맞추고 아무것도 지우지 않습니다.
    await db
      .prepare(`UPDATE media SET status = 'ready', ready_at = COALESCE(ready_at, ?), duration_s = COALESCE(duration_s, ?) WHERE id = ? AND status IN ('uploading','processing')`)
      .bind(now, durationS, mediaId)
      .run();
    return [];
  }
  // 메시지 교체와 "이 업로드가 아직 유효함" 확인을 한 문장으로: 그 사이 상태가 바뀌면 0행.
  const swapped = await db
    .prepare(
      `UPDATE messages SET current_media_id = ?1, status = 'ready', updated_at = ?2
       WHERE id = ?3 AND first_viewed_at IS NULL
         AND deleted_at IS NULL AND (delete_at IS NULL OR delete_at > ?2)
         AND current_media_id IS ?4
         AND EXISTS (SELECT 1 FROM media WHERE id = ?1 AND message_id = ?3 AND status IN ('uploading','processing'))`,
    )
    .bind(mediaId, now, before.id, before.current_media_id)
    .run();
  if (!swapped.meta.changes) {
    // 같은 파일의 완료 처리가 동시에 두 번 들어와 다른 쪽이 이미 교체했다면: 아무것도 지우지 않습니다.
    if (await isCurrent(db, before.id, mediaId)) return [];
    // 현재 파일이 아닐 때만 실패로 표시하고 정리 대상으로 돌려줍니다(조건으로 현재 파일은 다시 한 번 제외).
    const [rejected] = await db.batch([
      db
        .prepare(
          `UPDATE media SET status = 'failed' WHERE id = ?1 AND status IN ('uploading','processing')
             AND NOT EXISTS (SELECT 1 FROM messages WHERE id = ?2 AND current_media_id = ?1)`,
        )
        .bind(mediaId, before.id),
      eventStatement(db, { type: "media.rejected", actor: "system", messageId: before.id, orderId: before.order_id, detail: { mediaId } }, now),
    ]);
    return rejected!.meta.changes ? [media] : [];
  }
  await db.batch([
    db.prepare(`UPDATE media SET status = 'ready', ready_at = ?, duration_s = ? WHERE id = ?`).bind(now, durationS, mediaId),
    eventStatement(db, { type: "media.ready", actor: "system", messageId: before.id, orderId: before.order_id, detail: { mediaId, durationS } }, now),
  ]);
  const previous = before.current_media_id ? await getMedia(db, before.current_media_id) : null;
  return previous ? [previous] : [];
}

export async function markFailed(db: D1Database, mediaId: string, reason: string, now = Date.now()): Promise<void> {
  const media = await getMedia(db, mediaId);
  if (!media || media.status === "ready" || media.status === "deleted") return;
  await db.batch([
    db.prepare(`UPDATE media SET status = 'failed' WHERE id = ?`).bind(mediaId),
    db
      .prepare(`UPDATE messages SET status = CASE WHEN current_media_id IS NULL THEN 'awaiting_upload' ELSE status END, updated_at = ? WHERE id = ? AND deleted_at IS NULL`)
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

/** 영상 가로·세로 크기 저장(재생 칸 모양용). 알 수 없는 값(0 이하)은 저장하지 않습니다. */
export async function setMediaSize(db: D1Database, mediaId: string, width: number | null | undefined, height: number | null | undefined): Promise<void> {
  if (!width || !height || width <= 0 || height <= 0) return;
  await db.prepare(`UPDATE media SET width = ?, height = ? WHERE id = ?`).bind(Math.round(width), Math.round(height), mediaId).run();
}
