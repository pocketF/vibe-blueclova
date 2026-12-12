/**
 * 고정 링크 /start: 카페24 주문 알림톡 버튼에 넣는 주소.
 * 주문번호 + 주문자 휴대폰 번호가 맞으면 그 주문의 업로드 화면(/u/<서명 토큰>)으로 보냅니다.
 * 알림톡 버튼 주소에 주문번호 변수를 넣을 수 있으면 /start?order=<주문번호>로 미리 채웁니다.
 */
import { Hono } from "hono";
import { loadConfig } from "../config";
import { verifyBuyer } from "../db/start";
import type { AppBindings } from "../env";
import { sha256Hex } from "../lib/hash";
import { signStartAccess } from "../lib/signed-url";
import { StartPage } from "../pages/start";

/** 확인 후 받은 업로드 주소의 유효 기간. 지나면 고정 링크에서 다시 확인하면 됩니다. */
export const START_ACCESS_TTL_S = 3 * 86_400;

export const startPages = new Hono<AppBindings>();

startPages.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

startPages.get("/", (c) => {
  const orderNo = (c.req.query("order") ?? "").slice(0, 40);
  return c.html(<StartPage cfg={loadConfig(c.env)} orderNo={orderNo} />);
});

startPages.post("/", async (c) => {
  const cfg = loadConfig(c.env);
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const orderNo = typeof form.orderNo === "string" ? form.orderNo.slice(0, 60) : "";
  const phone = typeof form.phone === "string" ? form.phone.slice(0, 30) : "";
  const ip = c.req.header("CF-Connecting-IP") ?? "unknown";
  const ipHash = (await sha256Hex(`start|${ip}`)).slice(0, 32);

  const r = await verifyBuyer(c.env.DB, { orderNo, phone, ipHash }, c.env.DATA_KEY);
  if (!r.ok) {
    const status = r.reason === "locked" ? 429 : r.reason === "invalid_input" ? 400 : 401;
    return c.html(<StartPage cfg={cfg} orderNo={orderNo.trim()} error={r.reason} />, status);
  }
  const access = await signStartAccess(c.env.MEDIA_URL_SECRET ?? "", r.messageId, r.tokenHash, START_ACCESS_TTL_S);
  return c.redirect(`/u/${access}`, 303);
});
