/**
 * 보내는 분: /u/{업로드 토큰}
 * 토큰은 주문 등록 때 한 번 만들어져 문자로 전달되고, DB에는 해시만 있습니다.
 */
import { Hono, type Context } from "hono";
import { loadConfig } from "../config";
import { CONSENT_VERSION } from "../consent";
import {
  addPendingMedia,
  findByMessageId,
  findByUploadToken,
  getMedia,
  latestPendingMedia,
  lockReason,
  markFailed,
  markProcessing,
  markReady,
  saveDetails,
  setMediaSize,
  STALE_UPLOAD_MS,
  uploadAllowed,
  type MessageRow,
} from "../db/messages";
import type { AppBindings, Env } from "../env";
import { deleteMediaFile, downloadFor, playbackFor } from "../media";
import { parseStartAccess, signTusProxy, verifyPath, verifyStartAccess, verifyTusProxy } from "../lib/signed-url";
import { createTusUpload, deleteVideo, getVideo, StreamConfigError } from "../stream/client";
import { SenderPage } from "../pages/sender";
import { eventStatement } from "../db/events";

export const MAX_VIDEO_BYTES = 2 * 1024 ** 3; // 2GB (5분 4K 영상 여유)
export const MAX_AUDIO_BYTES = 30 * 1024 ** 2; // 30MB
const AUDIO_TYPES = ["audio/mp4", "audio/m4a", "audio/x-m4a", "audio/aac", "audio/mpeg", "audio/mp3", "audio/webm", "audio/ogg", "audio/wav", "audio/x-wav"];

export const senderPages = new Hono<AppBindings>();
export const senderApi = new Hono<AppBindings>();

type Ctx = Context<AppBindings>;

/**
 * 주소의 토큰은 두 가지입니다.
 * - 주문 등록 때 만든 업로드 토큰(22자, 관리자 화면에서 직접 전달)
 * - 고정 링크(/start)에서 주문 확인 후 받은 서명 토큰(s1.…, 며칠 뒤 만료, 링크 재발급 시 무효)
 */
async function load(c: Ctx): Promise<MessageRow | null> {
  const token = c.req.param("token") ?? "";
  const parsed = parseStartAccess(token);
  if (!parsed) return findByUploadToken(c.env.DB, token);
  if (!c.env.MEDIA_URL_SECRET) return null;
  const row = await findByMessageId(c.env.DB, parsed.messageId);
  if (!row || !(await verifyStartAccess(c.env.MEDIA_URL_SECRET, parsed, row.upload_token_hash))) return null;
  const { upload_token_hash: _hash, ...msg } = row;
  return msg;
}

const notFound = (c: Ctx) => c.json({ error: "링크가 올바르지 않거나 새 링크로 바뀌었습니다. 받은 문자를 다시 확인해 주세요." }, 404);

/** 끝나지 않은 영상이 있으면 Stream에 상태를 물어 DB를 갱신합니다(웹훅이 늦거나 빠져도 동작). */
export async function refreshPending(env: Env, ctx: { waitUntil(p: Promise<unknown>): void } | undefined, messageId: string): Promise<void> {
  const pending = await latestPendingMedia(env.DB, messageId);
  if (!pending) return;
  if (pending.kind !== "video" || !pending.stream_uid) return;
  const age = Date.now() - pending.created_at;
  let v;
  try {
    v = await getVideo(env, pending.stream_uid);
  } catch (err) {
    if (err instanceof StreamConfigError) throw err;
    console.error(err);
    return;
  }
  if (v.readyToStream && v.state === "ready") {
    const obsolete = await markReady(env.DB, pending.id, v.duration);
    await setMediaSize(env.DB, pending.id, v.width, v.height);
    if (obsolete.length) {
      const job = Promise.all(obsolete.map((m) => deleteMediaFile(env, m))).catch((e) => console.error("필요 없는 파일 삭제 실패", e));
      ctx ? ctx.waitUntil(job) : await job;
    }
  } else if (v.state === "error") {
    await markFailed(env.DB, pending.id, "stream_error");
  } else if ((v.state === "pendingupload" || v.state === "missing") && age > STALE_UPLOAD_MS) {
    await markFailed(env.DB, pending.id, "stale_upload");
  } else if (v.state !== "pendingupload" && pending.status === "uploading") {
    await markProcessing(env.DB, pending.id);
  }
}

