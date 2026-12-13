/** 저장소(Stream·R2)에 걸친 미디어 공통 동작 */
import { markMediaDeleted, setMediaSize, type MediaRow } from "./db/messages";
import type { Env } from "./env";
import { signPath } from "./lib/signed-url";
import { deleteVideo, ensureMp4Download, getVideo, signStreamToken, streamDownloadUrl, streamIframeUrl } from "./stream/client";

export async function deleteMediaFile(env: Env, media: MediaRow): Promise<void> {
  if (media.kind === "video" && media.stream_uid) await deleteVideo(env, media.stream_uid);
  if (media.kind === "audio" && media.r2_key) await env.AUDIO.delete(media.r2_key);
  await markMediaDeleted(env.DB, media.id);
}

export type Playback = { kind: "video"; iframe: string; width: number | null; height: number | null } | { kind: "audio"; src: string };

/** 짧게 유효한 재생 주소. 원본 주소·영상 ID는 드러나지 않습니다. */
export async function playbackFor(env: Env, media: MediaRow, ttlSeconds = 3600): Promise<Playback> {
  if (media.kind === "video") {
    let width = media.width ?? null;
    let height = media.height ?? null;
    if (!width || !height) {
      // 크기 저장 전에 올라온 영상: 한 번 물어보고 저장합니다(실패해도 재생은 그대로).
      try {
        const v = await getVideo(env, media.stream_uid!);
        if (v.width && v.height) {
          width = v.width;
          height = v.height;
          await setMediaSize(env.DB, media.id, width, height);
        }
      } catch (err) {
        console.error("영상 크기 조회 실패", err);
      }
    }
    return { kind: "video", iframe: streamIframeUrl(env, await signStreamToken(env, media.stream_uid!, { ttlSeconds })), width, height };
  }
  return { kind: "audio", src: await signPath(env.MEDIA_URL_SECRET ?? "", `/media/a/${media.id}`, ttlSeconds) };
}

export type Download = { ready: true; url: string } | { ready: false; percent: number; error?: boolean };

/**
 * 다운로드 주소. 영상은 Stream이 MP4를 따로 만들어야 해서 처음엔 "준비 중"을 돌려줄 수 있습니다.
 * 음성은 서명 주소에 dl=1을 붙여 파일로 내려받게 합니다.
 */
export async function downloadFor(env: Env, media: MediaRow): Promise<Download> {
  if (media.kind === "audio") {
    const signed = await signPath(env.MEDIA_URL_SECRET ?? "", `/media/a/${media.id}`, 1800);
    return { ready: true, url: `${signed}&dl=1` };
  }
  const st = await ensureMp4Download(env, media.stream_uid!);
  if (st.status === "ready") {
    return { ready: true, url: streamDownloadUrl(env, await signStreamToken(env, media.stream_uid!, { ttlSeconds: 1800, downloadable: true })) };
  }
  return { ready: false, percent: Math.round(st.percent), error: st.status === "error" };
}
