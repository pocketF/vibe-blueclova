/** 관리자: 카페24 앱 연결(OAuth)과 발신번호 확인. requireStaff + sameOriginWrites 아래에 붙습니다. */
import { Hono, type Context } from "hono";
import { Cafe24AuthError, Cafe24ConfigError, cafe24Fetch, cafe24Status, finishAuthorize, redirectUri, startAuthorize } from "../cafe24/auth";
import type { AppBindings } from "../env";
import { Cafe24Page, type SenderInfo } from "../pages/cafe24";

export const cafe24Pages = new Hono<AppBindings>();

async function loadSenders(c: Context<AppBindings>): Promise<{ senders?: SenderInfo[]; sendersError?: string }> {
  try {
    const res = await cafe24Fetch(c.env, "/sms/senders?shop_no=1");
    if (!res.ok) return { sendersError: `발신번호 목록을 불러오지 못했습니다 (${res.status}).` };
    const json = (await res.json()) as { senders?: Record<string, unknown>[] };
    return {
      senders: (json.senders ?? []).map((x) => ({
        senderNo: Number(x.sender_no),
        number: String(x.sender ?? x.sender_number ?? ""),
        status: String(x.auth_status ?? x.status ?? ""),
      })),
    };
  } catch (e) {
    console.error(e);
    return { sendersError: "발신번호 목록을 불러오지 못했습니다." };
  }
}

async function render(c: Context<AppBindings>, message?: { kind: "ok" | "err"; text: string }, status: 200 | 400 = 200) {
  const st = await cafe24Status(c.env);
  const extra = st.connected ? await loadSenders(c) : {};
  c.header("Cache-Control", "no-store");
  return c.html(
    <Cafe24Page
      staff={c.get("staff").email}
      status={st}
      smsProvider={(c.env.SMS_PROVIDER ?? "none").trim() || "none"}
      senderNo={c.env.CAFE24_SMS_SENDER_NO?.trim() ?? ""}
      redirectUri={redirectUri(c.env)}
      message={message}
      {...extra}
    />,
    status,
  );
}

cafe24Pages.get("/", (c) => render(c, c.req.query("connected") ? { kind: "ok", text: "카페24와 연결했습니다." } : undefined));

cafe24Pages.post("/connect", async (c) => {
  try {
    return c.redirect(await startAuthorize(c.env, c.get("staff").email), 303);
  } catch (e) {
    if (e instanceof Cafe24ConfigError) return render(c, { kind: "err", text: e.message }, 400);
    throw e;
  }
});

cafe24Pages.get("/callback", async (c) => {
  const error = c.req.query("error");
  if (error) return render(c, { kind: "err", text: "카페24에서 연결을 승인하지 않았습니다." }, 400);
  try {
    await finishAuthorize(c.env, { code: c.req.query("code") ?? "", state: c.req.query("state") ?? "", staff: c.get("staff").email });
  } catch (e) {
    if (e instanceof Cafe24AuthError || e instanceof Cafe24ConfigError) return render(c, { kind: "err", text: e.message }, 400);
    throw e;
  }
  return c.redirect("/admin/cafe24?connected=1", 303);
});
