import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        main: "./src/index.ts",
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            ENVIRONMENT: "test",
            // 테스트 전용 키(32바이트 0). 운영 키와 무관합니다.
            DATA_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            // 테스트용 가짜 값. Stream 호출은 테스트에서 fetch를 가로채 흉내 냅니다.
            CF_ACCOUNT_ID: "acc123",
            STREAM_CUSTOMER_CODE: "testcode",
            STREAM_API_TOKEN: "test-stream-token",
            STREAM_WEBHOOK_SECRET: "test-webhook-secret",
            MEDIA_URL_SECRET: "test-media-url-secret",
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/setup.ts"] },
  };
});
