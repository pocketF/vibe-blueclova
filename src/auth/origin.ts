import { createMiddleware } from "hono/factory";
import type { AppBindings } from "../env";

/**
 * 관리자·시범 화면의 쓰기 요청은 같은 사이트에서 온 것만 받습니다(CSRF 방지).
 * Access 로그인 쿠키가 다른 사이트의 폼 전송에도 실려 갈 수 있기 때문입니다.
 *
 * 모든 화면이 Referrer-Policy: no-referrer라서, 브라우저는 같은 사이트의 <form> 전송에도
 * Origin을 "null"로 보냅니다. 그래서 Origin이 맞거나, 브라우저가 붙이는 Sec-Fetch-Site가
 * same-origin이면 받습니다. 둘 다 아니면(다른 사이트·헤더 없음) 막습니다.
 */
export const sameOriginWrites = createMiddleware<AppBindings>(async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const origin = c.req.header("Origin");
    const expected = new URL(c.req.url).origin;
    const site = c.req.header("Sec-Fetch-Site");
    const sameOrigin = origin === expected || (site === "same-origin" && (!origin || origin === "null"));
    if (!sameOrigin) {
      return c.json({ error: "허용되지 않은 요청입니다." }, 403);
    }
  }
  await next();
});
