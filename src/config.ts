import type { Env } from "./env";

export type NoUploadPolicy = "refund" | "credit" | "none" | "undecided";

export interface ServiceConfig {
  videoRecommendedSeconds: number;
  videoMaxSeconds: number;
  retentionAfterFirstViewDays: number;
  retentionUnviewedDays: number;
  deletionNoticeDays: number;
  /** 미정이면 null */
  optionPriceKrw: number | null;
  noUploadPolicy: NoUploadPolicy;
  videoProductKeyword: string;
  /** 문자·안내 머리말에 쓰는 매장 이름(비어 있으면 생략) */
  brandName: string;
}

/** Cloudflare Stream 직접 업로드의 길이 상한 안전장치 */
const HARD_MAX_VIDEO_SECONDS = 600;

function int(name: string, raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`설정 값 ${name}=${raw} 이(가) 올바르지 않습니다 (${min}~${max} 정수).`);
  }
  return n;
}

export function loadConfig(env: Partial<Env>): ServiceConfig {
  const videoMaxSeconds = int("VIDEO_MAX_SECONDS", env.VIDEO_MAX_SECONDS, 300, 10, HARD_MAX_VIDEO_SECONDS);
  const videoRecommendedSeconds = int(
    "VIDEO_RECOMMENDED_SECONDS",
    env.VIDEO_RECOMMENDED_SECONDS,
    180,
    10,
    videoMaxSeconds,
  );
  const policy = (env.NO_UPLOAD_POLICY ?? "undecided").trim() || "undecided";
  if (!["refund", "credit", "none", "undecided"].includes(policy)) {
    throw new Error(`설정 값 NO_UPLOAD_POLICY=${policy} 이(가) 올바르지 않습니다.`);
  }
  const price = env.OPTION_PRICE_KRW?.trim();
  return {
    videoRecommendedSeconds,
    videoMaxSeconds,
    retentionAfterFirstViewDays: int("RETENTION_AFTER_FIRST_VIEW_DAYS", env.RETENTION_AFTER_FIRST_VIEW_DAYS, 30, 1, 3650),
    retentionUnviewedDays: int("RETENTION_UNVIEWED_DAYS", env.RETENTION_UNVIEWED_DAYS, 90, 1, 3650),
    deletionNoticeDays: int("DELETION_NOTICE_DAYS", env.DELETION_NOTICE_DAYS, 3, 0, 30),
    optionPriceKrw: price ? int("OPTION_PRICE_KRW", price, 0, 0, 1_000_000) : null,
    noUploadPolicy: policy as NoUploadPolicy,
    videoProductKeyword: env.VIDEO_PRODUCT_KEYWORD?.trim() || "영상카드",
    brandName: env.BRAND_NAME?.trim().slice(0, 20) ?? "",
  };
}
