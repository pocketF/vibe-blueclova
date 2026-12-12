import { createMiddleware } from "hono/factory";
import type { AppBindings } from "../env";

/**
 * 관리자 화면의 쓰기 요청은 같은 사이트에서 온 것만 받습니다(CSRF 방지).
 * Access 로그인 쿠키가 다른 사이트의 폼 전송에도 실려 갈 수 있기 때문입니다.
 */
export const sameOriginWrites = createMiddleware<AppBindings>(async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const origin = c.req.header("Origin");
    const expected = new URL(c.req.url).origin;
    if (!origin || origin !== expected) {
      return c.json({ error: "허용되지 않은 요청입니다." }, 403);
    }
  }
  await next();
});
