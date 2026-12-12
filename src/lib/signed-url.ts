/** 짧게 유효한 서명 주소(음성 파일 재생용). HMAC-SHA256(path|exp). */
import { timingSafeEqual } from "./hash";
import { base64url } from "./random";

const enc = new TextEncoder();

async function mac(secret: string, data: string): Promise<string> {
  if (!secret) throw new Error("MEDIA_URL_SECRET 비밀 변수가 설정되지 않았습니다.");
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data))));
}

export async function signPath(secret: string, path: string, ttlSeconds: number, now = Date.now()): Promise<string> {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  return `${path}?exp=${exp}&sig=${await mac(secret, `${path}|${exp}`)}`;
}

export async function verifyPath(secret: string, path: string, exp: string | undefined, sig: string | undefined, now = Date.now()): Promise<boolean> {
  if (!exp || !sig || !/^\d+$/.test(exp)) return false;
  if (Number(exp) < Math.floor(now / 1000)) return false;
  return timingSafeEqual(await mac(secret, `${path}|${exp}`), sig);
}

/** 비밀번호를 맞힌 받는 분 브라우저에 주는 잠금 해제 표(12시간). */
export async function signUnlock(secret: string, messageId: string, ttlSeconds = 12 * 3600, now = Date.now()): Promise<string> {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  return `${exp}.${await mac(secret, `unlock|${messageId}|${exp}`)}`;
}

export async function verifyUnlock(secret: string, messageId: string, value: string | undefined | null, now = Date.now()): Promise<boolean> {
  const [exp, sig] = (value ?? "").split(".");
  if (!exp || !sig || !/^\d+$/.test(exp) || Number(exp) < Math.floor(now / 1000)) return false;
  return timingSafeEqual(await mac(secret, `unlock|${messageId}|${exp}`), sig);
}
