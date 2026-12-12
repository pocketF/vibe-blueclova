/**
 * 보관기간 정리 작업(매시 실행). 한 번에 처리량을 제한하고, 남은 일은 다음 실행이 이어받습니다.
 * 1. 안내 문자(주문자께 각 한 번): 첫 재생 알림, 삭제 N일 전 안내, 출고일까지 미업로드 안내
 *    (카페24 연결 토큰도 여기서 미리 갱신)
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
import { keepAlive } from "../cafe24/auth";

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
const DEFAULT_LIMITS: RetentionLimits = { notices: 40, messages: 50, media: 100 };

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
  smsOverride?: SmsSender,
): Promise<RetentionReport> {
  const report: RetentionReport = { noticesSent: 0, noticesFailed: 0, messagesExpired: 0, mediaDeleted: 0, errors: 0 };
  // 문자 설정이 잘못돼도 삭제는 계속되어야 하므로, 여기서 실패하면 문자만 건너뜁니다.
  let sms: SmsSender | null = smsOverride ?? null;
  if (!sms) {
    try {
      sms = smsSender(env);
    } catch (e) {
      report.errors++;
      console.error("문자 설정 오류", e);
    }
  }
  await keepAlive(env, now).catch((e) => {
    report.errors++;
    console.error("카페24 토큰 갱신 실패", e);
  });
  if (sms) {
    await sendAllNotices(env, sms, now, limits.notices, report).catch((e) => {
      report.errors++;
      console.error("안내 문자 단계 실패", e);
    });
  }
  await expireMessages(env, now, limits.messages, report);
  await sweepMedia(env, now, limits.media, report);
  await pruneVerifyAttempts(env.DB, now).catch((e) => {
    report.errors++;
    console.error("확인 시도 기록 청소 실패", e);
  });
  return report;
}

interface NoticeTarget {
  id: string;
  order_id: string;
  order_no: string;
  recipient_name: string;
  delete_at: number | null;
  buyer_phone_enc: string | null;
}

type NoticeKind = "deletion_notice" | "first_view_notice" | "upload_reminder";
const NOTICE_COLUMN: Record<NoticeKind, string> = {
  deletion_notice: "deletion_notice_sent_at",
  first_view_notice: "first_view_notice_sent_at",
  upload_reminder: "upload_reminder_sent_at",
};

/** 보내는 분이 다시 들어올 고정 링크(주문번호 미리 채움) */
function startLink(env: Env, orderNo: string): string {
  return `${env.PUBLIC_BASE_URL.replace(/\/+$/, "")}/start?order=${encodeURIComponent(orderNo)}`;
}

function noticeText(env: Env, kind: NoticeKind, r: NoticeTarget): string {
  const cfg = loadConfig(env);
  const head = cfg.brandName ? `[${cfg.brandName}] ` : "";
  const link = startLink(env, r.order_no);
  switch (kind) {
    case "deletion_notice":
      return `${head}꽃과 함께 보내신 영상·음성 메시지가 ${kstDate(r.delete_at!)}에 삭제됩니다. 간직하시려면 아래에서 주문 확인 후 미리 내려받아 주세요.\n${link}`;
    case "first_view_notice":
      return `${head}${r.recipient_name}님이 꽃과 함께 보내신 메시지를 열어 보셨어요. 메시지는 ${kstDate(r.delete_at!)}까지 보관되며, 아래에서 내려받으실 수 있어요.\n${link}`;
    case "upload_reminder":
      return `${head}오늘 ${r.recipient_name}님께 꽃이 출발합니다. 아직 영상·음성 메시지를 올리지 않으셨어요. 꽃이 도착한 뒤에 올리셔도 카드 QR로 바로 보실 수 있어요.\n${link}`;
  }
}

/** 첫 재생 알림은 이 시간 안에 연 것만(발송을 나중에 켰을 때 지난 일까지 한꺼번에 보내지 않게) */
const FIRST_VIEW_NOTICE_WINDOW_MS = DAY;
/** 미업로드 안내는 출고일 오전 9시(한국 시간)부터 */
const UPLOAD_REMINDER_KST_HOUR = 9;

function kstHour(ms: number): number {
  return new Date(ms + 9 * 3600_000).getUTCHours();
}

