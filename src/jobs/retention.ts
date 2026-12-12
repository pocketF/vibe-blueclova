/**
 * 보관기간 정리 작업(매시 실행). 한 번에 처리량을 제한하고, 남은 일은 다음 실행이 이어받습니다.
 * 1. 삭제 안내 문자: 삭제 N일 전, 보낸 분(주문자)께 한 번
 * 2. 기한이 지난 메시지: 파일(Stream·R2) 삭제 후 메시지의 개인 정보(이름·문구·PIN·주문자 번호)를 지움
 * 3. 남은 파일 청소: 현재 메시지가 아닌 파일, 실패한 지 1시간 지난 파일, 하루 넘게 끝나지 않은 업로드
 *    (업로드 도중 지워졌다가 파일 쓰기가 늦게 끝나면, 완료 처리가 그 파일을 다시 지웁니다)
 * 파일 삭제가 실패하면 그 메시지는 삭제 완료로 표시하지 않고 다음 실행에서 다시 시도합니다.
 */
import { loadConfig } from "../config";
import { eventStatement } from "../db/events";
import type { MediaRow } from "../db/messages";
import type { Env } from "../env";
import { unseal } from "../lib/sealed";
import { kstDate } from "../lib/time";
import { deleteMediaFile } from "../media";
import { smsSender, type SmsSender } from "../sms";
import { pruneVerifyAttempts } from "../db/start";

const DAY = 86_400_000;
/** 이보다 오래 업로드·변환 중인 파일은 버려진 것으로 봅니다. */
export const STALE_UPLOAD_MS = DAY;
/** 실패 처리된 파일은 이만큼 지난 뒤 청소합니다(아직 끝나지 않은 파일 쓰기와 겹치지 않게). */
export const FAILED_GRACE_MS = 60 * 60 * 1000;

export interface RetentionLimits {
  notices: number;
  messages: number;
  media: number;
}
const DEFAULT_LIMITS: RetentionLimits = { notices: 50, messages: 50, media: 100 };

export interface RetentionReport {
  noticesSent: number;
  noticesFailed: number;
  messagesExpired: number;
  mediaDeleted: number;
  errors: number;
}

export async function runRetention(
  env: Env,
  now = Date.now(),
  limits: RetentionLimits = DEFAULT_LIMITS,
  sms: SmsSender = smsSender(env),
): Promise<RetentionReport> {
  const report: RetentionReport = { noticesSent: 0, noticesFailed: 0, messagesExpired: 0, mediaDeleted: 0, errors: 0 };
  await sendDeletionNotices(env, sms, now, limits.notices, report);
  await expireMessages(env, now, limits.messages, report);
  await sweepMedia(env, now, limits.media, report);
  await pruneVerifyAttempts(env.DB, now).catch((e) => {
    report.errors++;
    console.error("확인 시도 기록 청소 실패", e);
  });
  return report;
}

