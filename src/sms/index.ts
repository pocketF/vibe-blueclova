/**
 * 문자 발송 창구. 실제 업체(문자·알림톡)는 대표님이 정한 뒤 여기에 하나 추가합니다.
 * 지금은 "none"만 있어 아무것도 보내지 않습니다. 발송 단계는 통째로 건너뛰고, 업체를 켜면 그때 대상에게 보냅니다.
 */
import type { Env } from "../env";

export interface SmsMessage {
  /** 숫자만 있는 휴대폰 번호 */
  to: string;
  text: string;
  /** 기록용 종류: deletion_notice 등 */
  kind: string;
}

export type SmsResult = { ok: true; providerId?: string } | { ok: false; error: string };

export interface SmsSender {
  readonly name: string;
  /** false면 발송 기능이 꺼져 있어, 호출하는 쪽이 발송 단계를 통째로 건너뜁니다. */
  readonly enabled: boolean;
  send(msg: SmsMessage): Promise<SmsResult>;
}

const none: SmsSender = {
  name: "none",
  enabled: false,
  async send() {
    return { ok: false, error: "sms_disabled" };
  },
};

export class SmsConfigError extends Error {}

export function smsSender(env: Partial<Env>): SmsSender {
  const provider = (env.SMS_PROVIDER ?? "none").trim() || "none";
  if (provider === "none") return none;
  throw new SmsConfigError(`설정 값 SMS_PROVIDER=${provider} 은(는) 아직 지원하지 않습니다.`);
}
