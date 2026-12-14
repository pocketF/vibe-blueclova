import type { DeviceRow } from "../db/devices";
import { Layout, Notice } from "./layout";

const kst = (ms: number | null) =>
  ms ? new Date(ms + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ") : "-";

function status(d: DeviceRow, now: number): string {
  if (d.revoked_at) return "취소됨";
  if (d.pending) return d.join_expires_at && d.join_expires_at > now ? "링크 대기" : "링크 만료";
  return "사용 중";
}

/** /admin/devices: 회사폰 등록 링크 만들기·목록·취소 */
export function DevicesPage(props: { staff: string; devices: DeviceRow[]; link?: { name: string; url: string }; error?: string }) {
  const now = Date.now();
  return (
    <Layout title="회사폰" nav="devices" staff={props.staff}>
      <h1>회사폰 등록</h1>
      {props.error && <Notice kind="err">{props.error}</Notice>}
      {props.link && (
        <Notice kind="ok">
          <b>{props.link.name}</b> 등록 링크예요. 7일 안에 그 폰에서 한 번 열어 "이 폰 등록하기"를 누르세요. 한 번 쓰면 다시 못 써요.
          <p class="link mono">{props.link.url}</p>
        </Notice>
      )}
      <section>
        <h2>새 회사폰 등록 링크</h2>
        <form method="post" action="/admin/devices" class="row">
          <input name="name" placeholder="예: 포장대 폰" maxlength={30} required style="max-width:260px" />
          <button type="submit">링크 만들기</button>
        </form>
        <p class="muted">등록된 폰은 로그인 없이 포장 화면(/pack)만 쓸 수 있어요. 주문 관리 화면은 열리지 않아요. 폰을 잃어버리면 아래에서 취소하세요.</p>
      </section>
      <section>
        <h2>등록된 폰</h2>
        <table>
          <thead>
            <tr><th>이름</th><th>상태</th><th>등록</th><th>마지막 사용</th><th></th></tr>
          </thead>
          <tbody>
            {props.devices.map((d) => (
              <tr>
                <td>{d.name}</td>
                <td>{status(d, now)}</td>
                <td>{kst(d.joined_at)}</td>
                <td>{kst(d.last_seen_at)}</td>
                <td>
                  {!d.revoked_at && (
                    <form method="post" action={`/admin/devices/${d.id}/revoke`}>
                      <button class="secondary small" type="submit">취소</button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </Layout>
  );
}

const joinCss = `*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#191f28;background:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}
.box{max-width:360px;width:100%;text-align:center}img{width:72px;height:72px;border-radius:18px}h1{font-size:22px;margin:16px 0 8px}p{color:#4e5968;line-height:1.6}
button{width:100%;margin-top:20px;background:#3182f6;color:#fff;border:0;border-radius:14px;padding:16px;font-size:17px;font-weight:700}`;

/** /pack/join/{코드}: 링크 미리보기가 링크를 써 버리지 않도록 GET은 보여 주기만, 등록은 버튼(POST)으로 */
export function JoinPage(props: { name?: string; action?: string; error?: string }) {
  return (
    <html lang="ko">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex, nofollow" />
        <title>회사폰 등록 · 포장 스캔</title>
        <style dangerouslySetInnerHTML={{ __html: joinCss }} />
      </head>
      <body>
        <div class="box">
          <img src="/assets/pack-192.png" alt="" />
          {props.error ? (
            <>
              <h1>등록할 수 없어요</h1>
              <p>{props.error}</p>
            </>
          ) : (
            <>
              <h1>이 폰을 "{props.name}"(으)로 등록할까요?</h1>
              <p>등록하면 이 폰에서 로그인 없이 포장 화면을 쓸 수 있어요. 회사폰에서만 누르세요.</p>
              <form method="post" action={props.action}>
                <button type="submit">이 폰 등록하기</button>
              </form>
            </>
          )}
        </div>
      </body>
    </html>
  );
}

