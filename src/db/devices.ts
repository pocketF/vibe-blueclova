/** 회사폰 등록(포장 화면 전용 로그인). 링크 코드·쿠키 토큰은 SHA-256 해시만 저장합니다. */
import { sha256Hex } from "../lib/hash";
import { randomToken } from "../lib/random";

export const DEVICE_COOKIE = "__Host-pf_pack";
/** 등록 링크 유효 기간 */
export const JOIN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 브라우저가 허용하는 쿠키 최대 기간(400일). 매번 쓸 때 다시 늘립니다. */
export const DEVICE_COOKIE_MAX_AGE = 400 * 24 * 60 * 60;
const TOUCH_EVERY_MS = 60 * 60 * 1000;

export interface DeviceRow {
  id: string;
  name: string;
  join_expires_at: number | null;
  joined_at: number | null;
  last_seen_at: number | null;
  revoked_at: number | null;
  created_at: number;
  created_by: string;
  pending: number;
}

export function cleanDeviceName(raw: string): string {
  return raw.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 30);
}

export async function createDeviceLink(
  db: D1Database,
  input: { name: string; createdBy: string; now?: number },
): Promise<{ id: string; code: string; expiresAt: number }> {
  const now = input.now ?? Date.now();
  const id = crypto.randomUUID();
  const code = randomToken();
  const expiresAt = now + JOIN_TTL_MS;
  await db
    .prepare(
      `INSERT INTO pack_devices (id, name, join_hash, join_expires_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, cleanDeviceName(input.name) || "회사폰", await sha256Hex(code), expiresAt, input.createdBy, now)
    .run();
  return { id, code, expiresAt };
}

/** 링크 코드로 등록 대기 중인 폰 이름(화면 표시용). 쓰였거나 만료·취소됐으면 null. */
export async function pendingDevice(db: D1Database, code: string, now = Date.now()): Promise<{ name: string } | null> {
  return db
    .prepare(`SELECT name FROM pack_devices WHERE join_hash = ? AND join_expires_at > ? AND revoked_at IS NULL`)
    .bind(await sha256Hex(code), now)
    .first<{ name: string }>();
}

/** 링크를 한 번만 쓰도록 원자적으로 소비하고 새 쿠키 토큰을 돌려줍니다. */
export async function joinDevice(db: D1Database, code: string, now = Date.now()): Promise<{ token: string; name: string } | null> {
  const token = randomToken();
  const row = await db
    .prepare(
      `UPDATE pack_devices SET join_hash = NULL, join_expires_at = NULL, token_hash = ?, joined_at = ?, last_seen_at = ?
       WHERE join_hash = ? AND join_expires_at > ? AND revoked_at IS NULL
       RETURNING name`,
    )
    .bind(await sha256Hex(token), now, now, await sha256Hex(code), now)
    .first<{ name: string }>();
  return row ? { token, name: row.name } : null;
}

export async function deviceByToken(
  db: D1Database,
  token: string,
  now = Date.now(),
): Promise<{ id: string; name: string } | null> {
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
  const row = await db
    .prepare(`SELECT id, name, last_seen_at FROM pack_devices WHERE token_hash = ? AND revoked_at IS NULL`)
    .bind(await sha256Hex(token))
    .first<{ id: string; name: string; last_seen_at: number | null }>();
  if (!row) return null;
  if (!row.last_seen_at || now - row.last_seen_at > TOUCH_EVERY_MS) {
    await db.prepare(`UPDATE pack_devices SET last_seen_at = ? WHERE id = ?`).bind(now, row.id).run();
  }
  return { id: row.id, name: row.name };
}

export async function listDevices(db: D1Database): Promise<DeviceRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name, join_expires_at, joined_at, last_seen_at, revoked_at, created_at, created_by,
              (join_hash IS NOT NULL) AS pending
       FROM pack_devices ORDER BY created_at DESC LIMIT 100`,
    )
    .all<DeviceRow>();
  return results;
}

export async function revokeDevice(db: D1Database, id: string, now = Date.now()): Promise<boolean> {
  const r = await db
    .prepare(`UPDATE pack_devices SET revoked_at = ?, join_hash = NULL WHERE id = ? AND revoked_at IS NULL`)
    .bind(now, id)
    .run();
  return (r.meta.changes ?? 0) > 0;
}
