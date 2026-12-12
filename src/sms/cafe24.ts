/**
 * 카페24 Admin API 문자 발송(POST /api/v2/admin/sms, 권한 mall.write_notification).
 * - 1초에 1건, 한 번에 받는 사람 1명. 발송 비용은 카페24 문자 충전금에서 나갑니다.
 * - 보내는 번호는 카페24에 등록된 발신번호의 번호(sender_no, CAFE24_SMS_SENDER_NO)로 지정합니다.
 */
import { cafe24Fetch, cafe24Status } from "../cafe24/auth";
import type { Env } from "../env";
import type { SmsMessage, SmsResult, SmsSender } from "./index";

const MIN_GAP_MS = 1100;
let lastSentAt = 0;

/** 문자 길이(바이트): 한글 등은 2바이트, 영문·숫자는 1바이트로 셉니다(EUC-KR 기준). */
export function smsBytes(text: string): number {
  let n = 0;
  for (const ch of text) n += ch.charCodeAt(0) < 0x80 ? 1 : 2;
  return n;
}

export function cafe24Sms(env: Env, senderNo: number, title: string, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): SmsSender {
  return {
    name: "cafe24",
    enabled: true,
    async ready() {
      return (await cafe24Status(env)).connected;
    },
    async send(msg: SmsMessage): Promise<SmsResult> {
      const wait = lastSentAt + MIN_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastSentAt = Date.now();
      const long = smsBytes(msg.text) > 90;
      const res = await cafe24Fetch(env, "/sms", {
        method: "POST",
        body: JSON.stringify({
          shop_no: 1,
          request: {
            sender_no: senderNo,
            content: msg.text,
            recipients: [msg.to],
            exclude_unsubscriber: "F",
            type: long ? "LMS" : "SMS",
            ...(long ? { title } : {}),
          },
        }),
      });
      const json = (await res.json().catch(() => null)) as { sms?: { queue_code?: string }; error?: { code?: number | string; message?: string } } | null;
      if (!res.ok) return { ok: false, error: `cafe24_${res.status}${json?.error?.code ? `_${json.error.code}` : ""}` };
      return { ok: true, providerId: json?.sms?.queue_code };
    },
  };
}
