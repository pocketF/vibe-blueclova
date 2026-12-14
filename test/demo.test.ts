import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import app from "../src/index";
import type { Env } from "../src/env";
import { DEMO_ACTOR_PREFIX, DEMO_DAILY_LIMIT, demoActor, kstDayStart } from "../src/routes/demo";
import { createOrder } from "../src/db/orders";
import { createBatch } from "../src/db/cards";
import { kstDate } from "../src/lib/time";
import { pruneVerifyAttempts } from "../src/db/start";

const BASE = "https://msg.test";
const onEnv = { ...env, DEMO_ORDERS: "on", PUBLIC_BASE_URL: BASE } as Env;

async function req(path: string, init?: RequestInit, e: Env = onEnv) {
  const ctx = createExecutionContext();
  const res = await app.fetch(new Request(BASE + path, init), e, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

function postRaw(body: Record<string, string>, origin: string | null = BASE, e: Env = onEnv) {
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  if (origin) headers.Origin = origin;
  return req("/demo", { method: "POST", headers, body: new URLSearchParams(body).toString(), redirect: "manual" }, e);
}

/** 만들기에 성공하면 303으로 결과 주소(/demo/r/<키>)로 가므로, 그 화면까지 따라갑니다. */
async function post(body: Record<string, string>, origin: string | null = BASE, e: Env = onEnv) {
  const res = await postRaw(body, origin, e);
  if (res.status !== 303) return res;
  const loc = res.headers.get("Location")!;
  expect(loc).toMatch(/^\/demo\/r\/[A-Za-z0-9_-]{22}$/);
  return req(loc, undefined, e);
}

describe("시험 사이트 전용 시범 주문 /demo", () => {
  it("DEMO_ORDERS가 on이 아니면 없는 주소처럼 막습니다(실제 서비스 기본값)", async () => {
    expect((await req("/demo", undefined, env as Env)).status).toBe(404);
    expect((await post({ phone: "010-1234-5678" }, BASE, { ...env, DEMO_ORDERS: "" } as Env)).status).toBe(404);
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders WHERE created_by LIKE ? || '%'`).bind(DEMO_ACTOR_PREFIX).first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it("다른 사이트에서 보낸 폼은 받지 않습니다", async () => {
    expect((await post({ phone: "010-1234-5678" }, "https://evil.example")).status).toBe(403);
    expect((await post({ phone: "010-1234-5678" }, null)).status).toBe(403);
    // 다른 사이트가 Sec-Fetch-Site를 내세워도 Origin이 다르면 막습니다.
    const forged = await req("/demo", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://evil.example", "Sec-Fetch-Site": "same-origin" },
      body: "phone=010-1234-5678",
    });
    expect(forged.status).toBe(403);
    const crossNull = await req("/demo", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "null", "Sec-Fetch-Site": "cross-site" },
      body: "phone=010-1234-5678",
    });
    expect(crossNull.status).toBe(403);
  });

  it("no-referrer 화면의 폼 전송(Origin: null + Sec-Fetch-Site: same-origin)은 받습니다", async () => {
    const res = await req("/demo", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "null", "Sec-Fetch-Site": "same-origin" },
      body: "phone=010-1234-5678",
      redirect: "manual",
    });
    expect(res.status).toBe(303);
  });

  it("시범 주문(송장 포함)과 카드를 만들고, 업로드 → 시범 포장 연결 → QR 재생 순서가 됩니다", async () => {
    const form = await req("/demo");
    expect(form.status).toBe(200);
    expect(await form.text()).toContain("시범 주문 만들기");

    const res = await post({ phone: "010-1234-5678", recipient: "엄마" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const html = await res.text();
    const orderNo = html.match(/id="orderNo">([^<]+)</)![1]!;
    expect(orderNo).toMatch(/^TEST-\d{8}-\d{6}$/);
    expect(html).toContain(`${BASE}/start?order=${orderNo}`);
    const key = html.match(/id="packLink" href="[^"]*\/demo\/pack\/([A-Za-z0-9_-]{22})"/)![1]!;
    const qrUrl = html.match(/id="qrLink" href="([^"]+)"/)![1]!;
    expect(qrUrl).toMatch(new RegExp(`^${BASE.toUpperCase()}/[0-9A-Z]{12}$`));
    const tracking = html.match(/송장번호 (\d{3}-\d{4}-\d{4})/)![1]!;

    const row = await env.DB.prepare(`SELECT o.id, o.tracking_no, o.ship_date, o.shipped_at FROM orders o WHERE o.order_no = ?`)
      .bind(orderNo)
      .first<{ id: string; tracking_no: string; ship_date: string; shipped_at: number | null }>();
    expect(row!.tracking_no).toBe(tracking.replace(/-/g, ""));
    expect(row!.shipped_at).toBeNull(); // 포장 전
    // 포장을 건너뛰어도 지워지도록 만들 때부터 삭제 기한이 있습니다.
    const msg = await env.DB.prepare(`SELECT delete_at FROM messages WHERE order_id = ?`).bind(row!.id).first<{ delete_at: number | null }>();
    expect(msg!.delete_at).toBeGreaterThan(Date.now());

    // 1) 보내는 분: 고정 링크에서 확인하면 업로드 화면
    const start = await req("/start", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "CF-Connecting-IP": "10.9.9.9" },
      body: new URLSearchParams({ orderNo, phone: "01012345678" }).toString(),
      redirect: "manual",
    });
    expect(start.status).toBe(303);
    const upload = await req(start.headers.get("Location")!);
    expect(await upload.text()).toContain("엄마님께 보낼 메시지");

    // 2) 시범 포장: 화면은 시범 API를 쓰고, 목록·송장 조회·카드 연결이 됩니다.
    const packPage = await req(`/demo/pack/${key}`);
    expect(packPage.status).toBe(200);
    expect(await packPage.text()).toContain(`data-api="/api/demo/pack/${key}"`);
    const list = (await (await req(`/api/demo/pack/${key}/list`)).json()) as { orders: { id: string }[] };
    expect(list.orders.map((o) => o.id)).toContain(row!.id);
    const look = await req(`/api/demo/pack/${key}/lookup`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ tracking }) });
    expect(look.status).toBe(200);
    const link = await req(`/api/demo/pack/${key}/link`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ orderId: row!.id, card: qrUrl }) });
    expect(link.status).toBe(200);
    const after = await env.DB.prepare(`SELECT o.shipped_at, c.status FROM orders o JOIN cards c ON c.order_id = o.id WHERE o.id = ?`).bind(row!.id).first<{ shipped_at: number; status: string }>();
    expect(after!.status).toBe("linked");
    expect(after!.shipped_at).not.toBeNull();

    // 3) 받는 분 QR 화면이 열립니다.
    expect((await req(new URL(qrUrl).pathname)).status).toBe(200);
  });

  it("시범 포장 API는 그 참가자의 시범 주문·카드만 다루고, 꺼져 있으면 404입니다", async () => {
    const real = await createOrder(env.DB, { orderNo: "REAL-0001", recipientName: "실제", buyerPhone: "010-5555-6666", shipDate: kstDate(), trackingNo: "95300001111" }, { staff: "staff@shop", dataKey: env.DATA_KEY });
    if (!real.ok) throw new Error(real.error);
    const batch = await createBatch(env.DB, 1, { staff: "staff@shop" });
    const realCard = (await env.DB.prepare(`SELECT qr_token FROM cards WHERE batch_id = ?`).bind(batch).first<{ qr_token: string }>())!.qr_token;

    const make = async () => {
      const html = await (await post({ phone: "010-1234-5678" })).text();
      const orderNo = html.match(/id="orderNo">([^<]+)</)![1]!;
      const key = html.match(/\/demo\/pack\/([A-Za-z0-9_-]{22})"/)![1]!;
      const card = html.match(/id="qrLink" href="([^"]+)"/)![1]!;
      const tracking = html.match(/송장번호 (\d{3}-\d{4}-\d{4})/)![1]!;
      const id = (await env.DB.prepare(`SELECT id FROM orders WHERE order_no = ?`).bind(orderNo).first<{ id: string }>())!.id;
      return { key, card, tracking, id };
    };
    const json = { "Content-Type": "application/json", Origin: BASE };
    const victim = await make();
    const attacker = await make();
    const api = (k: string, path: string, body?: unknown) =>
      req(`/api/demo/pack/${k}/${path}`, body === undefined ? undefined : { method: "POST", headers: json, body: JSON.stringify(body) });

    // 피해자 주문 연결
    expect((await api(victim.key, "link", { orderId: victim.id, card: victim.card })).status).toBe(200);

    // 다른 참가자는 목록에서 못 보고, 송장으로 못 찾고, 자기 카드로 바꿔치기도 못 합니다.
    const list = (await (await api(attacker.key, "list")).json()) as { orders: { id: string }[] };
    expect(list.orders.map((o) => o.id)).toEqual([attacker.id]);
    expect((await api(attacker.key, "lookup", { tracking: victim.tracking })).status).toBe(404);
    expect((await api(attacker.key, "link", { orderId: victim.id, card: attacker.card, replace: true })).status).toBe(409);
    const still = await env.DB.prepare(`SELECT c.qr_token FROM cards c WHERE c.order_id = ? AND c.status = 'linked'`).bind(victim.id).first<{ qr_token: string }>();
    expect(victim.card.endsWith(still!.qr_token)).toBe(true);

    // 실제 주문·카드도 못 다룹니다.
    expect((await api(attacker.key, "lookup", { tracking: "95300001111" })).status).toBe(404);
    expect((await api(attacker.key, "link", { orderId: real.orderId, card: realCard })).status).toBe(409);
    expect((await api(attacker.key, "link", { orderId: attacker.id, card: realCard })).status).toBe(409);
    expect((await env.DB.prepare(`SELECT status FROM cards WHERE qr_token = ?`).bind(realCard).first<{ status: string }>())!.status).toBe("unused");

    // 키 형식이 틀리면 없는 주소, 다른 사이트 쓰기 차단, 꺼져 있으면 404
    expect((await req("/api/demo/pack/short/list")).status).toBe(404);
    expect((await req("/demo/pack/short")).status).toBe(404);
    const cross = await req(`/api/demo/pack/${attacker.key}/lookup`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: "{}" });
    expect(cross.status).toBe(403);
    expect((await req(`/api/demo/pack/${attacker.key}/list`, undefined, env as Env)).status).toBe(404);
    expect((await req(`/demo/pack/${attacker.key}`, undefined, env as Env)).status).toBe(404);
  });

  it("카페24 주문번호로 만든 시범 주문은 한 포장 화면(/demo/pack/cafe24)에서 처음 보는 송장에 받는 분을 골라 붙입니다", async () => {
    const make = async (orderNo: string, name: string, addr: string) => {
      const html = await (await post({ orderNo, phone: "010-2222-3333", recipient: name, rphone: "010-7280-1234", raddr: addr })).text();
      expect(html).toContain("/demo/pack/cafe24");
      const card = html.match(/id="qrLink" href="([^"]+)"/)![1]!;
      const id = (await env.DB.prepare(`SELECT id FROM orders WHERE order_no = ?`).bind(orderNo).first<{ id: string }>())!.id;
      return { id, card };
    };
    const a = await make("20261215-0000001", "김철수", "경기 용인시 수지구 죽전동 1 206동 608호");
    const b = await make("20261215-0000002", "이영희", "서울 강남구 역삼동 10");
    const test = await post({ phone: "010-1234-5678" }); // TEST- 시범 주문은 이 화면에 안 나옵니다.
    expect(test.status).toBe(200);
    expect((await req("/demo/pack/cafe24")).status).toBe(200);

    const json = { "Content-Type": "application/json", Origin: BASE };
    const api = (path: string, body: unknown) => req(`/api/demo/pack/cafe24/${path}`, { method: "POST", headers: json, body: JSON.stringify(body) });
    const look = (await (await api("lookup", { tracking: "45800146512" })).json()) as { code: string; candidates: { id: string; recipientName: string; hint: string }[] };
    expect(look.code).toBe("unknown_tracking");
    const ids = look.candidates.map((x) => x.id);
    expect(ids).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(look.candidates.every((x) => !x.recipientName.includes("시험"))).toBe(true);
    expect(look.candidates.find((x) => x.id === b.id)).toMatchObject({ recipientName: "이*희", hint: "010-7280 · 강남구 역삼동" });

    expect((await api("attach", { orderId: b.id, tracking: "45800146512" })).status).toBe(200);
    expect((await api("link", { orderId: b.id, card: b.card })).status).toBe(200);
    // 카드는 그 주문의 시범 화면 카드가 아니어도 시범 카드면 붙습니다(미리 뽑아 둔 스티커 시험).
    expect((await api("attach", { orderId: a.id, tracking: "45800146513" })).status).toBe(200);
    expect((await api("link", { orderId: a.id, card: b.card })).status).toBe(409); // 이미 쓴 카드
  });

  it("실제 송장번호를 넣으면 그 번호로 만들고, 바코드 값(Codabar 앞뒤 문자 포함)으로 찾을 수 있습니다", async () => {
    const res = await post({ phone: "010-1234-5678", tracking: "953-0295-3793" });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("송장번호 953-0295-3793");
    expect(html).not.toContain('id="trackingQr"');
    const key = html.match(/\/demo\/pack\/([A-Za-z0-9_-]{22})"/)![1]!;
    const look = await req(`/api/demo/pack/${key}/lookup`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ tracking: "A95302953793A" }) });
    expect(look.status).toBe(200);

    // 같은 송장번호로 또 만들면 알기 쉽게 알려 줍니다.
    const again = await post({ phone: "010-1234-5678", tracking: "95302953793" });
    expect(again.status).toBe(400);
    expect(await again.text()).toContain("이미 다른 시범 주문에 썼어요");
    // 형식이 틀린 번호
    expect((await post({ phone: "010-1234-5678", tracking: "12-3" })).status).toBe(400);
  });

  it("카페24 주문번호를 넣으면 그 번호로 만들고, /start에서 그 주문번호·휴대폰으로 올리기 화면이 열립니다", async () => {
    const res = await post({ orderNo: "20261214-0000012", phone: "010-2222-3333" });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("20261214-0000012");
    expect(html).toContain("/start?order=20261214-0000012");

    const start = await req("/start", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: BASE },
      body: new URLSearchParams({ orderNo: "20261214-0000012", phone: "01022223333" }).toString(),
      redirect: "manual",
    });
    expect(start.status).toBe(303);
    expect(start.headers.get("Location")).toMatch(/\/u\//);

    // 카페24 주문완료 화면 버튼(/demo?order=)은 번호를 미리 채워 둡니다.
    const pre = await req("/demo?order=20261214-0000099");
    expect(await pre.text()).toContain('value="20261214-0000099"');

    // 카페24 주문완료 화면은 수령인 정보를 POST로 보냅니다(다른 사이트에서 와도 받고, 저장하지 않고 채우기만).
    const pf = await req("/demo/prefill", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://pocketflower.kr" },
      body: new URLSearchParams({ orderNo: "20261214-0000098", rname: "김철수", rphone: "010-7280-1234", raddr: "경기 용인시 수지구 죽전동 1 206동 608호" }).toString(),
    });
    expect(pf.status).toBe(200);
    const pfHtml = await pf.text();
    expect(pfHtml).toContain('value="20261214-0000098"');
    expect(pfHtml).toContain('value="김철수"');
    expect(pfHtml).toContain('value="010-7280-1234"');
    // 다른 사이트에서 시범 주문 만들기(POST /demo)는 여전히 막힙니다.
    expect((await postRaw({ orderNo: "20261214-0000098", phone: "01022223333" }, "https://pocketflower.kr")).status).toBe(403);

    // 같은 주문번호를 또 넣으면 알기 쉽게 알려 줍니다.
    const again = await post({ orderNo: "20261214-0000012", phone: "010-2222-3333" });
    expect(again.status).toBe(400);
    expect(await again.text()).toContain("이 주문번호는 이미 넣었어요");
  });

  it("결과 화면은 새로고침해도 주문이 또 생기지 않고, 진행 상황이 바뀝니다", async () => {
    const raw = await postRaw({ phone: "010-1234-5678" });
    expect(raw.status).toBe(303);
    const loc = raw.headers.get("Location")!;
    const count = async () => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders`).first<{ n: number }>())!.n;
    const before = await count();
    const a = await (await req(loc)).text();
    const b = await (await req(loc)).text();
    expect(await count()).toBe(before);
    expect(a).toContain("1 영상 올리기: <b>아직</b>");
    expect(a.match(/id="orderNo">([^<]+)</)![1]).toBe(b.match(/id="orderNo">([^<]+)</)![1]);
    // 포장 연결 뒤에는 2단계가 완료로 보입니다.
    const key = loc.split("/").pop()!;
    const id = (await env.DB.prepare(`SELECT id FROM orders WHERE created_by = ?`).bind(await demoActor(key)).first<{ id: string }>())!.id;
    const card = a.match(/id="qrLink" href="([^"]+)"/)![1]!;
    const link = await req(`/api/demo/pack/${key}/link`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ orderId: id, card }) });
    expect(link.status).toBe(200);
    const linkedPage = await (await req(loc)).text();
    expect(linkedPage).toContain("2 포장 연결: <b>✓ 완료</b>");
    // 단계별 탭: 처음엔 영상 올리기 탭, 각 화면은 새 탭으로 열립니다.
    expect(a).toContain('data-initial="upload"');
    for (const t of ["upload", "pack", "view"]) expect(a).toContain(`data-tab="${t}"`);
    expect(a).toMatch(/id="packLink" href="[^"]+" target="_blank"/);
    expect(linkedPage).toContain('data-initial="upload"'); // 영상은 아직이므로 여전히 1단계
    // 잘못된 키
    expect((await req("/demo/r/short")).status).toBe(404);
    expect((await req("/demo/r/AAAAAAAAAAAAAAAAAAAAAA")).status).toBe(404);
  });

  it("결과 화면에서 시범 카드 스티커를 라벨 크기로 시험 인쇄할 수 있습니다", async () => {
    const raw = await postRaw({ phone: "010-1234-5678" });
    const loc = raw.headers.get("Location")!;
    const page = await (await req(loc)).text();
    expect(page).toContain(`href="${loc}/label"`);
    const code = page.match(/id="cardCode">([^<]+)</)![1]!;
    const label = await req(`${loc}/label`);
    expect(label.status).toBe(200);
    const html = await label.text();
    expect(html).toContain("@page{size:40mm 30mm");
    expect(html).toContain(code.replace("-", "<br/>"));
    expect(await (await req(`${loc}/label?w=50&h=30`)).text()).toContain("@page{size:50mm 30mm");
    expect((await req("/demo/r/AAAAAAAAAAAAAAAAAAAAAA/label")).status).toBe(404);
    expect((await req(`${loc}/label`, undefined, { ...onEnv, DEMO_ORDERS: undefined } as Env)).status).toBe(404);
  });

  it("휴대폰 번호가 틀리면 만들지 않고 알려 줍니다", async () => {
    const res = await post({ phone: "12345" });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("휴대폰 번호가 올바르지 않습니다");
  });

  it("번호가 틀려 못 만든 요청은 한도에서 빠집니다", async () => {
    for (let i = 0; i < DEMO_DAILY_LIMIT + 2; i++) expect((await post({ phone: "12345" })).status).toBe(400);
    expect((await post({ phone: "010-1234-5678" })).status).toBe(200);
  });

  it("하루 한도는 동시에 요청해도 넘지 않습니다", async () => {
    const before = await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders WHERE created_by LIKE ? || '%'`).bind(DEMO_ACTOR_PREFIX).first<{ n: number }>();
    const attempts = DEMO_DAILY_LIMIT - before!.n + 10;
    const results = await Promise.all(Array.from({ length: attempts }, () => post({ phone: "010-1234-5678" })));
    const ok = results.filter((r) => r.status === 200).length;
    expect(ok).toBe(DEMO_DAILY_LIMIT - before!.n);
    expect(results.filter((r) => r.status === 429).length).toBe(10);
    const after = await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders WHERE created_by LIKE ? || '%'`).bind(DEMO_ACTOR_PREFIX).first<{ n: number }>();
    expect(after!.n).toBe(DEMO_DAILY_LIMIT);
    // 정리 작업이 돌아도 그날 한도 기록은 남습니다.
    // (한국 시각 23시 이후에 돌리면 61분 뒤가 다음 날이 되어 그날 기록이 정상적으로 지워지므로, 같은 날 안에서 확인합니다.)
    await pruneVerifyAttempts(env.DB, Math.min(Date.now() + 61 * 60_000, kstDayStart(Date.now()) + 86_400_000 - 1));
    expect((await post({ phone: "010-1234-5678" })).status).toBe(429);
  });

  it("하루에 정해진 건수까지만 만듭니다", async () => {
    const before = await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders WHERE created_by LIKE ? || '%'`).bind(DEMO_ACTOR_PREFIX).first<{ n: number }>();
    for (let i = before!.n; i < DEMO_DAILY_LIMIT; i++) expect((await post({ phone: "010-1234-5678" })).status).toBe(200);
    const res = await post({ phone: "010-1234-5678" });
    expect(res.status).toBe(429);
  });
});

describe("QR 스티커 여러 장 출력 시험 /demo/batch", () => {
  // 앞 시험이 하루 한도를 채워 두므로 비웁니다.
  beforeEach(async () => {
    await env.DB.prepare(`DELETE FROM verify_attempts WHERE key LIKE 'demo|%'`).run();
  });
  const postBatch = (body: Record<string, string>) =>
    req("/demo/batch", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: BASE }, body: new URLSearchParams(body).toString(), redirect: "manual" });

  it("미리 뽑기: 주문 10건과 서로 다른 스티커 10장, 송장 → 스티커 연결이 표에 보입니다", async () => {
    const res = await postBatch({ phone: "010-1234-5678", count: "10", mode: "premap" });
    expect(res.status).toBe(303);
    const loc = res.headers.get("Location")!;
    expect(loc).toMatch(/^\/demo\/b\/[A-Za-z0-9_-]{22}$/);
    const key = loc.split("/").pop()!;
    const page = await (await req(loc)).text();
    expect(page).toContain("주문과 스티커 연결 0/10");
    expect(page).toContain('data-initial="print"');
    expect(page).toContain("스티커 연결 0/10 · 영상 0/10");

    const stickers = await (await req(`${loc}/stickers`)).text();
    const codes = [...stickers.matchAll(/<div class="code">([A-Z0-9]{4})<br\/>([A-Z0-9]{4})<\/div>/g)].map((m) => `${m[1]}-${m[2]}`);
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(stickers).toContain("@page{size:40mm 30mm");

    const invoices = await (await req(`${loc}/invoices`)).text();
    expect(invoices).toContain("시험 송장 인쇄 (10장)");
    expect(invoices).toContain("10번");

    // 포장 화면 API로 3번째 주문에 스티커 하나 연결
    const actor = await demoActor(key);
    const orders = (await env.DB.prepare(`SELECT id FROM orders WHERE created_by = ? ORDER BY created_at, rowid`).bind(actor).all<{ id: string }>()).results;
    expect(orders).toHaveLength(10);
    const link = await req(`/api/demo/pack/${key}/link`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ orderId: orders[2]!.id, card: codes[5] }) });
    expect(link.status).toBe(200);
    const after = await (await req(loc)).text();
    expect(after).toContain("주문과 스티커 연결 1/10");
    expect(after).toContain(codes[5]!);
    expect(after).toContain('data-initial="pack"');
  });

  it("주문마다 바로 출력: 만들 때 n번 주문에 스티커가 연결되고, 라벨에 번호가 찍힙니다", async () => {
    const res = await postBatch({ phone: "010-1234-5678", count: "3", mode: "perorder" });
    expect(res.status).toBe(303);
    const loc = res.headers.get("Location")!;
    const page = await (await req(loc)).text();
    expect(page).toContain("주문과 스티커 연결 3/3");
    expect(page).not.toContain("invoicesLink");
    const stickers = await (await req(`${loc}/stickers`)).text();
    expect(stickers).toContain("주문별 QR 스티커 인쇄 (3장)");
    for (const n of ["1번", "2번", "3번"]) expect(stickers).toContain(n);
    // 연결된 카드라 받는 분 주소가 그 주문으로 열립니다(아직 영상 전이라 준비 중).
    const card = page.match(/<a class="view" href="(HTTPS:\/\/MSG\.TEST\/[^"]+)"/)![1]!;
    expect((await req(card.replace(BASE.toUpperCase(), ""))).status).toBe(200);
  });

  it("장수가 범위를 벗어나거나 꺼져 있으면 만들지 않습니다", async () => {
    expect((await postBatch({ phone: "010-1234-5678", count: "11" })).status).toBe(400);
    expect((await postBatch({ phone: "010-1234-5678", count: "0" })).status).toBe(400);
    expect((await postBatch({ phone: "12345", count: "2" })).status).toBe(400);
    expect((await req("/demo/b/AAAAAAAAAAAAAAAAAAAAAA")).status).toBe(404);
    const off = await req("/demo/batch", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: BASE }, body: "phone=01012345678&count=2" }, { ...onEnv, DEMO_ORDERS: undefined } as Env);
    expect(off.status).toBe(404);
  });
});

describe("회사폰 포장 앱 (홈 화면에 추가)", () => {
  it("/pack은 시험 사이트에선 카페24 포장 화면, 실제 서비스에선 관리 포장 화면으로 갑니다", async () => {
    const on = await req("/pack");
    expect(on.status).toBe(302);
    expect(on.headers.get("Location")).toBe("/demo/pack/cafe24");
    const off = await req("/pack", undefined, { ...env, DEMO_ORDERS: "" } as Env);
    expect(off.headers.get("Location")).toBe("/admin/pack");
  });

  it("포장 화면은 자기 주소로 열리는 앱 설명 파일을 씁니다", async () => {
    const page = await (await req("/demo/pack/cafe24")).text();
    expect(page).toContain('href="/demo/pack/cafe24/app.webmanifest"');
    expect(page).toContain("apple-touch-icon");
    const res = await req("/demo/pack/cafe24/app.webmanifest");
    expect(res.status).toBe(200);
    const m = (await res.json()) as { start_url: string; display: string; icons: unknown[] };
    expect(m.start_url).toBe("/demo/pack/cafe24");
    expect(m.display).toBe("standalone");
    expect(m.icons.length).toBe(2);
    expect((await req("/demo/pack/nope!/app.webmanifest")).status).toBe(404);
    expect((await req("/demo/pack/cafe24/app.webmanifest", undefined, { ...env, DEMO_ORDERS: "" } as Env)).status).toBe(404);
  });
});
