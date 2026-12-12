import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import type { Env } from "../src/env";
import { createOrder } from "../src/db/orders";
import { FAILED_GRACE_MS, runRetention, STALE_UPLOAD_MS } from "../src/jobs/retention";
import { addPendingMedia, findByUploadToken, markReady, saveDetails } from "../src/db/messages";
import { deleteMediaFile } from "../src/media";
import type { SmsMessage, SmsSender } from "../src/sms";

const BASE = "https://msg.test";
const DAY = 86400_000;
const LIMITS = { notices: 50, messages: 50, media: 100 };
const testEnv = { ...env, BRAND_NAME: "테스트꽃집" } as Env;
afterEach(() => vi.restoreAllMocks());

async function req(path: string, init?: RequestInit) {
  const ctx = createExecutionContext();
  const res = await app.fetch(new Request(BASE + path, init), testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

let seq = 0;
/** 주문 + 동의 + 음성 업로드까지 마친 메시지 */
async function readyMessage() {
  const o = await createOrder(env.DB, { orderNo: `T-${++seq}`, recipientName: "김받는", buyerPhone: "010-1234-5678" }, { staff: "s", dataKey: env.DATA_KEY });
  if (!o.ok) throw new Error(o.error);
  await req(`/api/u/${o.uploadToken}/details`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ senderName: "이보냄", recipientLabel: "엄마", text: "사랑해요", pin: "1234", consents: { collect: true, overseas: true, responsibility: true } }),
  });
  const r = await req(`/api/u/${o.uploadToken}/audio`, { method: "PUT", headers: { "Content-Type": "audio/mp4", "Content-Length": "10" }, body: new Uint8Array(10) });
  expect(r.status).toBe(200);
  const m = (await env.DB.prepare(
    `SELECT g.id, f.id AS media_id, f.r2_key FROM messages g JOIN media f ON f.id = g.current_media_id WHERE g.order_id = ?`,
  ).bind(o.orderId).first<{ id: string; media_id: string; r2_key: string }>())!;
  return { orderId: o.orderId, uploadToken: o.uploadToken, messageId: m.id, mediaId: m.media_id, r2Key: m.r2_key };
}

const setDeleteAt = (messageId: string, at: number) => env.DB.prepare(`UPDATE messages SET delete_at = ? WHERE id = ?`).bind(at, messageId).run();

function fakeSms(fail = false) {
  const sent: SmsMessage[] = [];
  const sms: SmsSender = {
    name: "fake",
    enabled: true,
    async send(m) {
      if (fail) return { ok: false, error: "provider_down" };
      sent.push(m);
      return { ok: true };
    },
  };
  return { sms, sent };
}

describe("deletion notice", () => {
  it("texts the buyer once, a few days before deletion", async () => {
    const now = Date.now();
    const m = await readyMessage();
    await setDeleteAt(m.messageId, now + 2 * DAY);
    const { sms, sent } = fakeSms();
    await runRetention(testEnv, now, LIMITS, sms);
    const mine = sent.filter((s) => s.to === "01012345678" && s.kind === "deletion_notice");
    expect(mine.length).toBeGreaterThanOrEqual(1);
    expect(mine[0]!.text).toContain("[테스트꽃집]");
    expect(mine[0]!.text).toContain("내려받아");
    const before = sent.length;
    await runRetention(testEnv, now + 60_000, LIMITS, sms);
    expect(sent.length).toBe(before);
  });

  it("not yet inside the notice window: nothing sent", async () => {
    const now = Date.now();
    const m = await readyMessage();
    await setDeleteAt(m.messageId, now + 10 * DAY);
    const { sms } = fakeSms();
    await runRetention(testEnv, now, LIMITS, sms);
    const row = await env.DB.prepare(`SELECT deletion_notice_sent_at FROM messages WHERE id=?`).bind(m.messageId).first();
    expect(row).toEqual({ deletion_notice_sent_at: null });
  });

  it("a failed send is retried on the next run; with SMS turned off nothing is marked", async () => {
    const now = Date.now();
    const m = await readyMessage();
    await setDeleteAt(m.messageId, now + DAY);
    await runRetention(testEnv, now, LIMITS); // 기본값: SMS_PROVIDER 없음 = 보내지 않음
    const q = () => env.DB.prepare(`SELECT deletion_notice_sent_at AS t FROM messages WHERE id=?`).bind(m.messageId).first<{ t: number | null }>();
    expect((await q())!.t).toBeNull();
    await runRetention(testEnv, now, LIMITS, fakeSms(true).sms);
    expect((await q())!.t).toBeNull();
    await runRetention(testEnv, now, LIMITS, fakeSms().sms);
    expect((await q())!.t).toBe(now);
  });
});

