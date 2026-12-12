/**
 * 문자 발송 창구.
 * - none: 보내지 않음. 발송 단계를 통째로 건너뛰고, 켜면 그때 대상에게 보냅니다.
 * - cafe24: 카페24 Admin API 문자(관리자 화면 "카페24 연결"에서 연결한 뒤 동작)
 */
import { loadConfig } from "../config";
import type { Env } from "../env";
import { cafe24Config } from "../cafe24/auth";
import { cafe24Sms } from "./cafe24";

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
  /** 지금 보낼 수 있는지(예: 카페24 연결 여부). 없으면 enabled만 봅니다. */
  ready?(): Promise<boolean>;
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
  if (provider === "cafe24") {
    if (!cafe24Config(env)) throw new SmsConfigError("SMS_PROVIDER=cafe24에는 CAFE24_MALL_ID, CAFE24_CLIENT_ID, CAFE24_CLIENT_SECRET이 필요합니다.");
    const senderNo = Number(env.CAFE24_SMS_SENDER_NO ?? "");
    if (!Number.isInteger(senderNo) || senderNo < 1) throw new SmsConfigError("CAFE24_SMS_SENDER_NO(카페24 발신번호의 번호)가 올바르지 않습니다.");
    return cafe24Sms(env as Env, senderNo, loadConfig(env).brandName || "안내");
  }
  throw new SmsConfigError(`설정 값 SMS_PROVIDER=${provider} 은(는) 아직 지원하지 않습니다.`);
}
