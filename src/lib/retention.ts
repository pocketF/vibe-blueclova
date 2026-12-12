import type { ServiceConfig } from "../config";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RetentionInput {
  /** 카드 연결(포장·출고) 시각. 아직 출고 전이면 null */
  shippedAt: number | null;
  /** 받는 분이 처음 재생한 시각 */
  firstViewedAt: number | null;
}

/**
 * 삭제 예정 시각.
 * - 받는 분이 처음 재생했으면: 첫 재생 + 30일
 * - 한 번도 재생 안 됐으면: 출고 + 90일
 * - 출고 전이면: 아직 정하지 않음(null)
 * 첫 재생이 늦어져 출고+90일보다 뒤에 끝나더라도, 재생 뒤 30일은 보장합니다.
 */
export function computeDeleteAt(input: RetentionInput, cfg: ServiceConfig): number | null {
  if (input.firstViewedAt !== null) {
    return input.firstViewedAt + cfg.retentionAfterFirstViewDays * DAY_MS;
  }
  if (input.shippedAt !== null) {
    return input.shippedAt + cfg.retentionUnviewedDays * DAY_MS;
  }
  return null;
}

/** 보낸 분께 "곧 삭제돼요, 다운로드하세요" 안내를 보낼 시각 */
export function computeNoticeAt(deleteAt: number, cfg: ServiceConfig): number {
  return deleteAt - cfg.deletionNoticeDays * DAY_MS;
}
