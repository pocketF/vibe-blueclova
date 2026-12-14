import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Env } from "../src/env";
import { createDeviceLink, DEVICE_COOKIE, JOIN_TTL_MS } from "../src/db/devices";
import { createOrder } from "../src/db/orders";

const ORIGIN = "https://msg.test";
const prodEnv = { ...env, DEMO_ORDERS: "" } as Env;
const adminEnv = { ...prodEnv, ENVIRONMENT: "development", DEV_STAFF_EMAIL: "boss@test" } as Env;

const get = (path: string, cookie?: string, e: Env = prodEnv) =>
  app.request(`${ORIGIN}${path}`, { headers: cookie ? { Cookie: cookie } : {} }, e);
const postForm = (path: string, body = "", cookie?: string, origin: string | null = ORIGIN, e: Env = prodEnv) =>
  app.request(
    `${ORIGIN}${path}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body,
    },
    e,
  );

function cookieFrom(res: Response): string {
  const sc = res.headers.get("Set-Cookie") ?? "";
  const m = sc.match(new RegExp(`${DEVICE_COOKIE}=([^;]+)`));
  if (!m) throw new Error("no cookie");
  return `${DEVICE_COOKIE}=${m[1]}`;
}

async function joined(name = "포장대 폰") {
  const link = await createDeviceLink(env.DB, { name, createdBy: "t" });
  const res = await postForm(`/pack/join/${link.code}`);
  expect(res.status).toBe(303);
  expect(res.headers.get("Location")).toBe("/pack");
  const sc = res.headers.get("Set-Cookie")!;
  expect(sc).toContain("HttpOnly");
  expect(sc).toContain("Secure");
  return { link, cookie: cookieFrom(res) };
}

describe("회사폰 등록", () => {
  it("등록 안 된 폰: /pack은 관리 포장 화면(실제)·시범 포장 화면(시험)으로, 포장 API는 401", async () => {
    expect((await get("/pack")).headers.get("Location")).toBe("/admin/pack");
    expect((await get("/pack", undefined, { ...env, DEMO_ORDERS: "on" } as Env)).headers.get("Location")).toBe("/demo/pack/cafe24");
    expect((await get("/api/pack/list")).status).toBe(401);
    expect((await get("/api/pack/list", `${DEVICE_COOKIE}=AAAAAAAAAAAAAAAAAAAAAA`)).status).toBe(401);
  });

  it("링크 GET은 보여 주기만 하고(미리보기가 써 버리지 않게), POST로 한 번만 등록", async () => {
    const link = await createDeviceLink(env.DB, { name: "포장대 폰", createdBy: "t" });
    const page = await get(`/pack/join/${link.code}`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("포장대 폰");
    expect(html).toContain(`action="/pack/join/${link.code}"`);
    expect((await get(`/pack/join/${link.code}`)).status).toBe(200); // GET을 여러 번 해도 그대로
    // 다른 사이트에서 보낸 등록은 막습니다
    expect((await postForm(`/pack/join/${link.code}`, "", undefined, "https://evil.example")).status).toBe(403);
    const ok = await postForm(`/pack/join/${link.code}`);
    expect(ok.status).toBe(303);
    const again = await postForm(`/pack/join/${link.code}`);
    expect(again.status).toBe(404);
    expect(await again.text()).toContain("이미 쓰였거나");
    expect((await get(`/pack/join/${link.code}`)).status).toBe(404);
    expect((await get("/pack/join/bad")).status).toBe(404);
  });

  it("기간이 지난 링크는 쓸 수 없어요", async () => {
    const link = await createDeviceLink(env.DB, { name: "옛 폰", createdBy: "t", now: Date.now() - JOIN_TTL_MS - 1000 });
    expect((await postForm(`/pack/join/${link.code}`)).status).toBe(404);
  });

  it("등록된 폰: /pack이 바로 포장 화면, 포장 API 사용, 다른 관리 화면은 안 열림", async () => {
    const { cookie } = await joined();
    const page = await get("/pack", cookie);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("/api/pack");
    expect(html).toContain("/pack/app.webmanifest");
    expect(page.headers.get("Set-Cookie")).toContain(DEVICE_COOKIE); // 쓸 때마다 기간 연장

    const r = await createOrder(
      env.DB,
      { orderNo: "DEV-1", recipientName: "김철수", buyerPhone: "01012345678", trackingNo: "711122223333", shipDate: "2027-05-05" },
      { staff: "s", dataKey: env.DATA_KEY },
    );
    expect(r.ok).toBe(true);
    const list = await get("/api/pack/list?date=2027-05-05", cookie);
    expect(list.status).toBe(200);
    const look = await app.request(
      `${ORIGIN}/api/pack/lookup`,
      { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie }, body: JSON.stringify({ tracking: "711122223333" }) },
      prodEnv,
    );
    expect(look.status).toBe(200);
    // 쿠키가 있어도 관리 화면·관리 API는 Access 로그인이 필요합니다
    expect((await get("/admin/orders", cookie)).status).not.toBe(200);
    expect((await get("/api/admin/pack/list", cookie)).status).not.toBe(200);
  });

  it("관리자가 만들고 취소: 취소된 폰은 바로 못 씀", async () => {
    const made = await postForm("/admin/devices", "name=" + encodeURIComponent("두번째 폰"), undefined, ORIGIN, adminEnv);
    expect(made.status).toBe(200);
    const html = await made.text();
    const code = html.match(/\/pack\/join\/([A-Za-z0-9_-]{22})/)![1];
    const res = await postForm(`/pack/join/${code}`);
    const cookie = cookieFrom(res);
    expect((await get("/api/pack/list", cookie)).status).toBe(200);

    const { results } = await env.DB.prepare(`SELECT id FROM pack_devices WHERE name = '두번째 폰'`).all<{ id: string }>();
    const rv = await postForm(`/admin/devices/${results[0]!.id}/revoke`, "", undefined, ORIGIN, adminEnv);
    expect(rv.status).toBe(303);
    expect((await get("/api/pack/list", cookie)).status).toBe(401);
    const back = await get("/pack", cookie);
    expect(back.headers.get("Location")).toBe("/admin/pack");
    expect((await get("/admin/devices", undefined, adminEnv)).status).toBe(200);
    expect((await get("/admin/devices")).status).not.toBe(200);
  });

  it("코드와 토큰은 해시만 저장", async () => {
    const { link, cookie } = await joined("해시 폰");
    const row = await env.DB.prepare(`SELECT * FROM pack_devices WHERE id = ?`).bind(link.id).first<Record<string, unknown>>();
    const all = JSON.stringify(row);
    expect(all).not.toContain(link.code);
    expect(all).not.toContain(cookie.split("=")[1]);
  });
});
