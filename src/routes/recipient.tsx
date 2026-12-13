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
import { ensureMp4Download, signStreamToken, streamDownloadUrl } from "../stream/client";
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

/**
 * 저장용 파일을 우리 주소(같은 출처)로 내려줍니다. 아이폰 사파리는 다른 도메인(Stream) 파일 링크를
 * 내려받지 못하고, 화면 스크립트가 파일을 받아 "공유 → 비디오 저장"으로 사진 앱에 넣어야 해서
 * 같은 출처의 파일이 필요합니다. 안드로이드도 같은 파일을 받아 저장합니다.
 * 영상 MP4가 아직 준비 전이면 409 { ready:false, percent }.
 */
/** 저장 파일 이름: "포켓플라워_메시지_20261213.mp4"(한국 날짜). 한글은 filename*로, 옛 브라우저용 ASCII 이름도 같이. */
function saveName(brand: string, ext: string): string {
  const kst = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
  const name = `${(brand || "꽃").replace(/[\\/:*?"<>|\s]+/g, "")}_메시지_${kst}.${ext}`;
  return `attachment; filename="flower-message-${kst}.${ext}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

recipientApi.get("/:qr/file", async (c) => {
  const v = await findCard(c.env.DB, c.req.param("qr"));
  if (viewState(v) !== "ready") return c.json({ error: "받을 수 있는 파일이 없습니다." }, 404);
  const auth = await authorize(c, v!, undefined);
  if (!auth.ok) return c.json(auth.body, auth.status);
  const media = await getMedia(c.env.DB, v!.current_media_id!);
  if (!media) return c.json({ error: "받을 수 있는 파일이 없습니다." }, 404);
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  if (media.kind === "audio") {
    const obj = media.r2_key ? await c.env.AUDIO.get(media.r2_key) : null;
    if (!obj) return c.json({ error: "받을 수 있는 파일이 없습니다." }, 404);
    const type = obj.httpMetadata?.contentType ?? "audio/mp4";
    const ext = type.includes("webm") ? "webm" : type.includes("mpeg") ? "mp3" : "m4a";
    headers.set("Content-Type", type);
    headers.set("Content-Length", String(obj.size));
    headers.set("Content-Disposition", saveName(loadConfig(c.env).brandName, ext));
    return new Response(obj.body, { status: 200, headers });
  }
  const st = await ensureMp4Download(c.env, media.stream_uid!);
  if (st.status !== "ready") return c.json({ ready: false, percent: Math.round(st.percent), error: st.status === "error" }, 409);
  const url = streamDownloadUrl(c.env, await signStreamToken(c.env, media.stream_uid!, { ttlSeconds: 1800, downloadable: true }));
  // "준비됨" 직후에는 Stream 파일이 아직 안 퍼져 잠깐 실패할 수 있어(12-13 아이폰 첫 시도 실패), 두 번 더 시도합니다.
  let up = await fetch(url);
  for (const wait of [1000, 2000]) {
    if (up.ok && up.body) break;
    await new Promise((ok) => setTimeout(ok, wait));
    up = await fetch(url);
  }
  if (!up.ok || !up.body) return c.json({ ready: false, percent: 99, error: false }, 409);
  headers.set("Content-Type", "video/mp4");
  const len = up.headers.get("Content-Length");
  if (len) headers.set("Content-Length", len);
  headers.set("Content-Disposition", saveName(loadConfig(c.env).brandName, "mp4"));
  return new Response(up.body, { status: 200, headers });
});
