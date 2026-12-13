import { Hono, type Context } from "hono";
import { requireStaff } from "../auth/access";
import { sameOriginWrites } from "../auth/origin";
import { loadConfig } from "../config";
import { cardUrl, createBatch, exportBatchCsv, listBatches, MAX_BATCH, unusedCards, voidCardByShortCode } from "../db/cards";
import { LabelsPrintPage, parseLabelSize } from "../pages/labels";
import { createOrder, importOrders, importTracking, listOrders, reissueUploadToken } from "../db/orders";

import type { AppBindings } from "../env";
import { kstDate, normalizeDate } from "../lib/time";
import { CardsPage } from "../pages/cards";
import { packPage } from "./pack";
import { cafe24Pages } from "./cafe24";
import { OrdersPage, type CreatedLink } from "../pages/orders";

export const adminPages = new Hono<AppBindings>();
adminPages.use("*", requireStaff, sameOriginWrites);

function uploadUrl(base: string, token: string) {
  return `${base.replace(/\/+$/, "")}/u/${token}`;
}

async function renderOrders(c: Context<AppBindings>, extra: Partial<Parameters<typeof OrdersPage>[0]> = {}) {
  const date = normalizeDate(c.req.query("date") ?? "") ?? kstDate();
  const q = (c.req.query("q") ?? "").trim().slice(0, 60);
  const orders = await listOrders(c.env.DB, q ? { q } : { shipDate: date });
  return c.html(<OrdersPage staff={c.get("staff").email} date={date} q={q} orders={orders} {...extra} />);
}

adminPages.get("/", (c) => c.redirect("/admin/orders"));
adminPages.route("/pack", packPage);
adminPages.route("/cafe24", cafe24Pages);
adminPages.get("/orders", (c) => renderOrders(c));

adminPages.post("/orders", async (c) => {
  const f = await c.req.parseBody();
  const s = (k: string) => (typeof f[k] === "string" ? (f[k] as string) : "");
  const result = await createOrder(
    c.env.DB,
    {
      orderNo: s("orderNo"),
      recipientName: s("recipientName"),
      buyerName: s("buyerName"),
      buyerPhone: s("buyerPhone"),
      shipDate: s("shipDate"),
      trackingNo: s("trackingNo"),
    },
    { staff: c.get("staff").email, dataKey: c.env.DATA_KEY },
  );
  if (!result.ok) return renderOrders(c, { error: `${result.orderNo}: ${result.error}` });
  const created: CreatedLink[] = [
    { orderNo: result.orderNo, recipientName: s("recipientName").trim(), url: uploadUrl(c.env.PUBLIC_BASE_URL, result.uploadToken) },
  ];
  return renderOrders(c, { created });
});

adminPages.post("/orders/import", async (c) => {
  const f = await c.req.parseBody();
  const text = typeof f.table === "string" ? f.table : "";
  if (text.length > 500_000) return renderOrders(c, { error: "붙여넣은 내용이 너무 깁니다. 나눠서 등록해 주세요." });
  const cfg = loadConfig(c.env);
  const summary = await importOrders(c.env.DB, text, {
    staff: c.get("staff").email,
    dataKey: c.env.DATA_KEY,
    videoKeyword: cfg.videoProductKeyword,
  });
  const created = summary.created.map((r) => ({
    orderNo: r.orderNo,
    recipientName: r.recipientName,
    url: uploadUrl(c.env.PUBLIC_BASE_URL, r.uploadToken),
  }));
  return renderOrders(c, { created, importResult: summary });
});

adminPages.post("/orders/tracking", async (c) => {
  const f = await c.req.parseBody();
  const text = typeof f.table === "string" ? f.table : "";
  if (text.length > 500_000) return renderOrders(c, { error: "붙여넣은 내용이 너무 깁니다. 나눠서 입력해 주세요." });
  const trackingResult = await importTracking(c.env.DB, text, { staff: c.get("staff").email });
  return renderOrders(c, { trackingResult });
});

adminPages.post("/orders/:id/reissue", async (c) => {
  const id = c.req.param("id");
  const token = await reissueUploadToken(c.env.DB, id, { staff: c.get("staff").email });
  if (!token) return renderOrders(c, { error: "주문을 찾을 수 없습니다." });
  const order = await c.env.DB.prepare(`SELECT order_no, recipient_name FROM orders WHERE id = ?`).bind(id).first<{
    order_no: string;
    recipient_name: string;
  }>();
  return renderOrders(c, {
    created: [{ orderNo: order!.order_no, recipientName: order!.recipient_name, url: uploadUrl(c.env.PUBLIC_BASE_URL, token) }],
  });
});

// ---- QR 스티커 ----

adminPages.get("/cards", async (c) => {
  const created = c.req.query("created");
  const batches = await listBatches(c.env.DB);
  const message = created ? { kind: "ok" as const, text: `${created}장을 만들었습니다. 라벨 파일을 내려받아 인쇄하세요.` } : undefined;
  return c.html(<CardsPage staff={c.get("staff").email} batches={batches} message={message} />);
});

adminPages.post("/cards/batches", async (c) => {
  const f = await c.req.parseBody();
  const quantity = Number(f.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_BATCH) {
    const batches = await listBatches(c.env.DB);
    return c.html(
      <CardsPage staff={c.get("staff").email} batches={batches} message={{ kind: "err", text: `수량은 1~${MAX_BATCH}장 사이로 입력해 주세요.` }} />,
      400,
    );
  }
  await createBatch(c.env.DB, quantity, { staff: c.get("staff").email, note: typeof f.note === "string" ? f.note : null });
  return c.redirect(`/admin/cards?created=${quantity}`, 303);
});

adminPages.get("/cards/batches/:id/labels.csv", async (c) => {
  const csv = await exportBatchCsv(c.env.DB, c.req.param("id"), c.env.PUBLIC_BASE_URL);
  if (csv === null) return c.text("없는 묶음입니다.", 404);
  return c.body(csv, 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="blueclova-qr-labels-${kstDate()}.csv"`,
    "Cache-Control": "no-store",
  });
});

adminPages.get("/cards/batches/:id/print", async (c) => {
  const cards = await unusedCards(c.env.DB, c.req.param("id"));
  if (cards === null) return c.text("없는 묶음입니다.", 404);
  const size = parseLabelSize(c.req.query("w"), c.req.query("h"), c.req.query("r"));
  c.header("Cache-Control", "no-store");
  return c.html(
    <LabelsPrintPage cards={cards.map((x) => ({ url: cardUrl(c.env.PUBLIC_BASE_URL, x.qr_token), code: x.short_code }))} size={size} brand={loadConfig(c.env).brandName} />,
  );
});

adminPages.post("/cards/void", async (c) => {
  const f = await c.req.parseBody();
  const result = await voidCardByShortCode(c.env.DB, typeof f.code === "string" ? f.code : "", { staff: c.get("staff").email });
  const batches = await listBatches(c.env.DB);
  const message = result.ok ? { kind: "ok" as const, text: "카드를 폐기했습니다." } : { kind: "err" as const, text: result.error };
  return c.html(<CardsPage staff={c.get("staff").email} batches={batches} message={message} />, result.ok ? 200 : 400);
});
