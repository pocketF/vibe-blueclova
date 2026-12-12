/**
 * 카페24 Admin API 연결(OAuth 2.0 authorization code).
 * - 접근 토큰 2시간, 갱신 토큰 2주. 갱신하면 새 갱신 토큰이 나오고 이전 것은 무효가 됩니다.
 * - 그래서 갱신은 lease_until로 한 번에 한 곳만 하고, 매시 정리 작업이 갱신 토큰이 오래되기 전에 미리 갱신합니다.
 * 앱 ID·비밀(CAFE24_CLIENT_ID / CAFE24_CLIENT_SECRET)은 Worker 비밀 변수에만 있습니다.
 */
import type { Env } from "../env";
import { seal, unseal } from "../lib/sealed";
import { randomToken } from "../lib/random";

export const CAFE24_SCOPES = ["mall.read_notification", "mall.write_notification"];
const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** 카페24 안내 기준보다 조금 짧게 잡습니다. */
const ACCESS_TTL_MS = 2 * HOUR - 10 * 60_000;
const REFRESH_TTL_MS = 14 * DAY - HOUR;
/** 갱신 토큰이 이만큼 남으면 미리 갱신합니다(문자를 한동안 안 보내도 연결이 끊기지 않게). */
const REFRESH_AHEAD_MS = 7 * DAY;
const LEASE_MS = 30_000;
const STATE_TTL_MS = 10 * 60_000;

export class Cafe24ConfigError extends Error {}
export class Cafe24AuthError extends Error {}

export interface Cafe24Status {
  configured: boolean;
  connected: boolean;
  mallId: string;
  refreshExpiresAt: number | null;
  connectedBy: string | null;
}

interface AuthRow {
  mall_id: string;
  access_token_enc: string;
  access_expires_at: number;
  refresh_token_enc: string;
  refresh_expires_at: number;
  lease_until: number | null;
  connected_by: string;
  updated_at: number;
}

export function cafe24Config(env: Partial<Env>) {
  const mallId = env.CAFE24_MALL_ID?.trim() ?? "";
  const clientId = env.CAFE24_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.CAFE24_CLIENT_SECRET?.trim() ?? "";
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(mallId) || !clientId || !clientSecret) return null;
  return { mallId, clientId, clientSecret, apiBase: `https://${mallId}.cafe24api.com/api/v2` };
}

function requireConfig(env: Env) {
  const cfg = cafe24Config(env);
  if (!cfg) throw new Cafe24ConfigError("카페24 설정(CAFE24_MALL_ID, CAFE24_CLIENT_ID, CAFE24_CLIENT_SECRET)이 없습니다.");
  return cfg;
}

export function redirectUri(env: Env): string {
  return `${env.PUBLIC_BASE_URL.replace(/\/+$/, "")}/admin/cafe24/callback`;
}

async function readRow(db: D1Database): Promise<AuthRow | null> {
  return db.prepare(`SELECT * FROM cafe24_auth WHERE id = 1`).first<AuthRow>();
}

export async function cafe24Status(env: Env, now = Date.now()): Promise<Cafe24Status> {
  const cfg = cafe24Config(env);
  const row = await readRow(env.DB);
  const connected = !!cfg && !!row && row.mall_id === cfg.mallId && row.refresh_expires_at > now;
  return {
    configured: !!cfg,
    connected,
    mallId: cfg?.mallId ?? "",
    refreshExpiresAt: row?.refresh_expires_at ?? null,
    connectedBy: row?.connected_by ?? null,
  };
}

/** 연결 시작: state를 저장하고 카페24 승인 화면 주소를 돌려줍니다. */
export async function startAuthorize(env: Env, staff: string, now = Date.now()): Promise<string> {
  const cfg = requireConfig(env);
  const state = randomToken();
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM oauth_states WHERE created_at < ?`).bind(now - STATE_TTL_MS),
    env.DB.prepare(`INSERT INTO oauth_states (state, staff, created_at) VALUES (?, ?, ?)`).bind(state, staff, now),
  ]);
  const q = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    state,
    redirect_uri: redirectUri(env),
    scope: CAFE24_SCOPES.join(" "),
  });
  return `${cfg.apiBase}/oauth/authorize?${q}`;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  mall_id?: string;
  scopes?: string[];
}

async function tokenRequest(env: Env, body: URLSearchParams): Promise<TokenResponse> {
  const cfg = requireConfig(env);
  const res = await fetch(`${cfg.apiBase}/oauth/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${cfg.clientId}:${cfg.clientSecret}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  const json = (await res.json().catch(() => null)) as (TokenResponse & { error?: string; error_description?: string }) | null;
  if (!res.ok || !json?.access_token || !json.refresh_token) {
    throw new Cafe24AuthError(`카페24 토큰 요청 실패 (${res.status} ${json?.error ?? ""})`);
  }
  if (json.mall_id && json.mall_id !== cfg.mallId) throw new Cafe24AuthError("다른 쇼핑몰의 토큰입니다.");
  return json;
}

