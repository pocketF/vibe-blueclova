/**
 * 회사폰 등록(포장 화면 전용 로그인).
 * - 관리자가 /admin/devices에서 링크를 만들고(또는 매장 PC에서 scripts/pack-device.mjs), 회사폰에서 그 링크를 한 번 열어 등록합니다.
 * - 등록된 폰은 쿠키로 /pack 화면과 /api/pack(포장 API)만 씁니다. 주문 관리 등 다른 관리 화면은 열리지 않습니다.
 */
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { requireStaff } from "../auth/access";
import { sameOriginWrites } from "../auth/origin";
import {
  DEVICE_COOKIE,
  DEVICE_COOKIE_MAX_AGE,
  createDeviceLink,
  deviceByToken,
  joinDevice,
  listDevices,
  pendingDevice,
  revokeDevice,
} from "../db/devices";
import type { AppBindings } from "../env";
import { DevicesPage, JoinPage } from "../pages/devices";
import { PackPage } from "../pages/pack";
import { TOKEN_PATTERN } from "../lib/random";
import { makePackApi } from "./pack";

const isDemo = (env: AppBindings["Bindings"]) => (env.DEMO_ORDERS ?? "").trim() === "on";

function setDeviceCookie(c: Parameters<typeof setCookie>[0], token: string) {
  setCookie(c, DEVICE_COOKIE, token, { path: "/", secure: true, httpOnly: true, sameSite: "Lax", maxAge: DEVICE_COOKIE_MAX_AGE });
}

/** 홈 화면에 추가했을 때 앱처럼 열리게 하는 설명 파일 */
export function packManifest(start: string, name: string) {
  return JSON.stringify({
    name,
    short_name: "포장 스캔",
    id: start,
    start_url: start,
    scope: start,
    display: "standalone",
    orientation: "portrait",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    lang: "ko",
    icons: [
      { src: "/assets/pack-192.png", sizes: "192x192", type: "image/png" },
      { src: "/assets/pack-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
    ],
  });
}

export const devicePages = new Hono<AppBindings>();
devicePages.use("*", sameOriginWrites);

/** 회사폰에서 여는 주소. 등록된 폰이면 포장 화면, 아니면 관리 화면 포장 스캔(시험 사이트는 시범 포장 화면). */
devicePages.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const token = getCookie(c, DEVICE_COOKIE);
  const device = token ? await deviceByToken(c.env.DB, token) : null;
  if (device) {
    setDeviceCookie(c, token!); // 쓸 때마다 기간을 다시 늘립니다
    return c.html(<PackPage staff={device.name} api="/api/pack" backHref="" manifest="/pack/app.webmanifest" />);
  }
  if (token) deleteCookie(c, DEVICE_COOKIE, { path: "/", secure: true });
  return c.redirect(isDemo(c.env) ? "/demo/pack/cafe24" : "/admin/pack", 302);
});

devicePages.get("/app.webmanifest", (c) => {
  c.header("Content-Type", "application/manifest+json; charset=utf-8");
  c.header("Cache-Control", "no-store");
  return c.body(packManifest("/pack", "포장 스캔"));
});

const JOIN_GONE = "이 링크는 이미 쓰였거나 기간(7일)이 지났어요. 관리자에게 새 링크를 받아 주세요.";

devicePages.get("/join/:code", async (c) => {
  c.header("Cache-Control", "no-store");
  const code = c.req.param("code");
  const pending = TOKEN_PATTERN.test(code) ? await pendingDevice(c.env.DB, code) : null;
  if (!pending) return c.html(<JoinPage error={JOIN_GONE} />, 404);
  return c.html(<JoinPage name={pending.name} action={`/pack/join/${code}`} />);
});

devicePages.post("/join/:code", async (c) => {
  c.header("Cache-Control", "no-store");
  const code = c.req.param("code");
  const joined = TOKEN_PATTERN.test(code) ? await joinDevice(c.env.DB, code) : null;
  if (!joined) return c.html(<JoinPage error={JOIN_GONE} />, 404);
  setDeviceCookie(c, joined.token);
  return c.redirect("/pack", 303);
});

/** 등록된 폰만: 쿠키를 확인하고 그 폰 이름을 직원으로 기록합니다. */
const requireDevice = createMiddleware<AppBindings>(async (c, next) => {
  const token = getCookie(c, DEVICE_COOKIE);
  const device = token ? await deviceByToken(c.env.DB, token) : null;
  if (!device) return c.json({ error: "이 폰은 등록이 취소됐거나 등록되지 않았어요. 관리자에게 새 등록 링크를 받아 주세요." }, 401);
  c.set("staff", { email: `폰:${device.name}` });
  await next();
});

export const deviceApi = new Hono<AppBindings>();
deviceApi.use("*", requireDevice, sameOriginWrites);
deviceApi.route("/", makePackApi());

/** /admin/devices: 관리자(Access 로그인)만 */
export const deviceAdminPages = new Hono<AppBindings>();
deviceAdminPages.use("*", requireStaff, sameOriginWrites);

deviceAdminPages.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  return c.html(<DevicesPage staff={c.get("staff").email} devices={await listDevices(c.env.DB)} />);
});

deviceAdminPages.post("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const f = await c.req.parseBody();
  const name = typeof f.name === "string" ? f.name : "";
  const staff = c.get("staff").email;
  const link = await createDeviceLink(c.env.DB, { name, createdBy: staff });
  const url = `${new URL(c.req.url).origin}/pack/join/${link.code}`;
  const devices = await listDevices(c.env.DB);
  const created = devices.find((d) => d.id === link.id);
  return c.html(<DevicesPage staff={staff} devices={devices} link={{ name: created?.name ?? name, url }} />);
});

deviceAdminPages.post("/:id/revoke", async (c) => {
  await revokeDevice(c.env.DB, c.req.param("id"));
  return c.redirect("/admin/devices", 303);
});
