import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { requireStaff } from "./auth/access";
import { sameOriginWrites } from "./auth/origin";
import { packApi } from "./routes/pack";
import { loadConfig } from "./config";
import { StreamConfigError } from "./stream/client";
import type { AppBindings } from "./env";
import { adminPages } from "./routes/admin";
import { mediaFiles, senderApi, senderPages } from "./routes/sender";
import { webhooks } from "./routes/webhooks";
import { recipientApi, recipientPages } from "./routes/recipient";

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
app.route("/u", senderPages);
app.route("/api/u", senderApi);
app.route("/media", mediaFiles);
app.route("/api/webhooks", webhooks);
app.route("/c", recipientPages);
app.route("/api/c", recipientApi);

app.notFound((c) => c.json({ error: "찾을 수 없습니다." }, 404));
app.onError((err, c) => {
  console.error(err);
  if (err instanceof StreamConfigError) return c.json({ error: "아직 준비 중인 기능입니다. 잠시 후 다시 시도해 주세요." }, 503);
  return c.json({ error: "일시적인 오류입니다. 잠시 후 다시 시도해 주세요." }, 500);
});

export default app;
