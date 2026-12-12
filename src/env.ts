/** Worker 바인딩과 설정 값. 문자열 설정은 src/config.ts에서 해석합니다. */
export interface Env {
  DB: D1Database;

  ENVIRONMENT: "production" | "development" | "test";
  PUBLIC_BASE_URL: string;

  /** Cloudflare Access 팀 도메인, 예: https://blueclova.cloudflareaccess.com */
  ACCESS_TEAM_DOMAIN: string;
  /** Access 애플리케이션 AUD 태그 */
  ACCESS_AUD: string;
  /** 로컬 개발 전용: ENVIRONMENT=development일 때만 이 이메일로 로그인한 것으로 봅니다. */
  DEV_STAFF_EMAIL?: string;

  /** 비밀: 개인정보(휴대폰 번호) 암호화 키, base64 32바이트 */
  DATA_KEY: string;

  VIDEO_RECOMMENDED_SECONDS: string;
  VIDEO_MAX_SECONDS: string;
  RETENTION_AFTER_FIRST_VIEW_DAYS: string;
  RETENTION_UNVIEWED_DAYS: string;
  DELETION_NOTICE_DAYS: string;
  VIDEO_PRODUCT_KEYWORD: string;
  OPTION_PRICE_KRW: string;
  NO_UPLOAD_POLICY: string;
}

export interface Staff {
  email: string;
}

export type AppBindings = { Bindings: Env; Variables: { staff: Staff } };
