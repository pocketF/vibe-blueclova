/**
 * Cloudflare Stream API (영상). 모든 영상은 서명 URL 필수(requiresignedurls)로 올립니다.
 * API 토큰·서명 키는 Worker 비밀 변수에만 있습니다.
 */
import type { Env } from "../env";
import { timingSafeEqual } from "../lib/hash";
import { base64url } from "../lib/random";

const API = "https://api.cloudflare.com/client/v4";

export class StreamConfigError extends Error {}

function requireConfig(env: Env) {
  if (!env.CF_ACCOUNT_ID || !env.STREAM_API_TOKEN) {
    throw new StreamConfigError("영상 저장소(Cloudflare Stream)가 아직 설정되지 않았습니다.");
  }
  return { account: env.CF_ACCOUNT_ID, token: env.STREAM_API_TOKEN };
}

function tusMeta(pairs: Record<string, string | null>): string {
  return Object.entries(pairs)
    .map(([k, v]) => (v === null ? k : `${k} ${btoa(v)}`))
    .join(",");
}

export interface TusUpload {
  uploadUrl: string;
  uid: string;
}

/** 일회용 tus 업로드 주소 발급. 길이 상한은 Stream이 강제합니다. */
export async function createTusUpload(
  env: Env,
  opts: { uploadLength: number; maxDurationSeconds: number; messageId: string },
): Promise<TusUpload> {
  const { account, token } = requireConfig(env);
  const expiry = new Date(Date.now() + 6 * 3600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const res = await fetch(`${API}/accounts/${account}/stream?direct_user=true`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Tus-Resumable": "1.0.0",
      "Upload-Length": String(opts.uploadLength),
      "Upload-Metadata": tusMeta({
        maxDurationSeconds: String(opts.maxDurationSeconds),
        requiresignedurls: null,
        expiry,
        name: `message-${opts.messageId}`,
      }),
    },
  });
  const location = res.headers.get("Location");
  if (!res.ok || !location) {
    throw new Error(`Stream 업로드 주소 발급 실패: HTTP ${res.status}`);
  }
  const uid = res.headers.get("stream-media-id") ?? new URL(location).pathname.split("/").filter(Boolean).pop();
  if (!uid || !/^[a-f0-9]{32}$/.test(uid)) throw new Error("Stream 영상 ID를 읽지 못했습니다.");
  return { uploadUrl: location, uid };
}

export interface StreamVideoState {
  state: "pendingupload" | "downloading" | "queued" | "inprogress" | "ready" | "error" | "missing";
  readyToStream: boolean;
  duration: number | null;
  size: number | null;
  width?: number | null;
  height?: number | null;
}

export async function getVideo(env: Env, uid: string): Promise<StreamVideoState> {
  const { account, token } = requireConfig(env);
  const res = await fetch(`${API}/accounts/${account}/stream/${uid}`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) return { state: "missing", readyToStream: false, duration: null, size: null };
  if (!res.ok) throw new Error(`Stream 조회 실패: HTTP ${res.status}`);
  const body = (await res.json()) as {
    result: { readyToStream: boolean; status?: { state?: string }; duration?: number; size?: number; input?: { width?: number; height?: number } };
  };
  const r = body.result;
  return {
    state: (r.status?.state as StreamVideoState["state"]) ?? "queued",
    readyToStream: !!r.readyToStream,
    duration: typeof r.duration === "number" && r.duration >= 0 ? r.duration : null,
    size: typeof r.size === "number" ? r.size : null,
    width: typeof r.input?.width === "number" && r.input.width > 0 ? r.input.width : null,
    height: typeof r.input?.height === "number" && r.input.height > 0 ? r.input.height : null,
  };
}

export async function deleteVideo(env: Env, uid: string): Promise<void> {
  const { account, token } = requireConfig(env);
  const res = await fetch(`${API}/accounts/${account}/stream/${uid}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok && res.status !== 404) throw new Error(`Stream 삭제 실패: HTTP ${res.status}`);
}

const enc = new TextEncoder();

/** 서명 재생 토큰(RS256). 수명은 기본 1시간, Stream 상한은 24시간. */
export async function signStreamToken(
  env: Env,
  uid: string,
  opts: { ttlSeconds?: number; downloadable?: boolean } = {},
): Promise<string> {
  if (!env.STREAM_SIGNING_KEY_ID || !env.STREAM_SIGNING_JWK) {
    throw new StreamConfigError("영상 서명 키가 아직 설정되지 않았습니다.");
  }
  const jwk = JSON.parse(atob(env.STREAM_SIGNING_JWK)) as JsonWebKey;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const ttl = Math.min(opts.ttlSeconds ?? 3600, 24 * 3600);
  const header = { alg: "RS256", kid: env.STREAM_SIGNING_KEY_ID };
  const payload: Record<string, unknown> = { sub: uid, kid: env.STREAM_SIGNING_KEY_ID, exp: now + ttl, nbf: now - 60 };
  if (opts.downloadable) payload.downloadable = true;
  const part = (o: object) => base64url(enc.encode(JSON.stringify(o)));
  const unsigned = `${part(header)}.${part(payload)}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(unsigned));
  return `${unsigned}.${base64url(new Uint8Array(sig))}`;
}

export function streamIframeUrl(env: Env, signedToken: string): string {
  return `https://customer-${env.STREAM_CUSTOMER_CODE}.cloudflarestream.com/${signedToken}/iframe`;
}

/**
 * Stream 웹훅 서명 검증: 헤더 `Webhook-Signature: time=<unix>,sig1=<hex>`,
 * 서명 = HMAC-SHA256(secret, `${time}.${body}`). 5분 넘은 요청은 거부.
 */
export async function verifyStreamWebhook(secret: string, header: string | null, body: string, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=", 2) as [string, string]));
  const time = Number(parts.time);
  if (!Number.isFinite(time) || Math.abs(nowSec - time) > 300 || !parts.sig1) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${parts.time}.${body}`)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return timingSafeEqual(hex, parts.sig1);
}

export type DownloadStatus = { status: "ready" | "inprogress" | "error" | "none"; percent: number };

/** MP4 다운로드 상태. 없으면 만들기를 요청합니다(영상이 재생 가능해야 함). */
export async function ensureMp4Download(env: Env, uid: string): Promise<DownloadStatus> {
  const { account, token } = requireConfig(env);
  const url = `${API}/accounts/${account}/stream/${uid}/downloads`;
  const read = (body: { result?: { default?: { status?: string; percentComplete?: number } } }): DownloadStatus => {
    const d = body.result?.default;
    if (!d?.status) return { status: "none", percent: 0 };
    return { status: d.status as DownloadStatus["status"], percent: d.percentComplete ?? 0 };
  };
  const got = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!got.ok) throw new Error(`Stream 다운로드 조회 실패: HTTP ${got.status}`);
  const current = read(await got.json());
  if (current.status !== "none") return current;
  const made = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
  if (!made.ok) throw new Error(`Stream 다운로드 생성 실패: HTTP ${made.status}`);
  return read(await made.json());
}

export function streamDownloadUrl(env: Env, signedToken: string): string {
  return `https://customer-${env.STREAM_CUSTOMER_CODE}.cloudflarestream.com/${signedToken}/downloads/default.mp4`;
}
