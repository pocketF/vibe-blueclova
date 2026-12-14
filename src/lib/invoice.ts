/**
 * 송장(택배 라벨)과 같은 모양으로 받는 분을 보여 주는 도구.
 * 송장에는 이름 가운데 글자와 전화 마지막 네 자리가 가려져 나오므로, 포장 화면도 같은 모양으로 맞춥니다.
 */
import { normalizeMobile } from "./phone";

/** 김철수 → 김*수, 김철 → 김*, 남궁민수 → 남**수 */
export function maskName(name: string): string {
  const chars = [...name.trim()];
  if (chars.length <= 1) return chars.join("");
  if (chars.length === 2) return `${chars[0]}*`;
  return `${chars[0]}${"*".repeat(chars.length - 2)}${chars[chars.length - 1]}`;
}

/** 주소에서 송장으로 맞추기 좋은 부분만: 구(군·시) + 동(읍·면·로·길) + 아파트 동 */
export function shortAddress(address: string): string {
  const tokens = address.replace(/[(),]/g, " ").split(/\s+/).filter(Boolean);
  let district = "";
  let districtAt = -1;
  tokens.forEach((t, i) => {
    if (/[가-힣](구|군)$/.test(t)) {
      district = t;
      districtAt = i;
    }
  });
  if (districtAt < 0) {
    tokens.forEach((t, i) => {
      if (/[가-힣]시$/.test(t)) {
        district = t;
        districtAt = i;
      }
    });
  }
  const rest = tokens.slice(districtAt + 1);
  const dong = rest.find((t) => /[가-힣](동|읍|면|가)$/.test(t) && !/^\d/.test(t)) ?? rest.find((t) => /[가-힣\d](로|길)$/.test(t)) ?? "";
  const apt = rest.find((t) => /^\d{1,4}동$/.test(t)) ?? "";
  return [district, dong, apt].filter(Boolean).join(" ");
}

/** 받는 분 단서: "010-7280 · 수지구 죽전동 206동". 전화 뒷자리·상세 주소는 버립니다. 아무것도 없으면 null. */
export function recipientHint(phone?: string | null, address?: string | null): string | null {
  const parts: string[] = [];
  const m = normalizeMobile(phone ?? "");
  if (m) parts.push(`${m.slice(0, 3)}-${m.slice(3, m.length - 4)}`);
  const a = address ? shortAddress(address) : "";
  if (a) parts.push(a);
  return parts.length ? parts.join(" · ").slice(0, 80) : null;
}
