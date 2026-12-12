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

  /** 음성 파일 저장소(R2) */
  AUDIO: R2Bucket;
  /** 정적 파일(업로드 화면 스크립트 등) */
  ASSETS: Fetcher;

  /** Cloudflare 계정 ID와 Stream 고객 코드(customer-XXXX.cloudflarestream.com의 XXXX) */
  CF_ACCOUNT_ID: string;
  STREAM_CUSTOMER_CODE: string;
  /** 비밀: Stream 전용 API 토큰(Stream:Edit 권한만) */
  STREAM_API_TOKEN?: string;
  /** 비밀: Stream 서명 키 ID와 JWK(base64, 키 생성 응답 그대로) */
  STREAM_SIGNING_KEY_ID?: string;
  STREAM_SIGNING_JWK?: string;
  /** 비밀: Stream 웹훅 서명 비밀 */
  STREAM_WEBHOOK_SECRET?: string;
  /** 비밀: 음성 파일 임시 주소 서명용 HMAC 키(임의 32바이트 이상) */
  MEDIA_URL_SECRET?: string;

  VIDEO_RECOMMENDED_SECONDS: string;
  VIDEO_MAX_SECONDS: string;
  RETENTION_AFTER_FIRST_VIEW_DAYS: string;
  RETENTION_UNVIEWED_DAYS: string;
  DELETION_NOTICE_DAYS: string;
  VIDEO_PRODUCT_KEYWORD: string;
  OPTION_PRICE_KRW: string;
  NO_UPLOAD_POLICY: string;
  /** 문자·안내에 쓰는 매장 이름 */
  BRAND_NAME?: string;
  /** 시험 사이트 전용 "시범 주문 만들기"(/demo). "on"일 때만 열립니다. 실제 서비스에서는 켜지 않습니다. */
  DEMO_ORDERS?: string;
  /** 문자 발송 업체: none(보내지 않음) | cafe24 */
  SMS_PROVIDER?: string;

  /** 카페24 쇼핑몰 ID(xxx.cafe24.com의 xxx), 앱 Client ID */
  CAFE24_MALL_ID?: string;
  CAFE24_CLIENT_ID?: string;
  /** 비밀: 카페24 앱 Client Secret */
  CAFE24_CLIENT_SECRET?: string;
  /** 카페24에 등록된 발신번호의 번호(sender_no). 관리자 화면 "카페24 연결"에서 확인 */
  CAFE24_SMS_SENDER_NO?: string;
}

export interface Staff {
  email: string;
}

/** packScope: 시범 포장 API가 정하는 범위(이 생성자의 주문·카드만). 관리 화면은 비워 둡니다. */
export type AppBindings = { Bindings: Env; Variables: { staff: Staff; packScope?: string } };