async function stateJson(env: Env, msg: MessageRow) {
  const cfg = loadConfig(env);
  const current = msg.current_media_id ? await getMedia(env.DB, msg.current_media_id) : null;
  const pending = await latestPendingMedia(env.DB, msg.id);
  return {
    recipientName: msg.recipient_name,
    senderName: msg.sender_name,
    recipientLabel: msg.recipient_label,
    text: msg.text,
    hasPin: !!msg.pin_hash,
    consented: !!msg.consented_at && msg.consent_version === CONSENT_VERSION,
    locked: lockReason(msg),
    current: current ? { kind: current.kind, durationS: current.duration_s } : null,
    pending: pending ? { kind: pending.kind, status: pending.status } : null,
    limits: { maxSeconds: cfg.videoMaxSeconds, recommendedSeconds: cfg.videoRecommendedSeconds, maxVideoBytes: MAX_VIDEO_BYTES, maxAudioBytes: MAX_AUDIO_BYTES },
  };
}

// ---- 화면 ----

senderPages.get("/:token", async (c) => {
  const msg = await load(c);
  c.header("Cache-Control", "no-store");
  if (!msg) {
    return c.html(<SenderPage notFound cfg={loadConfig(c.env)} />, 404);
  }
  return c.html(<SenderPage cfg={loadConfig(c.env)} recipientName={msg.recipient_name} />);
});

// ---- API ----

senderApi.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

senderApi.get("/:token", async (c) => {
  const msg = await load(c);
  if (!msg) return notFound(c);
  await refreshPending(c.env, c.executionCtx, msg.id);
  const fresh = (await load(c))!;
  return c.json(await stateJson(c.env, fresh));
});

senderApi.post("/:token/details", async (c) => {
  const msg = await load(c);
  if (!msg) return notFound(c);
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
  const consents = body.consents as Record<string, unknown> | undefined;
  if (!consents || !consents.collect || !consents.overseas || !consents.responsibility) {
    return c.json({ error: "필수 동의 항목에 모두 동의해 주세요." }, 400);
  }
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const result = await saveDetails(c.env.DB, msg, {
    senderName: str(body.senderName),
    recipientLabel: str(body.recipientLabel),
    text: str(body.text),
    pin: body.pin === undefined || body.pin === null ? undefined : str(body.pin),
    consentVersion: CONSENT_VERSION,
  });
  if (!result.ok) return c.json({ error: result.error }, 400);
  return c.json(await stateJson(c.env, (await load(c))!));
});

/**
 * tus 업로드 만들기. 브라우저의 tus 클라이언트가 이 주소로 POST하면
 * Stream의 일회용 업로드 주소를 Location으로 돌려줍니다. 파일은 브라우저가 Stream으로 직접 보냅니다.
 */
senderApi.post("/:token/tus", async (c) => {
  const msg = await load(c);
  if (!msg) return notFound(c);
  const blocked = await uploadAllowed(c.env.DB, msg);
  if (blocked) return c.json({ error: blocked }, 409);
  const length = Number(c.req.header("Upload-Length"));
  if (!Number.isInteger(length) || length <= 0) return c.json({ error: "파일 크기를 알 수 없습니다." }, 400);
  if (length > MAX_VIDEO_BYTES) return c.json({ error: "파일이 너무 큽니다(최대 2GB). 화질을 낮춰 다시 찍어 주세요." }, 413);
  const cfg = loadConfig(c.env);
  const upload = await createTusUpload(c.env, { uploadLength: length, maxDurationSeconds: cfg.videoMaxSeconds, messageId: msg.id });
  const mediaId = await addPendingMedia(c.env.DB, msg, { kind: "video", streamUid: upload.uid, sizeBytes: length });
  if (!mediaId) {
    // 그 사이 보관 기간이 끝났거나 받는 분이 열어 봄: 방금 만든 업로드 자리를 지웁니다.
    c.executionCtx.waitUntil(deleteVideo(c.env, upload.uid).catch((e) => console.error("업로드 자리 삭제 실패", e)));
    return c.json({ error: "이제 메시지를 바꿀 수 없습니다. 화면을 새로 고쳐 주세요." }, 409);
  }
  // 휴대폰이 Stream에 직접 붙지 못하는 망(일부 와이파이 등)에서 쓸 예비 경로: 우리 서버를 거쳐 같은 업로드 자리로 보냅니다.
  const headers: Record<string, string> = {
    Location: upload.uploadUrl,
    "Tus-Resumable": "1.0.0",
    "Access-Control-Expose-Headers": "Location, Tus-Resumable, X-Proxy-Location",
  };
  if (c.env.MEDIA_URL_SECRET && isStreamUploadUrl(upload.uploadUrl)) {
    const sig = await signTusProxy(c.env.MEDIA_URL_SECRET, mediaId, upload.uploadUrl);
    headers["X-Proxy-Location"] = `/api/u/${c.req.param("token")}/tus-proxy/${mediaId}?u=${encodeURIComponent(upload.uploadUrl)}&sig=${sig}`;
  }
  return c.body(null, 201, headers);
});

