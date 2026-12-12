/** 저장소(Stream·R2)에 걸친 미디어 공통 동작 */
import { markMediaDeleted, type MediaRow } from "./db/messages";
import type { Env } from "./env";
import { signPath } from "./lib/signed-url";
import { deleteVideo, signStreamToken, streamIframeUrl } from "./stream/client";

export async function deleteMediaFile(env: Env, media: MediaRow): Promise<void> {
  if (media.kind === "video" && media.stream_uid) await deleteVideo(env, media.stream_uid);
  if (media.kind === "audio" && media.r2_key) await env.AUDIO.delete(media.r2_key);
  await markMediaDeleted(env.DB, media.id);
}

export type Playback = { kind: "video"; iframe: string } | { kind: "audio"; src: string };

/** 짧게 유효한 재생 주소. 원본 주소·영상 ID는 드러나지 않습니다. */
export async function playbackFor(env: Env, media: MediaRow, ttlSeconds = 3600): Promise<Playback> {
  if (media.kind === "video") {
    return { kind: "video", iframe: streamIframeUrl(env, await signStreamToken(env, media.stream_uid!, { ttlSeconds })) };
  }
  return { kind: "audio", src: await signPath(env.MEDIA_URL_SECRET ?? "", `/media/a/${media.id}`, ttlSeconds) };
}
