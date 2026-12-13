/**
 * 포장 스캔에서 찍힌 값이 우리 카드인지 송장인지 가립니다. 서버와 폰 화면이 같이 씁니다.
 * 송장에도 QR이 있을 수 있어서(예: 컬리 넥스트마일 송장 QR = "250-CA-0142603260002-0001"),
 * 로젠택배는 1차원 바코드(953-0295-3793 형식, 숫자 11자리)입니다.
 * 형식이 아니라 내용으로 구분합니다:
 * - 카드 QR: 우리 주소 HTTPS://도메인/<12자 대문자 토큰>, 또는 예전 …/c/<22자 토큰>
 * - 직접 입력한 스티커 코드: 8자리(가운데 - 선택), 영문자를 하나 이상 포함
 * 그 밖의 값은 모두 송장으로 봅니다.
 */
const CARD_URL = /\/c\/(?:[A-Za-z0-9_-]{22}|[0-9A-Z]{12})(?:[?#].*)?$/;
const CARD_URL_SHORT = /^https?:\/\/[^/\s]+\/[0-9A-Za-z]{12}(?:[?#].*)?$/i;
const SHORT_CODE = /^[2-9A-HJKMNP-Z]{4}-?[2-9A-HJKMNP-Z]{4}$/;

export function looksLikeCard(raw: string): boolean {
  const v = raw.trim();
  if (CARD_URL.test(v) || CARD_URL_SHORT.test(v)) return true;
  const up = v.toUpperCase();
  return SHORT_CODE.test(up) && /[A-Z]/.test(up);
}

/** 송장번호 비교용: 영문·숫자만 남기고 대문자로. */
export function normalizeTracking(input: string | null | undefined): string | null {
  let v = (input ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  // 로젠 등 Codabar 바코드는 앞뒤에 시작·끝 문자(A~D)가 붙어 읽힐 수 있습니다: A95302953793A → 95302953793
  const codabar = v.match(/^[A-D](\d{8,20})[A-D]$/);
  if (codabar) v = codabar[1]!;
  return v || null;
}

/**
 * 목록에 보일 송장 끝자리. 컬리 넥스트마일 송장(250-CA-0142603260002-0001)은 끝 4자리가
 * 박스 순번(0001)이라 모두 같으므로, 그 앞의 일련번호 끝 4자리를 보여 줍니다.
 */
export function trackingTail(normalized: string | null): string | null {
  if (!normalized) return null;
  const kurly = normalized.match(/^\d{3}[A-Z]{2}\d{9}(\d{4})\d{4}$/);
  return kurly ? kurly[1]! : normalized.slice(-4);
}