async function noticeTargets(env: Env, kind: NoticeKind, now: number, limit: number): Promise<NoticeTarget[]> {
  const cfg = loadConfig(env);
  const cols = `m.id, m.order_id, o.order_no, o.recipient_name, m.delete_at, o.buyer_phone_enc
     FROM messages m JOIN orders o ON o.id = m.order_id`;
  let stmt: D1PreparedStatement;
  if (kind === "deletion_notice") {
    stmt = env.DB.prepare(
      `SELECT ${cols}
       WHERE m.deleted_at IS NULL AND m.deletion_notice_sent_at IS NULL AND m.current_media_id IS NOT NULL
         AND m.delete_at IS NOT NULL AND m.delete_at > ?1 AND m.delete_at - ?2 <= ?1
       ORDER BY m.delete_at LIMIT ?3`,
    ).bind(now, cfg.deletionNoticeDays * DAY, limit);
  } else if (kind === "first_view_notice") {
    stmt = env.DB.prepare(
      `SELECT ${cols}
       WHERE m.deleted_at IS NULL AND m.first_view_notice_sent_at IS NULL AND m.first_viewed_at IS NOT NULL
         AND m.first_viewed_at > ?1 - ?2 AND m.delete_at > ?1
       ORDER BY m.first_viewed_at LIMIT ?3`,
    ).bind(now, FIRST_VIEW_NOTICE_WINDOW_MS, limit);
  } else {
    if (kstHour(now) < UPLOAD_REMINDER_KST_HOUR) return [];
    // 출고일 당일, 올린 파일도 올리는 중인 파일도 없는 주문
    stmt = env.DB.prepare(
      `SELECT ${cols}
       WHERE m.deleted_at IS NULL AND m.upload_reminder_sent_at IS NULL AND m.current_media_id IS NULL
         AND o.ship_date = ?1 AND m.status = 'awaiting_upload'
         AND NOT EXISTS (SELECT 1 FROM media f WHERE f.message_id = m.id AND f.status IN ('uploading','processing','ready'))
       ORDER BY o.created_at LIMIT ?2`,
    ).bind(kstDate(now), limit);
  }
  return (await stmt.all<NoticeTarget>()).results;
}

async function sendNotices(env: Env, sms: SmsSender, kind: NoticeKind, now: number, limit: number, report: RetentionReport) {
  const column = NOTICE_COLUMN[kind];
  for (const r of await noticeTargets(env, kind, now, limit)) {
    // 먼저 "보냄"으로 선점해 두 실행이 겹쳐도 한 번만 보냅니다. 실패하면 되돌려 다음에 다시.
    const claim = await env.DB.prepare(`UPDATE messages SET ${column} = ? WHERE id = ? AND ${column} IS NULL`).bind(now, r.id).run();
    if (!claim.meta.changes) continue;
    let result: { ok: boolean; error?: string; providerId?: string };
    try {
      if (!r.buyer_phone_enc) throw new Error("no_phone");
      const to = await unseal(r.buyer_phone_enc, env.DATA_KEY);
      result = await sms.send({ to, text: noticeText(env, kind, r), kind });
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message.slice(0, 120) : "error" };
    }
    if (result.ok) {
      report.noticesSent++;
      await eventStatement(env.DB, { type: `sms.${kind}`, actor: "system", messageId: r.id, orderId: r.order_id, detail: { provider: sms.name, id: result.providerId ?? null } }, now).run();
    } else {
      report.noticesFailed++;
      await env.DB.batch([
        env.DB.prepare(`UPDATE messages SET ${column} = NULL WHERE id = ? AND ${column} = ?`).bind(r.id, now),
        eventStatement(env.DB, { type: "sms.failed", actor: "system", messageId: r.id, orderId: r.order_id, detail: { kind, error: result.error } }, now),
      ]);
    }
  }
}

async function sendAllNotices(env: Env, sms: SmsSender, now: number, limit: number, report: RetentionReport) {
  // 발송 업체가 꺼져 있거나 아직 연결 전이면 건너뜀(표시도 남기지 않아, 켜면 대상이 그대로 남아 있음)
  if (!sms.enabled) return;
  if (sms.ready && !(await sms.ready())) return;
  for (const kind of ["first_view_notice", "deletion_notice", "upload_reminder"] as const) {
    await sendNotices(env, sms, kind, now, limit, report);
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
