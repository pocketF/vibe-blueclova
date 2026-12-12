import { Hono } from "hono";
import { loadConfig } from "../config";
import { linkCard, lookupTracking, packList } from "../db/pack";
import type { AppBindings } from "../env";
import { trackingTail } from "../lib/scan";
import { kstDate, normalizeDate } from "../lib/time";
import { PackPage } from "../pages/pack";

/** /admin/pack (화면) — adminPages 아래에 붙어 로그인·출처 검사를 함께 받습니다. */
export const packPage = new Hono<AppBindings>();
packPage.get("/", (c) => {
  c.header("Cache-Control", "no-store");
  return c.html(<PackPage staff={c.get("staff").email} />);
});

/** /api/admin/pack (스캔 화면이 부르는 API) */
export const packApi = new Hono<AppBindings>();

packApi.get("/list", async (c) => {
  const date = normalizeDate(c.req.query("date") ?? "") ?? kstDate();
  const rows = await packList(c.env.DB, date);
  return c.json({
    date,
    total: rows.length,
    linked: rows.filter((r) => r.card_code).length,
    orders: rows.map((r) => ({
      id: r.id,
      recipientName: r.recipient_name,
      trackingLast4: trackingTail(r.tracking_no),
      cardCode: r.card_code,
      uploaded: !!r.has_media,
    })),
  });
});

packApi.post("/lookup", async (c) => {
  const body = await c.req.json<{ tracking?: unknown }>().catch(() => ({}) as { tracking?: unknown });
  const r = await lookupTracking(c.env.DB, typeof body.tracking === "string" ? body.tracking : "");
  if (!r.ok) return c.json(r, r.code === "not_video" ? 404 : 400);
  const o = r.order;
  return c.json({
    ok: true,
    order: {
      id: o.id,
      recipientName: o.recipient_name,
      trackingLast4: trackingTail(o.tracking_no),
      shipDate: o.ship_date,
      cardCode: o.card_code,
      uploaded: !!o.has_media,
    },
  });
});

packApi.post("/link", async (c) => {
  const body = await c.req.json<{ orderId?: unknown; card?: unknown; replace?: unknown }>().catch(() => ({}) as Record<string, unknown>);
  if (typeof body.orderId !== "string" || typeof body.card !== "string") return c.json({ ok: false, code: "bad_input", error: "잘못된 요청입니다." }, 400);
  const r = await linkCard(
    c.env.DB,
    { orderId: body.orderId, card: body.card, replace: body.replace === true },
    { staff: c.get("staff").email, cfg: loadConfig(c.env) },
  );
  return c.json(r, r.ok ? 200 : 409);
});
