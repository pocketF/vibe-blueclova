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
/**
 * 비밀번호를 한 번 맞힌 휴대폰에 주는 열람 토큰. 같은 휴대폰에서는 다시 묻지 않도록
 * 보관 기간 내내 유효하게 발급합니다. 서명에 현재 비밀번호 해시가 들어가므로
 * 비밀번호가 바뀌면 이전 토큰은 무효가 됩니다. 메시지가 삭제되면 열람 자체가 막힙니다.
 */
export async function signUnlock(secret: string, messageId: string, pinHash: string, ttlSeconds: number, now = Date.now()): Promise<string> {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  return `${exp}.${await mac(secret, `unlock2|${messageId}|${exp}|${pinHash}`)}`;
}

export async function verifyUnlock(secret: string, messageId: string, pinHash: string, value: string | undefined | null, now = Date.now()): Promise<boolean> {
  const [exp, sig] = (value ?? "").split(".");
  if (!exp || !sig || !/^\d{1,12}$/.test(exp) || Number(exp) < Math.floor(now / 1000)) return false;
  return timingSafeEqual(await mac(secret, `unlock2|${messageId}|${exp}|${pinHash}`), sig);
}

/**
 * 고정 링크(/start)에서 주문 확인을 마친 보내는 분께 주는 업로드 주소 토큰.
 * 형식: s1.<메시지 ID>.<만료(초)>.<서명>. 서명에 현재 업로드 토큰 해시가 들어가므로
 * 관리자 화면에서 링크를 재발급하면 이 토큰도 함께 무효가 됩니다.
 */
export const START_ACCESS_PATTERN = /^s1\.([0-9a-f-]{36})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/;

export async function signStartAccess(secret: string, messageId: string, tokenHash: string, ttlSeconds: number, now = Date.now()): Promise<string> {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  return `s1.${messageId}.${exp}.${await mac(secret, `start|${messageId}|${exp}|${tokenHash}`)}`;
}

/** 형식과 만료만 먼저 확인해 메시지 ID를 돌려줍니다. 서명 확인은 verifyStartAccess로. */
export function parseStartAccess(value: string, now = Date.now()): { messageId: string; exp: string; sig: string } | null {
  const m = START_ACCESS_PATTERN.exec(value);
  if (!m || Number(m[2]) < Math.floor(now / 1000)) return null;
  return { messageId: m[1]!, exp: m[2]!, sig: m[3]! };
}

export async function verifyStartAccess(secret: string, parsed: { messageId: string; exp: string; sig: string }, tokenHash: string): Promise<boolean> {
  return timingSafeEqual(await mac(secret, `start|${parsed.messageId}|${parsed.exp}|${tokenHash}`), parsed.sig);
}

/**
 * 업로드 예비 경로(우리 서버를 거쳐 Stream으로 보내기)용 서명. 업로드 자리(media id)와 Stream 업로드 주소를 묶어,
 * 다른 주소로 보내게 바꿀 수 없게 합니다. 업로드 자리가 '올리는 중'일 때만 쓰이므로 따로 만료는 두지 않습니다.
 */
export async function signTusProxy(secret: string, mediaId: string, uploadUrl: string): Promise<string> {
  return mac(secret, `tusproxy|${mediaId}|${uploadUrl}`);
}

export async function verifyTusProxy(secret: string, mediaId: string, uploadUrl: string, sig: string | undefined): Promise<boolean> {
  if (!sig) return false;
  return timingSafeEqual(await mac(secret, `tusproxy|${mediaId}|${uploadUrl}`), sig);
}
