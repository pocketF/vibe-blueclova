import type { Cafe24Status } from "../cafe24/auth";
import { kstDate } from "../lib/time";
import { Layout, Notice } from "./layout";

export interface SenderInfo {
  senderNo: number;
  number: string;
  status: string;
}

export function Cafe24Page(props: {
  staff: string;
  status: Cafe24Status;
  smsProvider: string;
  senderNo: string;
  redirectUri: string;
  senders?: SenderInfo[];
  sendersError?: string;
  message?: { kind: "ok" | "err"; text: string };
}) {
  const s = props.status;
  return (
    <Layout title="카페24 연결" nav="cafe24" staff={props.staff}>
      <h1>카페24 연결 (안내 문자)</h1>
      {props.message && <Notice kind={props.message.kind}>{props.message.text}</Notice>}
      <section>
        <h2>상태</h2>
        <table>
          <tbody>
            <tr>
              <th>문자 발송</th>
              <td>{props.smsProvider === "cafe24" ? "카페24 문자로 보냄" : "보내지 않음 (SMS_PROVIDER=none)"}</td>
            </tr>
            <tr>
              <th>앱 설정</th>
              <td>{s.configured ? `쇼핑몰 ${s.mallId}` : "CAFE24_MALL_ID, CAFE24_CLIENT_ID, CAFE24_CLIENT_SECRET이 없습니다."}</td>
            </tr>
            <tr>
              <th>연결</th>
              <td>
                {s.connected ? (
                  <span class="badge b-ready">연결됨</span>
                ) : (
                  <span class="badge b-wait">연결 안 됨</span>
                )}{" "}
                {s.connected && s.refreshExpiresAt && (
                  <span class="muted">
                    {s.connectedBy} · 자동 갱신 중(만료 예정 {kstDate(s.refreshExpiresAt)})
                  </span>
                )}
              </td>
            </tr>
            <tr>
              <th>발신번호 번호</th>
              <td>{props.senderNo ? `CAFE24_SMS_SENDER_NO = ${props.senderNo}` : "CAFE24_SMS_SENDER_NO가 비어 있습니다. 아래 목록에서 번호를 확인해 넣어 주세요."}</td>
            </tr>
          </tbody>
        </table>
        {s.configured && (
          <form method="post" action="/admin/cafe24/connect" style="margin-top:12px">
            <button type="submit">{s.connected ? "다시 연결하기" : "카페24 연결하기"}</button>
          </form>
        )}
        <p class="muted">
          카페24 개발자센터 앱 설정의 Redirect URI에 <span class="mono">{props.redirectUri}</span> 를 등록해야 합니다. 권한: 알림(읽기·쓰기).
        </p>
      </section>
      {s.connected && (
        <section>
          <h2>카페24에 등록된 발신번호</h2>
          {props.sendersError ? (
            <Notice kind="err">{props.sendersError}</Notice>
          ) : props.senders && props.senders.length ? (
            <table>
              <thead>
                <tr>
                  <th>번호(sender_no)</th>
                  <th>발신번호</th>
                  <th>상태</th>
                </tr>
              </thead>
              <tbody>
                {props.senders.map((x) => (
                  <tr>
                    <td class="mono">{x.senderNo}</td>
                    <td>{x.number}</td>
                    <td>{x.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p class="muted">등록된 발신번호가 없습니다. 카페24 관리자에서 발신번호를 먼저 등록해 주세요.</p>
          )}
        </section>
      )}
    </Layout>
  );
}
