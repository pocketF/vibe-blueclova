import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Env } from "../src/env";

const devEnv = { ...env, ENVIRONMENT: "development", DEV_STAFF_EMAIL: "staff@test" } as Env;
const ORIGIN = "https://msg.test";

function post(path: string, form: Record<string, string>, origin: string | null = ORIGIN) {
  const headers: Record<string, string> = {};
  if (origin) headers.Origin = origin;
  return app.request(`${ORIGIN}${path}`, { method: "POST", body: new URLSearchParams(form), headers }, devEnv);
}

describe("admin pages", () => {
  it("requires login", async () => {
    const res = await app.request(`${ORIGIN}/admin/orders`, {}, env);
    expect(res.status).toBe(503);
  });

  it("blocks cross-site form posts", async () => {
    expect((await post("/admin/cards/batches", { quantity: "5" }, "https://evil.example")).status).toBe(403);
    expect((await post("/admin/cards/batches", { quantity: "5" }, null)).status).toBe(403);
  });

  it("registers an order and shows its upload link once", async () => {
    const res = await post("/admin/orders", { orderNo: "P-1", recipientName: "김받는", buyerPhone: "010-1234-5678", shipDate: "2026-12-12" });
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toMatch(/https:\/\/msg\.blueclova\.com\/u\/[A-Za-z0-9_-]{22}/);
    const list = await (await app.request(`${ORIGIN}/admin/orders?date=2026-12-12`, {}, devEnv)).text();
    expect(list).toContain("김받는");
    expect(list).toContain("업로드 전");
    expect(list).not.toMatch(/\/u\/[A-Za-z0-9_-]{22}/);
  });

  it("creates a sticker batch and downloads labels", async () => {
    const res = await post("/admin/cards/batches", { quantity: "3", note: "n" });
    expect(res.status).toBe(303);
    const page = await (await app.request(`${ORIGIN}/admin/cards`, {}, devEnv)).text();
    const href = page.match(/\/admin\/cards\/batches\/[^"]+\/labels\.csv/)![0];
    const csv = await app.request(`${ORIGIN}${href}`, {}, devEnv);
    expect(csv.headers.get("Content-Type")).toContain("text/csv");
    expect((await csv.text()).trim().split("\r\n")).toHaveLength(4);
  });

  it("escapes staff-entered text", async () => {
    await post("/admin/orders", { orderNo: "P-2", recipientName: "<script>x</script>", buyerPhone: "01012345678", shipDate: "2026-12-14" });
    const list = await (await app.request(`${ORIGIN}/admin/orders?date=2026-12-14`, {}, devEnv)).text();
    expect(list).not.toContain("<script>x</script>");
    expect(list).toContain("&lt;script&gt;");
  });
});

describe("label print page", () => {
  it("renders one label page per unused card with QR and code", async () => {
    await post("/admin/cards/batches", { quantity: "4", note: "print" });
    const page = await (await app.request(`${ORIGIN}/admin/cards`, {}, devEnv)).text();
    const href = page.match(/\/admin\/cards\/batches\/[^"]+\/print/)![0];
    const html = await (await app.request(`${ORIGIN}${href}?w=50&h=30`, {}, devEnv)).text();
    expect(html.match(/class="label"/g)).toHaveLength(4);
    expect(html.match(/<svg /g)).toHaveLength(4);
    expect(html).toContain("@page{size:50mm 30mm;margin:0}");
    expect(html).toMatch(/[2-9A-Z]{4}<br\/>[2-9A-Z]{4}/);
  });

  it("ignores silly label sizes", async () => {
    const { parseLabelSize } = await import("../src/pages/labels");
    expect(parseLabelSize("5", "abc")).toEqual({ w: 40, h: 30, rotate: false });
    expect(parseLabelSize("40", "20", "1")).toEqual({ w: 40, h: 20, rotate: true });
  });
});
