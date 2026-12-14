import { runRetention } from "./jobs/retention";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { requireStaff } from "./auth/access";
import { sameOriginWrites } from "./auth/origin";
import { packApi } from "./routes/pack";
import { loadConfig } from "./config";
import { StreamConfigError } from "./stream/client";
import type { AppBindings, Env } from "./env";
import { adminPages } from "./routes/admin";
import { mediaFiles, senderApi, senderPages } from "./routes/sender";
import { webhooks } from "./routes/webhooks";
import { recipientApi, recipientPage, recipientPages } from "./routes/recipient";
import { startPages } from "./routes/start";
import { demoPackApi, demoPages } from "./routes/demo";
import { deviceAdminPages, deviceApi, devicePages } from "./routes/device";

const app = new Hono<AppBindings>();

app.use(
  "*",
  secureHeaders({
    referrerPolicy: "no-referrer",
    xFrameOptions: "DENY",
  }),
);

// 메시지 링크·QR 주소는 검색에 노출되면 안 됩니다.
app.use("*", async (c, next) => {
  await next();
  c.header("X-Robots-Tag", "noindex, nofollow");
});

app.get("/api/health", (c) => c.json({ ok: true }));

// 회사폰에서 여는 포장 화면 주소(/pack)와 회사폰 등록(/pack/join/…), 등록된 폰의 포장 API(/api/pack).
app.route("/pack", devicePages);
app.route("/api/pack", deviceApi);
app.route("/admin/devices", deviceAdminPages);

const admin = new Hono<AppBindings>();
admin.use("*", requireStaff, sameOriginWrites);
admin.route("/pack", packApi);

admin.get("/me", (c) => {
  const cfg = loadConfig(c.env);
  return c.json({
    staff: c.get("staff"),
    settings: {
      videoRecommendedSeconds: cfg.videoRecommendedSeconds,
      videoMaxSeconds: cfg.videoMaxSeconds,
      optionPriceKrw: cfg.optionPriceKrw,
      noUploadPolicy: cfg.noUploadPolicy,
    },
  });
});

app.route("/api/admin", admin);
app.route("/admin", adminPages);
app.route("/start", startPages);
// 시험 사이트 전용(DEMO_ORDERS=on일 때만 열림)
app.route("/demo", demoPages);
app.route("/api/demo/pack", demoPackApi);
app.route("/u", senderPages);
app.route("/api/u", senderApi);
app.route("/media", mediaFiles);
app.route("/api/webhooks", webhooks);
app.route("/c", recipientPages);
app.route("/api/c", recipientApi);
// 새 카드 QR의 짧은 주소: HTTPS://도메인/<12자 대문자 토큰> (QR을 단순하게 만들려고 /c/ 없이)
app.get("/:qr{[0-9A-Z]{12}}", recipientPage);

app.notFound((c) => c.json({ error: "찾을 수 없습니다." }, 404));
app.onError((err, c) => {
  console.error(err);
  if (err instanceof StreamConfigError) return c.json({ error: "아직 준비 중인 기능입니다. 잠시 후 다시 시도해 주세요." }, 503);
  return c.json({ error: "일시적인 오류입니다. 잠시 후 다시 시도해 주세요." }, 500);
});

/** 매시 보관기간 정리 (wrangler.jsonc triggers.crons) */
async function scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
  ctx.waitUntil(
    runRetention(env).then(
      (r) => console.log("retention", JSON.stringify(r)),
      (e) => console.error("retention failed", e),
    ),
  );
}

// Hono 앱(fetch)에 예약 작업(scheduled)을 붙여 내보냅니다. 테스트는 app.request를 그대로 씁니다.
export default Object.assign(app, { scheduled });