async function sendDeletionNotices(env: Env, sms: SmsSender, now: number, limit: number, report: RetentionReport) {
  if (!sms.enabled) return; // 발송 업체가 정해지기 전에는 건너뜀(표시도 남기지 않아, 켜면 대상이 그대로 남아 있음)
  const cfg = loadConfig(env);
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.order_id, m.delete_at, o.buyer_phone_enc
     FROM messages m JOIN orders o ON o.id = m.order_id
     WHERE m.deleted_at IS NULL AND m.deletion_notice_sent_at IS NULL AND m.current_media_id IS NOT NULL
       AND m.delete_at IS NOT NULL AND m.delete_at > ?1 AND m.delete_at - ?2 <= ?1
     ORDER BY m.delete_at LIMIT ?3`,
  )
    .bind(now, cfg.deletionNoticeDays * DAY, limit)
    .all<{ id: string; order_id: string; delete_at: number; buyer_phone_enc: string | null }>();
  for (const r of results) {
    // 먼저 "보냄"으로 선점해 두 실행이 겹쳐도 한 번만 보냅니다. 실패하면 되돌려 다음에 다시.
    const claim = await env.DB.prepare(`UPDATE messages SET deletion_notice_sent_at = ? WHERE id = ? AND deletion_notice_sent_at IS NULL`)
      .bind(now, r.id)
      .run();
    if (!claim.meta.changes) continue;
    let result: { ok: boolean; error?: string };
    try {
      if (!r.buyer_phone_enc) throw new Error("no_phone");
      const to = await unseal(r.buyer_phone_enc, env.DATA_KEY);
      const head = cfg.brandName ? `[${cfg.brandName}] ` : "";
      const text = `${head}꽃과 함께 보내신 영상·음성 메시지가 ${kstDate(r.delete_at)}에 삭제됩니다. 간직하시려면 처음 받으신 링크에서 미리 내려받아 주세요.`;
      result = await sms.send({ to, text, kind: "deletion_notice" });
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message : "error" };
    }
    if (result.ok) {
      report.noticesSent++;
      await eventStatement(env.DB, { type: "sms.deletion_notice", actor: "system", messageId: r.id, orderId: r.order_id, detail: { provider: sms.name } }, now).run();
    } else {
      report.noticesFailed++;
      await env.DB.batch([
        env.DB.prepare(`UPDATE messages SET deletion_notice_sent_at = NULL WHERE id = ? AND deletion_notice_sent_at = ?`).bind(r.id, now),
        eventStatement(env.DB, { type: "sms.failed", actor: "system", messageId: r.id, orderId: r.order_id, detail: { kind: "deletion_notice", error: result.error } }, now),
      ]);
    }
  }
}

async function deleteFiles(env: Env, files: MediaRow[], report: RetentionReport): Promise<boolean> {
  let ok = true;
  for (const f of files) {
    try {
      await deleteMediaFile(env, f);
      report.mediaDeleted++;
    } catch (e) {
      console.error("media delete failed", f.id, e);
      report.errors++;
      ok = false;
    }
  }
  return ok;
}

async function expireMessages(env: Env, now: number, limit: number, report: RetentionReport) {
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.order_id FROM messages m
     WHERE m.deleted_at IS NULL AND m.delete_at IS NOT NULL AND m.delete_at <= ?
     ORDER BY m.delete_at LIMIT ?`,
  )
    .bind(now, limit)
    .all<{ id: string; order_id: string }>();
  for (const msg of results) {
    // 기한이 지나면 받는 분·보낸 분 화면이 이미 막혀 있어(만료 판정), 이 사이 새 파일이 붙지 않습니다.
    const { results: files } = await env.DB.prepare(`SELECT * FROM media WHERE message_id = ? AND status != 'deleted'`).bind(msg.id).all<MediaRow>();
    if (!(await deleteFiles(env, files, report))) continue;
    const done = await env.DB.batch([
      env.DB.prepare(
        `UPDATE messages SET status = 'expired', deleted_at = ?1, updated_at = ?1,
           sender_name = NULL, recipient_label = NULL, text = NULL, pin_hash = NULL
         WHERE id = ?2 AND deleted_at IS NULL AND delete_at <= ?1
           AND NOT EXISTS (SELECT 1 FROM media WHERE message_id = ?2 AND status != 'deleted')`,
      ).bind(now, msg.id),
      env.DB.prepare(
        `UPDATE orders SET buyer_phone_enc = NULL
         WHERE id = ?1 AND EXISTS (SELECT 1 FROM messages WHERE order_id = ?1 AND deleted_at = ?2)`,
      ).bind(msg.order_id, now),
      eventStatement(env.DB, { type: "message.expired", actor: "system", messageId: msg.id, orderId: msg.order_id, detail: { files: files.length } }, now),
    ]);
    if (done[0]!.meta.changes) report.messagesExpired++;
  }
}

async function sweepMedia(env: Env, now: number, limit: number, report: RetentionReport) {
  // 현재 메시지가 아닌 파일(교체된 이전 파일, 실패한 업로드, 오래 멈춘 업로드), 그리고 이미 삭제된 메시지에 남은 파일 전부
  const { results } = await env.DB.prepare(
    `SELECT f.* FROM media f JOIN messages m ON m.id = f.message_id
     WHERE (m.deleted_at IS NOT NULL OR m.current_media_id IS NULL OR m.current_media_id != f.id)
       AND (f.status = 'ready'
         OR (f.status = 'failed' AND f.created_at < ?)
         OR (f.status IN ('uploading','processing') AND f.created_at < ?))
     ORDER BY f.created_at LIMIT ?`,
  )
    .bind(now - FAILED_GRACE_MS, now - STALE_UPLOAD_MS, limit)
    .all<MediaRow>();
  for (const f of results) {
    if (f.status === "uploading" || f.status === "processing") {
      // 늦게 끝나더라도 markReady가 실패 상태를 보고 무시·정리합니다.
      // 현재 파일이 아닐 때만(완료 처리가 방금 이 파일로 교체했다면 건너뜀). 실패로 바꾼 뒤에는 완료 처리가 교체할 수 없습니다.
      const r = await env.DB.prepare(
        `UPDATE media SET status = 'failed' WHERE id = ?1 AND status IN ('uploading','processing')
           AND NOT EXISTS (SELECT 1 FROM messages WHERE id = ?2 AND current_media_id = ?1 AND deleted_at IS NULL)`,
      )
        .bind(f.id, f.message_id)
        .run();
      if (!r.meta.changes) continue;
    }
    await deleteFiles(env, [f], report);
  }
}