/** Stream의 tus 업로드 주소인지(예비 경로가 다른 곳으로 요청을 보내지 않게). */
export function isStreamUploadUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && (u.hostname === "upload.cloudflarestream.com" || u.hostname === "upload.videodelivery.net" || u.hostname.endsWith(".cloudflarestream.com"));
  } catch {
    return false;
  }
}

/** 예비 경로로 한 번에 받을 최대 조각 크기(브라우저는 10MB씩 보냄). */
export const TUS_PROXY_MAX_CHUNK = 16 * 1024 * 1024;

/**
 * 업로드 예비 경로. 브라우저 → 이 서버 → Stream 업로드 주소로 tus HEAD/PATCH를 그대로 전달합니다.
 * 서명(업로드 자리 + 주소)이 맞고, 그 업로드 자리가 이 메시지의 '올리는 중' 영상일 때만 받습니다.
 */
// Hono는 HEAD를 GET 처리기로 보냅니다. GET도 HEAD처럼 다룹니다(본문 없음).
senderApi.on(["GET", "PATCH"], "/:token/tus-proxy/:mediaId", async (c) => {
  const msg = await load(c);
  if (!msg) return notFound(c);
  const mediaId = c.req.param("mediaId");
  const target = c.req.query("u") ?? "";
  if (!c.env.MEDIA_URL_SECRET || !isStreamUploadUrl(target) || !(await verifyTusProxy(c.env.MEDIA_URL_SECRET, mediaId, target, c.req.query("sig")))) {
    return c.json({ error: "업로드 주소가 올바르지 않습니다." }, 403);
  }
  if (lockReason(msg)) return c.json({ error: lockReason(msg) }, 409);
  const media = await getMedia(c.env.DB, mediaId);
  if (!media || media.message_id !== msg.id || media.kind !== "video" || media.status !== "uploading") {
    return c.json({ error: "이 업로드는 끝났거나 새 업로드로 바뀌었습니다. 다시 골라 주세요." }, 410);
  }
  const fwd = new Headers({ "Tus-Resumable": c.req.header("Tus-Resumable") ?? "1.0.0" });
  const method = c.req.raw.method === "PATCH" ? "PATCH" : "HEAD";
  let body: ArrayBuffer | undefined;
  if (method === "PATCH") {
    const offset = c.req.header("Upload-Offset");
    if (!offset || !/^\d+$/.test(offset)) return c.json({ error: "Upload-Offset이 없습니다." }, 400);
    const declared = Number(c.req.header("Content-Length") ?? "0");
    if (declared > TUS_PROXY_MAX_CHUNK) return c.json({ error: "조각이 너무 큽니다." }, 413);
    body = await c.req.arrayBuffer();
    if (body.byteLength > TUS_PROXY_MAX_CHUNK) return c.json({ error: "조각이 너무 큽니다." }, 413);
    fwd.set("Upload-Offset", offset);
    fwd.set("Content-Type", "application/offset+octet-stream");
  }
  let res: Response;
  try {
    res = await fetch(target, { method, headers: fwd, body });
  } catch (err) {
    console.error("예비 경로 전달 실패", err);
    return c.json({ error: "영상 저장소에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요." }, 502);
  }
  const out: Record<string, string> = {};
  for (const h of ["Upload-Offset", "Upload-Length", "Tus-Resumable", "Upload-Expires"]) {
    const v = res.headers.get(h);
    if (v !== null) out[h] = v;
  }
  return c.body(null, res.status as 200, out);
});

