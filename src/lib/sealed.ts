/**
 * 개인정보(구매자 휴대폰 등) 암호화: AES-256-GCM.
 * 키는 Worker 비밀 변수 DATA_KEY(base64 32바이트)에만 있습니다.
 * 형식: v1.<iv base64>.<암호문 base64>
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function unb64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function importKey(dataKey: string): Promise<CryptoKey> {
  if (!dataKey) throw new Error("DATA_KEY 비밀 변수가 설정되지 않았습니다.");
  const raw = unb64(dataKey);
  if (raw.length !== 32) throw new Error("DATA_KEY는 base64로 인코딩한 32바이트여야 합니다.");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(plain: string, dataKey: string): Promise<string> {
  const key = await importKey(dataKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(plain));
  return `v1.${b64(iv)}.${b64(new Uint8Array(ct))}`;
}

export async function unseal(sealed: string, dataKey: string): Promise<string> {
  const [ver, ivB64, ctB64] = sealed.split(".");
  if (ver !== "v1" || !ivB64 || !ctB64) throw new Error("알 수 없는 암호문 형식입니다.");
  const key = await importKey(dataKey);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(ivB64) }, key, unb64(ctB64));
  return dec.decode(pt);
}
