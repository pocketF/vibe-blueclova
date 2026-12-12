import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { requireStaff } from "./auth/access";
import { loadConfig } from "./config";
import type { AppBindings } from "./env";
import { adminPages } from "./routes/admin";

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
admin.use("*", requireStaff);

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

app.notFound((c) => c.json({ error: "찾을 수 없습니다." }, 404));
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "일시적인 오류입니다. 잠시 후 다시 시도해 주세요." }, 500);
});

export default app;
