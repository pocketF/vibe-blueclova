/**
 * 관리자·직원 로그인: Cloudflare Access.
 *
 * 비밀번호를 우리가 저장하지 않습니다. /admin, /api/admin 경로 앞에 Access를 두고
 * 대표님이 허용한 이메일만 일회용 코드로 로그인하게 합니다(직원 추가·삭제는 Access 대시보드).
 * Access가 요청마다 붙여 주는 서명 토큰(Cf-Access-Jwt-Assertion)을 여기서 다시 검증하므로,
 * 누가 Access를 우회해 Worker 주소로 직접 들어와도 막힙니다.
 */
import { createMiddleware } from "hono/factory";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { AppBindings, Env, Staff } from "../env";

export interface AccessSettings {
  teamDomain: string;
  aud: string;
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status: 401 | 403 | 503,
  ) {
    super(message);
  }
}

const jwksCache = new Map<string, JWTVerifyGetKey>();

function remoteJwks(teamDomain: string): JWTVerifyGetKey {
  let jwks = jwksCache.get(teamDomain);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
    jwksCache.set(teamDomain, jwks);
  }
  return jwks;
}

export function normalizeTeamDomain(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return trimmed.startsWith("https://") ? trimmed : `https://${trimmed}`;
}

export async function verifyAccessJwt(
  token: string,
  settings: AccessSettings,
  getKey: JWTVerifyGetKey = remoteJwks(settings.teamDomain),
): Promise<Staff> {
  try {
    const { payload } = await jwtVerify(token, getKey, {
      issuer: settings.teamDomain,
      audience: settings.aud,
      algorithms: ["RS256"],
    });
    const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
    if (!email) throw new AuthError("로그인 정보에 이메일이 없습니다.", 403);
    return { email };
  } catch (err) {
    if (err instanceof AuthError) throw err;
    throw new AuthError("로그인이 만료되었거나 올바르지 않습니다.", 401);
  }
}

export async function authenticateStaff(
  req: Request,
  env: Env,
  getKey?: JWTVerifyGetKey,
): Promise<Staff> {
  if (env.ENVIRONMENT === "development" && env.DEV_STAFF_EMAIL) {
    return { email: env.DEV_STAFF_EMAIL.toLowerCase() };
  }
  const teamDomain = normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN ?? "");
  const aud = (env.ACCESS_AUD ?? "").trim();
  if (!teamDomain || !aud) {
    // 설정이 빠지면 열어 두지 않고 막습니다.
    throw new AuthError("관리자 로그인이 아직 설정되지 않았습니다.", 503);
  }
  const token = req.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) throw new AuthError("로그인이 필요합니다.", 401);
  return verifyAccessJwt(token, { teamDomain, aud }, getKey);
}

export const requireStaff = createMiddleware<AppBindings>(async (c, next) => {
  try {
    c.set("staff", await authenticateStaff(c.req.raw, c.env));
  } catch (err) {
    if (err instanceof AuthError) return c.json({ error: err.message }, err.status);
    throw err;
  }
  await next();
});