async function saveTokens(env: Env, t: TokenResponse, staff: string, now: number) {
  const cfg = requireConfig(env);
  const [a, r] = await Promise.all([seal(t.access_token, env.DATA_KEY), seal(t.refresh_token, env.DATA_KEY)]);
  await env.DB.prepare(
    `INSERT INTO cafe24_auth (id, mall_id, access_token_enc, access_expires_at, refresh_token_enc, refresh_expires_at, scopes, lease_until, connected_by, updated_at)
     VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, ?8)
     ON CONFLICT(id) DO UPDATE SET mall_id = ?1, access_token_enc = ?2, access_expires_at = ?3, refresh_token_enc = ?4,
       refresh_expires_at = ?5, scopes = ?6, lease_until = NULL, connected_by = ?7, updated_at = ?8`,
  )
    .bind(cfg.mallId, a, now + ACCESS_TTL_MS, r, now + REFRESH_TTL_MS, (t.scopes ?? []).join(" "), staff, now)
    .run();
}

/** 승인 후 돌아온 주소 처리. state는 같은 직원이 10분 안에 만든 것만 한 번 받습니다. */
export async function finishAuthorize(env: Env, input: { code: string; state: string; staff: string }, now = Date.now()): Promise<void> {
  const claimed = await env.DB.prepare(`DELETE FROM oauth_states WHERE state = ? AND staff = ? AND created_at >= ? RETURNING state`)
    .bind(input.state, input.staff, now - STATE_TTL_MS)
    .first();
  if (!claimed) throw new Cafe24AuthError("연결 요청이 만료되었거나 올바르지 않습니다. 다시 연결해 주세요.");
  if (!input.code) throw new Cafe24AuthError("카페24 승인 코드가 없습니다.");
  const t = await tokenRequest(env, new URLSearchParams({ grant_type: "authorization_code", code: input.code, redirect_uri: redirectUri(env) }));
  await saveTokens(env, t, input.staff, now);
}

/** 갱신: lease를 잡은 곳만 카페24에 요청합니다. 못 잡으면 null(다른 곳이 갱신 중). */
async function refresh(env: Env, row: AuthRow, now: number): Promise<string | null> {
  const lease = await env.DB.prepare(
    `UPDATE cafe24_auth SET lease_until = ?1 WHERE id = 1 AND updated_at = ?2 AND (lease_until IS NULL OR lease_until < ?3)`,
  )
    .bind(now + LEASE_MS, row.updated_at, now)
    .run();
  if (!lease.meta.changes) return null;
  let t: TokenResponse;
  try {
    t = await tokenRequest(env, new URLSearchParams({ grant_type: "refresh_token", refresh_token: await unseal(row.refresh_token_enc, env.DATA_KEY) }));
  } catch (e) {
    await env.DB.prepare(`UPDATE cafe24_auth SET lease_until = NULL WHERE id = 1 AND updated_at = ?`).bind(row.updated_at).run();
    throw e;
  }
  await saveTokens(env, t, row.connected_by, now);
  return t.access_token;
}

/** 쓸 수 있는 접근 토큰. 연결 안 됨·갱신 실패면 예외, 다른 곳이 갱신 중이면 잠깐 기다렸다 다시 읽습니다. */
export async function accessToken(env: Env, opts: { force?: boolean } = {}): Promise<string> {
  const cfg = requireConfig(env);
  for (let attempt = 0; attempt < 4; attempt++) {
    const now = Date.now();
    const row = await readRow(env.DB);
    if (!row || row.mall_id !== cfg.mallId || row.refresh_expires_at <= now) throw new Cafe24AuthError("카페24가 연결되어 있지 않습니다.");
    if (!opts.force && row.access_expires_at > now && !(row.lease_until && row.lease_until > now)) {
      return unseal(row.access_token_enc, env.DATA_KEY);
    }
    const token = await refresh(env, row, now);
    if (token) return token;
    opts = {}; // 다른 곳이 갱신했으면 그 결과를 씁니다.
    await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
  }
  throw new Cafe24AuthError("카페24 토큰 갱신이 끝나지 않았습니다.");
}

/** 매시 정리 작업에서 호출: 갱신 토큰이 7일 이하로 남았으면 미리 갱신합니다. */
export async function keepAlive(env: Env, now = Date.now()): Promise<boolean> {
  const cfg = cafe24Config(env);
  if (!cfg) return false;
  const row = await readRow(env.DB);
  if (!row || row.mall_id !== cfg.mallId || row.refresh_expires_at <= now) return false;
  if (row.refresh_expires_at - now > REFRESH_AHEAD_MS) return false;
  return !!(await refresh(env, row, now));
}

/** 카페24 Admin API 호출. 401이면 한 번 강제 갱신 후 다시 시도합니다. */
export async function cafe24Fetch(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  const cfg = requireConfig(env);
  const call = async (token: string) => {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    headers.set("X-Cafe24-Api-Version", CAFE24_API_VERSION);
    if (init.body) headers.set("Content-Type", "application/json");
    return fetch(`${cfg.apiBase}/admin${path}`, { ...init, headers });
  };
  const res = await call(await accessToken(env));
  if (res.status !== 401) return res;
  return call(await accessToken(env, { force: true }));
}

/** 카페24 API 버전(개발자센터에 표시된 최신 버전). 바꿀 때는 응답 형식을 확인하세요. */
export const CAFE24_API_VERSION = "2026-09-01";
