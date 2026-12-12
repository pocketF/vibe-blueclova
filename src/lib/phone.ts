/** 한국 휴대폰 번호를 숫자만 남겨 정규화합니다. 형식이 틀리면 null. */
export function normalizeMobile(input: string): string | null {
  let digits = input.replace(/\D/g, "");
  if (digits.startsWith("82")) digits = `0${digits.slice(2)}`;
  return /^01[016789]\d{7,8}$/.test(digits) ? digits : null;
}

/** 화면 표시용: 010-****-5678 */
export function maskMobile(digits: string): string {
  return `${digits.slice(0, 3)}-****-${digits.slice(-4)}`;
}
