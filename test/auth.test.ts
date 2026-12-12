import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from "jose";
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { authenticateStaff, AuthError, verifyAccessJwt } from "../src/auth/access";
import type { Env } from "../src/env";

const TEAM = "https://blueclova.cloudflareaccess.com";
const AUD = "test-aud";

async function keys() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  return { privateKey, jwks: createLocalJWKSet({ keys: [jwk] }) };
}

function sign(privateKey: CryptoKey, claims: Record<string, unknown>, opts: { iss?: string; aud?: string; exp?: string } = {}) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(opts.iss ?? TEAM)
    .setAudience(opts.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "1h")
    .sign(privateKey);
}

describe("Cloudflare Access token check", () => {
  it("accepts a valid token and returns the staff email", async () => {
    const { privateKey, jwks } = await keys();
    const token = await sign(privateKey, { email: "Owner@Blueclova.com" });
    expect(await verifyAccessJwt(token, { teamDomain: TEAM, aud: AUD }, jwks)).toEqual({
      email: "owner@blueclova.com",
    });
  });

  it.each([
    ["wrong audience", { aud: "other" }],
    ["wrong issuer", { iss: "https://evil.cloudflareaccess.com" }],
    ["expired", { exp: "-1m" }],
  ])("rejects %s", async (_name, opts) => {
    const { privateKey, jwks } = await keys();
    const token = await sign(privateKey, { email: "a@b.c" }, opts);
    await expect(verifyAccessJwt(token, { teamDomain: TEAM, aud: AUD }, jwks)).rejects.toBeInstanceOf(AuthError);
  });

  it("rejects a token signed by another key", async () => {
    const { jwks } = await keys();
    const other = await keys();
    const token = await sign(other.privateKey, { email: "a@b.c" });
    await expect(verifyAccessJwt(token, { teamDomain: TEAM, aud: AUD }, jwks)).rejects.toMatchObject({ status: 401 });
  });

  it("dev login bypass works only in development", async () => {
    const req = new Request("https://x/api/admin/me");
    const base = { ...env, ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "", DEV_STAFF_EMAIL: "dev@local" } as Env;
    expect(await authenticateStaff(req, { ...base, ENVIRONMENT: "development" })).toEqual({ email: "dev@local" });
    await expect(authenticateStaff(req, { ...base, ENVIRONMENT: "production" })).rejects.toMatchObject({ status: 503 });
  });
});

describe("HTTP", () => {
  it("health check is public", async () => {
    const res = await SELF.fetch("https://msg.test/api/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Robots-Tag")).toContain("noindex");
  });

  it("admin API is closed when login is not configured", async () => {
    const res = await SELF.fetch("https://msg.test/api/admin/me");
    expect(res.status).toBe(503);
  });
});