describe("expiry", () => {
  it("deletes the file and personal data once the date passes", async () => {
    const now = Date.now();
    const m = await readyMessage();
    expect(await env.AUDIO.head(m.r2Key)).not.toBeNull();
    await setDeleteAt(m.messageId, now - 1);
    const r = await runRetention(testEnv, now, LIMITS);
    expect(r.messagesExpired).toBeGreaterThanOrEqual(1);
    expect(await env.AUDIO.head(m.r2Key)).toBeNull();
    const msg = await env.DB.prepare(
      `SELECT status, deleted_at, sender_name, recipient_label, text, pin_hash FROM messages WHERE id=?`,
    ).bind(m.messageId).first();
    expect(msg).toEqual({ status: "expired", deleted_at: now, sender_name: null, recipient_label: null, text: null, pin_hash: null });
    expect(await env.DB.prepare(`SELECT status FROM media WHERE id=?`).bind(m.mediaId).first()).toEqual({ status: "deleted" });
    expect(await env.DB.prepare(`SELECT buyer_phone_enc FROM orders WHERE id=?`).bind(m.orderId).first()).toEqual({ buyer_phone_enc: null });
  });

  it("if a file cannot be deleted, the message stays and is retried next run", async () => {
    const now = Date.now();
    const m = await readyMessage();
    await setDeleteAt(m.messageId, now - 1);
    const del = vi.spyOn(testEnv.AUDIO, "delete").mockRejectedValueOnce(new Error("r2 down"));
    const r1 = await runRetention(testEnv, now, LIMITS);
    expect(r1.errors).toBeGreaterThanOrEqual(1);
    expect(await env.DB.prepare(`SELECT deleted_at FROM messages WHERE id=?`).bind(m.messageId).first()).toEqual({ deleted_at: null });
    del.mockRestore();
    await runRetention(testEnv, now + 1000, LIMITS);
    expect(await env.DB.prepare(`SELECT status FROM messages WHERE id=?`).bind(m.messageId).first()).toEqual({ status: "expired" });
  });

  it("messages without a deletion date (not shipped yet) are left alone", async () => {
    const m = await readyMessage();
    await runRetention(testEnv, Date.now() + 365 * DAY, LIMITS);
    expect(await env.DB.prepare(`SELECT status FROM messages WHERE id=?`).bind(m.messageId).first()).toEqual({ status: "ready" });
  });
});

describe("leftover files", () => {
  async function addMedia(messageId: string, status: string, createdAt: number) {
    const id = crypto.randomUUID();
    const key = `test/${id}`;
    await env.AUDIO.put(key, new Uint8Array(1));
    await env.DB.prepare(`INSERT INTO media (id, message_id, kind, r2_key, status, created_at) VALUES (?, ?, 'audio', ?, ?, ?)`)
      .bind(id, messageId, key, status, createdAt)
      .run();
    return { id, key };
  }
  const statusOf = async (id: string) => (await env.DB.prepare(`SELECT status FROM media WHERE id=?`).bind(id).first<{ status: string }>())!.status;

  it("removes replaced, failed and long-stuck uploads, but never the current file or a fresh upload", async () => {
    const now = Date.now();
    const m = await readyMessage();
    const replaced = await addMedia(m.messageId, "ready", now - DAY);
    const failed = await addMedia(m.messageId, "failed", now - DAY);
    const stuck = await addMedia(m.messageId, "uploading", now - STALE_UPLOAD_MS - 1);
    const fresh = await addMedia(m.messageId, "uploading", now - 60_000);
    const justFailed = await addMedia(m.messageId, "failed", now - FAILED_GRACE_MS + 60_000);
    await runRetention(testEnv, now, LIMITS);
    for (const f of [replaced, failed, stuck]) {
      expect(await statusOf(f.id)).toBe("deleted");
      expect(await env.AUDIO.head(f.key)).toBeNull();
    }
    expect(await statusOf(fresh.id)).toBe("uploading");
    expect(await statusOf(justFailed.id)).toBe("failed"); // 파일 쓰기가 아직 끝나지 않았을 수 있어 잠시 둠
    expect(await env.AUDIO.head(justFailed.key)).not.toBeNull();
    expect(await statusOf(m.mediaId)).toBe("ready");
    expect(await env.AUDIO.head(m.r2Key)).not.toBeNull();
  });
});

