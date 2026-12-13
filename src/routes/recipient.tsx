/**
 * 받는 분: QR 카드 주소 /{12자 카드 토큰} (예전 카드는 /c/{22자 토큰})
 * 재생 주소는 화면 스크립트가 따로 요청할 때만 만들고, 그때 "처음 재생"으로 기록합니다
 * (카톡 링크 미리보기 같은 자동 방문이 재생으로 잡히지 않도록).
 */
import { Hono, type Context } from "hono";
import { loadConfig } from "../config";
import { getMedia } from "../db/messages";
import { checkPin, findCard, markFirstView, viewState, type CardView } from "../db/recipient";
import type { AppBindings } from "../env";
import { signUnlock, verifyUnlock } from "../lib/signed-url";
import { downloadFor, playbackFor } from "../media";
import { RecipientPage } from "../pages/recipient";

export const recipientPages = new Hono<AppBindings>();
export const recipientApi = new Hono<AppBindings>();

type Ctx = Context<AppBindings>;

/** 받는 분 화면. /c/:qr 와 짧은 주소 /:qr(12자 대문자 토큰) 모두 여기로 옵니다. */
export async function recipientPage(c: Ctx) {
  const v = await findCard(c.env.DB, c.req.param("qr") ?? "");
  const state = viewState(v);
  c.header("Cache-Control", "no-store");
  const locked = !!v?.pin_hash;
  return c.html(
    <RecipientPage
      state={state}
      locked={locked}
      senderName={!locked ? v?.sender_name ?? null : null}
      recipientLabel={!locked ? v?.recipient_label ?? null : null}
      text={!locked ? v?.text ?? null : null}
      cfg={loadConfig(c.env)}
    />,
    state === "unknown" ? 404 : 200,
  );
}

recipientPages.get("/:qr", recipientPage);

recipientApi.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

async function authorize(c: Ctx, v: CardView, pin: string | undefined) {
  if (!v.pin_hash) return { ok: true as const, unlock: null };
  const secret = c.env.MEDIA_URL_SECRET ?? "";
  if (await verifyUnlock(secret, v.message_id!, v.pin_hash, c.req.header("X-Unlock"))) return { ok: true as const, unlock: null };
  if (pin === undefined) return { ok: false as const, status: 401 as const, body: { needPin: true } };
  const r = await checkPin(c.env.DB, v, pin);
  if (!r.ok) return { ok: false as const, status: (r.lockedUntil ? 429 : 401) as 401 | 429, body: { needPin: true, error: r.error } };
  // 같은 휴대폰에서는 보관 기간 내내 다시 묻지 않습니다(삭제되면 viewState가 먼저 막음).
  const cfg = loadConfig(c.env);
  const ttl = (Math.max(cfg.retentionAfterFirstViewDays, cfg.retentionUnviewedDays) + 1) * 86400;
  return { ok: true as const, unlock: await signUnlock(secret, v.message_id!, v.pin_hash, ttl) };
}

recipientApi.post("/:qr/open", async (c) => {
  const qr = c.req.param("qr");
  let v = await findCard(c.env.DB, qr);
  let state = viewState(v);
  if (state !== "ready") return c.json({ state }, state === "unknown" ? 404 : 409);
  const body = await c.req.json<{ pin?: unknown }>().catch(() => ({}) as { pin?: unknown });
  const auth = await authorize(c, v!, typeof body.pin === "string" ? body.pin : undefined);
  if (!auth.ok) return c.json(auth.body, auth.status);
  // 재생할 파일을 먼저 확정(첫 열람 기록 = 교체 잠금)한 뒤 그 파일에 서명합니다.
  // 그 사이 보내는 분의 교체가 끝났다면 최신 상태를 다시 읽어 그 파일로 확정합니다.
  const cfg = loadConfig(c.env);
  for (let i = 0; !v!.first_viewed_at; i++) {
    if (await markFirstView(c.env.DB, v!, cfg)) break;
    if (i >= 3) return c.json({ state: "preparing" }, 409);
    v = await findCard(c.env.DB, qr);
    state = viewState(v);
    if (state !== "ready") return c.json({ state }, 409);
  }
  const media = await getMedia(c.env.DB, v!.current_media_id!);
  if (!media) return c.json({ state: "preparing" }, 409);
  const playback = await playbackFor(c.env, media, 3600);
  return c.json({
    state,
    senderName: v!.sender_name,
    recipientLabel: v!.recipient_label,
    text: v!.text,
    playback,
    unlock: auth.unlock,
  });
});

recipientApi.get("/:qr/download", async (c) => {
  const v = await findCard(c.env.DB, c.req.param("qr"));
  if (viewState(v) !== "ready") return c.json({ error: "받을 수 있는 파일이 없습니다." }, 404);
  const auth = await authorize(c, v!, undefined);
  if (!auth.ok) return c.json(auth.body, auth.status);
  const media = await getMedia(c.env.DB, v!.current_media_id!);
  if (!media) return c.json({ error: "받을 수 있는 파일이 없습니다." }, 404);
  return c.json(await downloadFor(c.env, media));
});