/**
 * 업로드가 휴대폰에서 멈추거나 끊길 때 화면이 보내는 짧은 기록. 파일은 휴대폰 → Stream으로 직접 가서
 * 서버에 흔적이 남지 않으므로, 원인(오류 문구, 기종·브라우저, 파일 형식·크기)을 알 수 있게 남깁니다.
 * 메시지당 1시간에 20건까지만 저장합니다.
 */
export const CLIENT_LOG_EVENTS = ["stall", "error", "retry", "done"] as const;

/**
 * 오류 문구 속 주소에는 업로드 토큰(/api/u/<토큰>/…)이나 Stream 일회용 업로드 주소가 들어 있을 수 있습니다.
 * 저장·로그 전에 주소는 호스트와 경로 앞부분만 남기고 지웁니다.
 */
export function redactUrls(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  return text
    .replace(/https?:\/\/[^\s"'<>)]+/gi, (u) => {
      try {
        const url = new URL(u);
        return `${url.protocol}//${url.host}/${url.pathname.split("/")[1] ?? ""}/…`;
      } catch {
        return "[주소]";
      }
    })
    .replace(/\/api\/u\/[^\s/"'<>)]+/g, "/api/u/…")
    .replace(/\/tus\/[^\s"'<>)]+/g, "/tus/…");
}
senderApi.post("/:token/client-log", async (c) => {
  const msg = await load(c);
  if (!msg) return notFound(c);
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
  const event = typeof body.event === "string" && (CLIENT_LOG_EVENTS as readonly string[]).includes(body.event) ? body.event : null;
  if (!event) return c.json({ error: "bad event" }, 400);
  const now = Date.now();
  const recent = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM events WHERE message_id = ? AND type = 'upload.client' AND created_at > ?`)
    .bind(msg.id, now - 3_600_000)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= 20) return c.body(null, 204);
  const str = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : undefined);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : undefined);
  const detail = {
    event,
    message: redactUrls(str(body.message, 600))?.slice(0, 300),
    fileType: str(body.fileType, 60),
    fileSize: num(body.fileSize),
    sent: num(body.sent),
    seconds: num(body.seconds),
    ua: (c.req.header("User-Agent") ?? "").slice(0, 200),
  };
  console.warn("upload.client", msg.id, JSON.stringify(detail));
  await eventStatement(c.env.DB, { type: "upload.client", actor: "sender", orderId: msg.order_id, messageId: msg.id, detail }, now).run();
  return c.body(null, 204);
});

/** 음성: 작으니 Worker를 거쳐 R2에 바로 저장합니다. */
senderApi.put("/:token/audio", async (c) => {
  const msg = await load(c);
  if (!msg) return notFound(c);
  const blocked = await uploadAllowed(c.env.DB, msg);
  if (blocked) return c.json({ error: blocked }, 409);
  const type = (c.req.header("Content-Type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!AUDIO_TYPES.includes(type)) return c.json({ error: "지원하지 않는 음성 형식입니다(m4a, mp3, webm 등)." }, 415);
  const length = Number(c.req.header("Content-Length"));
  if (!Number.isInteger(length) || length <= 0) return c.json({ error: "파일 크기를 알 수 없습니다." }, 411);
  if (length > MAX_AUDIO_BYTES) return c.json({ error: "음성 파일이 너무 큽니다(최대 30MB)." }, 413);
  const cfg = loadConfig(c.env);
  const claimed = Number(c.req.header("X-Duration-Seconds"));
  if (Number.isFinite(claimed) && claimed > cfg.videoMaxSeconds + 2) {
    return c.json({ error: `음성은 최대 ${Math.floor(cfg.videoMaxSeconds / 60)}분까지 올릴 수 있습니다.` }, 400);
  }
  const body = c.req.raw.body;
  if (!body) return c.json({ error: "파일이 비어 있습니다." }, 400);
  const r2Key = `audio/${msg.id}/${crypto.randomUUID()}`;
  const mediaId = await addPendingMedia(c.env.DB, msg, { kind: "audio", r2Key, sizeBytes: length });
  if (!mediaId) return c.json({ error: "이제 메시지를 바꿀 수 없습니다. 화면을 새로 고쳐 주세요." }, 409);
  try {
    // 선언한 크기만큼만 받습니다(더 길면 R2가 거부).
    await c.env.AUDIO.put(r2Key, body.pipeThrough(new FixedLengthStream(length)), { httpMetadata: { contentType: type } });
  } catch (err) {
    console.error(err);
    await markFailed(c.env.DB, mediaId, "r2_put_failed");
    return c.json({ error: "업로드가 끊겼습니다. 다시 시도해 주세요." }, 502);
  }
  const obsolete = await markReady(c.env.DB, mediaId, Number.isFinite(claimed) && claimed > 0 ? claimed : null);
  if (obsolete.length) {
    c.executionCtx.waitUntil(Promise.all(obsolete.map((m) => deleteMediaFile(c.env, m))).catch((e) => console.error("필요 없는 파일 삭제 실패", e)));
  }
  if (obsolete.some((m) => m.id === mediaId)) return c.json({ error: "받는 분이 이미 메시지를 열어 보셔서 바꿀 수 없습니다." }, 409);
  return c.json(await stateJson(c.env, (await load(c))!));
});

senderApi.get("/:token/preview", async (c) => {
  const msg = await load(c);
  if (!msg) return notFound(c);
  if (msg.deleted_at || (msg.delete_at !== null && msg.delete_at <= Date.now())) return c.json({ error: lockReason(msg) }, 410);
  const media = msg.current_media_id ? await getMedia(c.env.DB, msg.current_media_id) : null;
  if (!media) return c.json({ error: "아직 올린 파일이 없습니다." }, 404);
  return c.json(await playbackFor(c.env, media, 1800));
});

senderApi.get("/:token/download", async (c) => {
  const msg = await load(c);
  if (!msg) return notFound(c);
  if (msg.deleted_at || (msg.delete_at !== null && msg.delete_at <= Date.now())) return c.json({ error: lockReason(msg) }, 410);
  const media = msg.current_media_id ? await getMedia(c.env.DB, msg.current_media_id) : null;
  if (!media) return c.json({ error: "아직 올린 파일이 없습니다." }, 404);
  return c.json(await downloadFor(c.env, media));
});

// ---- 음성 파일 재생 (서명 주소) ----

export const mediaFiles = new Hono<AppBindings>();

mediaFiles.get("/a/:id", async (c) => {
  const id = c.req.param("id");
  const ok = await verifyPath(c.env.MEDIA_URL_SECRET ?? "", `/media/a/${id}`, c.req.query("exp"), c.req.query("sig"));
  if (!ok) return c.text("만료된 주소입니다.", 403);
  const media = await getMedia(c.env.DB, id);
  if (!media || media.kind !== "audio" || !media.r2_key || media.status !== "ready") return c.text("없는 파일입니다.", 404);
  const obj = await c.env.AUDIO.get(media.r2_key, { range: c.req.raw.headers, onlyIf: c.req.raw.headers });
  if (!obj) return c.text("없는 파일입니다.", 404);
  const headers = new Headers({ "Accept-Ranges": "bytes", "Cache-Control": "private, no-store" });
  obj.writeHttpMetadata(headers);
  if (!("body" in obj)) return new Response(null, { status: 304, headers });
  if (c.req.header("Range") && obj.range) {
    const r = obj.range as { offset?: number; length?: number; suffix?: number };
    const offset = r.suffix !== undefined ? Math.max(0, obj.size - r.suffix) : (r.offset ?? 0);
    const length = r.suffix !== undefined ? obj.size - offset : (r.length ?? obj.size - offset);
    headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    headers.set("Content-Length", String(length));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(obj.size));
  if (c.req.query("dl") === "1") {
    const ext = (obj.httpMetadata?.contentType ?? "").includes("webm") ? "webm" : (obj.httpMetadata?.contentType ?? "").includes("mpeg") ? "mp3" : "m4a";
    headers.set("Content-Disposition", `attachment; filename="blueclova-message.${ext}"`);
  }
  return new Response(obj.body, { status: 200, headers });
});