describe("races with uploads", () => {
  async function addMedia(messageId: string, status: string, createdAt: number) {
    const id = crypto.randomUUID();
    const key = `test/${id}`;
    await env.DB.prepare(`INSERT INTO media (id, message_id, kind, r2_key, status, created_at) VALUES (?, ?, 'audio', ?, ?, ?)`)
      .bind(id, messageId, key, status, createdAt)
      .run();
    return { id, key };
  }

  it("an old upload that just became the current file is not swept", async () => {
    const now = Date.now();
    const m = await readyMessage();
    const late = await addMedia(m.messageId, "processing", now - STALE_UPLOAD_MS - 1);
    await env.AUDIO.put(late.key, new Uint8Array(1));
    // 완료 처리가 메시지를 이 파일로 바꾼 직후(파일 상태는 아직 processing)
    await env.DB.prepare(`UPDATE messages SET current_media_id = ? WHERE id = ?`).bind(late.id, m.messageId).run();
    await runRetention(testEnv, now, LIMITS);
    expect(await env.DB.prepare(`SELECT status FROM media WHERE id=?`).bind(late.id).first()).toEqual({ status: "processing" });
    expect(await env.AUDIO.head(late.key)).not.toBeNull();
  });

  it("a file written after its row was swept is removed when the write completes", async () => {
    const m = await readyMessage();
    const gone = await addMedia(m.messageId, "deleted", Date.now());
    await env.AUDIO.put(gone.key, new Uint8Array(1)); // 늦게 끝난 R2 쓰기
    const obsolete = await markReady(env.DB, gone.id, 5);
    expect(obsolete.map((x) => x.id)).toEqual([gone.id]);
    for (const f of obsolete) await deleteMediaFile(testEnv, f);
    expect(await env.AUDIO.head(gone.key)).toBeNull();
    expect(await env.DB.prepare(`SELECT current_media_id FROM messages WHERE id=?`).bind(m.messageId).first()).toEqual({ current_media_id: m.mediaId });
  });
});

describe("uploads racing with expiry", () => {
  it("no new upload can start on a message that has expired", async () => {
    const now = Date.now();
    const m = await readyMessage();
    const msg = (await findByUploadToken(env.DB, m.uploadToken))!; // 만료 전에 읽어 둔 상태
    await setDeleteAt(m.messageId, now - 1);
    expect(await addPendingMedia(env.DB, msg, { kind: "audio", r2Key: `test/${crypto.randomUUID()}`, sizeBytes: 1 }, now)).toBeNull();
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM media WHERE message_id=?`).bind(m.messageId).first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it("an upload that finishes after the deadline is dropped, not attached", async () => {
    const now = Date.now();
    const m = await readyMessage();
    const msg = (await findByUploadToken(env.DB, m.uploadToken))!;
    const id = (await addPendingMedia(env.DB, msg, { kind: "audio", r2Key: `test/${crypto.randomUUID()}`, sizeBytes: 1 }, now))!;
    await setDeleteAt(m.messageId, now + 10);
    const obsolete = await markReady(env.DB, id, 1, now + 20);
    expect(obsolete.map((x) => x.id)).toEqual([id]);
    expect(await env.DB.prepare(`SELECT current_media_id FROM messages WHERE id=?`).bind(m.messageId).first()).toEqual({ current_media_id: m.mediaId });
  });

  it("if re-deleting a late-written file fails, a later run still removes it", async () => {
    const now = Date.now();
    const m = await readyMessage();
    const id = crypto.randomUUID();
    const key = `test/${id}`;
    await env.DB.prepare(`INSERT INTO media (id, message_id, kind, r2_key, status, created_at, deleted_at) VALUES (?, ?, 'audio', ?, 'deleted', ?, ?)`)
      .bind(id, m.messageId, key, now - 2 * FAILED_GRACE_MS, now - FAILED_GRACE_MS)
      .run();
    await env.AUDIO.put(key, new Uint8Array(1)); // 늦게 끝난 쓰기
    const obsolete = await markReady(env.DB, id, 1, now);
    expect(obsolete.map((x) => x.id)).toEqual([id]);
    // 이번 삭제는 실패했다고 치고(아무것도 안 함) 정리 작업을 돌림
    await runRetention(testEnv, now, LIMITS);
    expect(await env.AUDIO.head(key)).toBeNull();
    expect(await env.DB.prepare(`SELECT status FROM media WHERE id=?`).bind(id).first()).toEqual({ status: "deleted" });
  });

  it("details saved while the message expires do not bring personal data back", async () => {
    const now = Date.now();
    const m = await readyMessage();
    const msg = (await findByUploadToken(env.DB, m.uploadToken))!; // 만료 전에 읽어 둔 상태
    await setDeleteAt(m.messageId, now - 1);
    await runRetention(testEnv, now, LIMITS);
    const r = await saveDetails(env.DB, msg, { senderName: "다시", recipientLabel: "엄마", text: "되살아남?", consentVersion: "x" }, now + 1);
    expect(r.ok).toBe(false);
    expect(await env.DB.prepare(`SELECT sender_name, text FROM messages WHERE id=?`).bind(m.messageId).first()).toEqual({ sender_name: null, text: null });
  });

  it("files left on an already-deleted message are swept", async () => {
    const now = Date.now();
    const m = await readyMessage();
    await env.DB.prepare(`UPDATE messages SET deleted_at = ?, status = 'expired' WHERE id = ?`).bind(now - DAY, m.messageId).run();
    await runRetention(testEnv, now, LIMITS);
    expect(await env.DB.prepare(`SELECT status FROM media WHERE id=?`).bind(m.mediaId).first()).toEqual({ status: "deleted" });
    expect(await env.AUDIO.head(m.r2Key)).toBeNull();
  });
});

describe("cron entry point", () => {
  it("the worker exposes a scheduled handler", () => {
    expect(typeof (app as unknown as { scheduled: unknown }).scheduled).toBe("function");
  });
});
