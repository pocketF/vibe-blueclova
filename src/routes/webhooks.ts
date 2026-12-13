import { Hono } from "hono";
import { findMediaByStreamUid, markFailed, markReady, setMediaSize } from "../db/messages";
import type { AppBindings } from "../env";
import { deleteMediaFile } from "../media";
import { verifyStreamWebhook } from "../stream/client";

export const webhooks = new Hono<AppBindings>();

/** Stream 변환 완료·실패 알림. 서명이 맞지 않으면 무시합니다. */
webhooks.post("/stream", async (c) => {
  const raw = await c.req.text();
  const ok = await verifyStreamWebhook(c.env.STREAM_WEBHOOK_SECRET ?? "", c.req.header("Webhook-Signature") ?? null, raw);
  if (!ok) return c.json({ error: "invalid signature" }, 401);
  let body: { uid?: string; readyToStream?: boolean; duration?: number; status?: { state?: string }; input?: { width?: number; height?: number } };
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: "bad json" }, 400);
  }
  if (!body.uid) return c.json({ ok: true });
  const media = await findMediaByStreamUid(c.env.DB, body.uid);
  if (!media) return c.json({ ok: true });
  if (body.readyToStream && body.status?.state === "ready") {
    const obsolete = await markReady(c.env.DB, media.id, typeof body.duration === "number" ? body.duration : null);
    await setMediaSize(c.env.DB, media.id, body.input?.width, body.input?.height);
    if (obsolete.length) c.executionCtx.waitUntil(Promise.all(obsolete.map((m) => deleteMediaFile(c.env, m))).catch((e) => console.error(e)));
  } else if (body.status?.state === "error") {
    await markFailed(c.env.DB, media.id, "stream_error");
  }
  return c.json({ ok: true });
});
