/**
 * 추측 불가능한 코드 생성. Math.random은 쓰지 않습니다.
 */

/** 128비트 난수를 base64url 22자로. QR 주소·업로드 링크 토큰용. */
export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return base64url(bytes);
}

export function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/**
 * 스티커에 찍는 짧은 코드 알파벳: 헷갈리는 0/O, 1/I/L 제외 (31자).
 * 8자리 = 약 8.5×10^11 경우. 직원 화면에서만 입력받고, 받는 분 재생에는 쓰지 않습니다.
 */
export const SHORT_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const SHORT_CODE_LENGTH = 8;

export function randomShortCode(): string {
  const n = SHORT_CODE_ALPHABET.length;
  // 편향 없는 추출: 256을 n의 배수로 자른 범위 밖 값은 버립니다.
  const limit = 256 - (256 % n);
  let out = "";
  while (out.length < SHORT_CODE_LENGTH) {
    const buf = crypto.getRandomValues(new Uint8Array(16));
    for (const b of buf) {
      if (b < limit && out.length < SHORT_CODE_LENGTH) out += SHORT_CODE_ALPHABET[b % n];
    }
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/** 직원이 입력한 짧은 코드를 정규화: 소문자·공백·하이픈을 허용합니다. */
export function normalizeShortCode(input: string): string | null {
  const cleaned = input.toUpperCase().replace(/[\s-]/g, "");
  if (cleaned.length !== SHORT_CODE_LENGTH) return null;
  for (const ch of cleaned) if (!SHORT_CODE_ALPHABET.includes(ch)) return null;
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
}
