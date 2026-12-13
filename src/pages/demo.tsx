import type { ServiceConfig } from "../config";

const css = `
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#191f28;background:#fff;font-size:16px;line-height:1.55}
main{max-width:520px;margin:0 auto;padding:20px 16px 48px}
.brand{font-size:13px;letter-spacing:.08em;color:#3182f6;font-weight:700}
.badge{display:inline-block;background:#e8f3ff;color:#1b64da;border-radius:8px;padding:2px 8px;font-size:12px;font-weight:700}
h1{font-size:22px;margin:6px 0 4px;line-height:1.35}h2{font-size:17px;margin:0 0 6px}p.lead{margin:0 0 20px;color:#4e5968}
.card{background:#fff;border-radius:20px;padding:20px;margin-bottom:16px;box-shadow:0 2px 16px rgba(0,0,0,.06);border:1px solid #f2f4f6}
label.f{display:block;font-size:14px;color:#4e5968;margin:12px 0 4px}
input{width:100%;border:1px solid #e5e8eb;border-radius:10px;padding:12px;font:inherit;background:#fff}
button,a.btn{display:block;text-align:center;text-decoration:none;font:inherit;border:0;border-radius:12px;padding:14px;width:100%;font-weight:700;cursor:pointer;margin-top:14px;background:#3182f6;color:#fff}
.err{background:#fff0f1;color:#e42939;border-radius:10px;padding:10px 12px;margin-bottom:12px;font-size:14px}
.muted{color:#8b95a1;font-size:13px}.big{font-size:20px;font-weight:700;letter-spacing:.02em}
.qr{width:220px;height:220px;margin:8px auto;display:block}.qr svg{width:100%;height:100%;display:block}
ol{padding-left:20px;margin:6px 0}
label.opt{display:block;border:1px solid #e5e8eb;border-radius:12px;padding:12px;margin-top:8px}label.opt input{width:auto;margin-right:6px}label.opt span{display:block;margin-top:4px}
a.btn.soft{background:#f2f4f6;color:#4e5968}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:8px 4px;border-bottom:1px solid #f2f4f6}th{color:#8b95a1;font-weight:600}
.mono{font-family:ui-monospace,Menlo,monospace}.ok{color:#03b26c;font-weight:700}
`;

function Shell(props: { cfg: ServiceConfig; children: unknown }) {
  const brand = props.cfg.brandName;
  return (
    <html lang="ko">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="robots" content="noindex, nofollow" />
        <meta name="referrer" content="no-referrer" />
        <title>시범 주문 만들기{brand ? ` · ${brand}` : ""}</title>
        <style dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>
        <main>
          {brand && <div class="brand">{brand}</div>}
          <span class="badge">시험 사이트 전용</span>
          {props.children}
        </main>
      </body>
    </html>
  );
}

export function DemoFormPage(props: { cfg: ServiceConfig; error?: string; batchError?: string }) {
  return (
    <Shell cfg={props.cfg}>
      <h1>시범 주문 만들기</h1>
      <p class="lead">
        직원 화면 없이 손님 흐름을 시험하는 곳이에요. 휴대폰 번호를 넣으면 시범 주문 1건과 시험용 송장, QR 카드 1장이 만들어져요. 보내는 분, 포장 직원, 받는 분 세 역할을 차례로 해 볼 수 있어요.
      </p>
      <form class="card" method="post" action="/demo">
        {props.error && (
          <div class="err" role="alert">
            {props.error}
          </div>
        )}
        <label class="f" for="phone">
          주문자 휴대폰 번호 (보내는 분 역할)
        </label>
        <input type="tel" id="phone" name="phone" required maxlength={20} inputmode="numeric" placeholder="010-0000-0000" />
        <label class="f" for="recipient">
          받는 분 이름 (선택)
        </label>
        <input type="text" id="recipient" name="recipient" maxlength={40} placeholder="시험 받는 분" />
        <label class="f" for="tracking">
          송장번호 (선택)
        </label>
        <input type="text" id="tracking" name="tracking" maxlength={40} inputmode="numeric" placeholder="예: 953-0295-3793" autocomplete="off" />
        <p class="muted">실제 로젠 송장(또는 컬리 송장)을 찍어 보려면 그 송장번호를 넣으세요. 비우면 화면에 시험용 송장 QR을 만들어 드려요.</p>
        <button type="submit">시범 주문 만들기</button>
        <p class="muted">시험 사이트에서는 문자가 나가지 않고, 올린 영상은 짧은 기간 뒤 자동으로 지워져요.</p>
      </form>

      <form class="card" method="post" action="/demo/batch" id="batchForm">
        <h2>QR 스티커 여러 장 출력 시험</h2>
        <p class="muted">시범 주문 여러 건과 서로 다른 QR 스티커를 한 번에 만들어, 라벨 프린터로 뽑아 볼 수 있어요.</p>
        {props.batchError && (
          <div class="err" role="alert">
            {props.batchError}
          </div>
        )}
        <label class="f" for="bphone">
          주문자 휴대폰 번호
        </label>
        <input type="tel" id="bphone" name="phone" required maxlength={20} inputmode="numeric" placeholder="010-0000-0000" />
        <label class="f" for="count">
          장수 (1~10)
        </label>
        <input type="number" id="count" name="count" min="1" max="10" value="10" required />
        <label class="f">방식</label>
        <label class="opt">
          <input type="radio" name="mode" value="premap" checked /> <b>미리 뽑아 두고 포장 때 연결</b>
          <span class="muted">스티커와 시험 송장을 뽑고, 포장 화면에서 송장 → 스티커 순서로 찍어 연결해요.</span>
        </label>
        <label class="opt">
          <input type="radio" name="mode" value="perorder" /> <b>주문마다 바로 출력</b>
          <span class="muted">스티커가 처음부터 주문에 연결돼 있어요. 라벨의 번호를 보고 그 주문에 붙이기만 하면 돼요.</span>
        </label>
        <button type="submit">시범 주문과 스티커 만들기</button>
      </form>
    </Shell>
  );
}

export function DemoResultPage(props: {
  cfg: ServiceConfig;
  orderNo: string;
  startUrl: string;
  startQrSvg: string;
  packUrl: string;
  packQrSvg: string;
  trackingNo: string;
  trackingQrSvg: string | null;
  cardCode: string;
  labelUrl: string;
  qrUrl: string;
  qrSvg: string;
  progress: { uploaded: boolean; packed: boolean; viewed: boolean };
}) {
  const mark = (done: boolean) => (done ? "✓ 완료" : "아직");
  return (
    <Shell cfg={props.cfg}>
      <h1>시범 주문이 만들어졌어요</h1>
      <div class="card">
        <div class="muted">주문번호</div>
        <div class="big" id="orderNo">
          {props.orderNo}
        </div>
        <p class="muted">
          컴퓨터에 이 화면을 띄워 두고 휴대폰으로 QR을 찍으며 1→2→3 순서로 해 보세요. 새로고침하면 아래 진행 상황이 바뀌어요(새 주문이 생기지 않아요).
        </p>
        <p id="progress">
          1 영상 올리기: <b>{mark(props.progress.uploaded)}</b>
          <br />2 포장 연결: <b>{mark(props.progress.packed)}</b>
          <br />3 받는 분 재생: <b>{mark(props.progress.viewed)}</b>
        </p>
      </div>

      <div class="card">
        <h2>1. 보내는 분: 영상 올리기</h2>
        <ol>
          <li>휴대폰 카메라로 아래 QR을 찍으면 손님이 알림톡 링크로 들어오는 화면이 열려요.</li>
          <li>방금 넣은 휴대폰 번호를 입력하고 영상이나 음성을 올려 주세요.</li>
        </ol>
        <div class="qr" dangerouslySetInnerHTML={{ __html: props.startQrSvg }} />
        <a class="btn" id="startLink" href={props.startUrl}>
          보내는 분 화면 열기
        </a>
      </div>

      <div class="card">
        <h2>2. 직원: 포장 스캔 (송장 → 카드)</h2>
        <ol>
          <li>휴대폰으로 아래 QR을 찍어 시범 포장 화면을 열고 "카메라 켜기"를 눌러요.</li>
          <li>
            먼저 <b>송장</b> QR을 찍고, 이어서 <b>카드</b> QR을 찍으면 연결돼요.
          </li>
        </ol>
        <div class="qr" dangerouslySetInnerHTML={{ __html: props.packQrSvg }} />
        <a class="btn" id="packLink" href={props.packUrl}>
          시범 포장 화면 열기
        </a>
        {props.trackingQrSvg ? (
          <>
            <h2 style="margin-top:18px">송장 (시험용)</h2>
            <p class="muted">송장번호 {props.trackingNo}</p>
            <div class="qr" id="trackingQr" dangerouslySetInnerHTML={{ __html: props.trackingQrSvg }} />
          </>
        ) : (
          <>
            <h2 style="margin-top:18px">송장</h2>
            <p class="muted">송장번호 {props.trackingNo}: 넣어 주신 실제 송장의 바코드를 찍으세요.</p>
          </>
        )}
      </div>

      <div class="card">
        <h2>카드 스티커 QR</h2>
        <p class="muted">2번에서 송장 다음에 이 QR을 찍어요. 꽃에 붙는 스티커와 같은 QR이에요.</p>
        <div class="qr" id="cardQr" dangerouslySetInnerHTML={{ __html: props.qrSvg }} />
        <p class="muted" style="text-align:center">
          카드 코드 <span class="big" id="cardCode">{props.cardCode}</span>
          <br />
          (QR이 안 찍히면 포장 화면의 "코드 직접 입력"에 이 코드를 넣어도 돼요)
        </p>
        <a class="btn" id="labelLink" href={props.labelUrl} target="_blank" rel="noopener" style="background:#f2f4f6;color:#4e5968">
          스티커 시험 인쇄 (40×30mm)
        </a>
        <p class="muted" style="text-align:center">QR 스티커 프린터(Xprinter)가 연결된 컴퓨터에서 열고, 화면 안내대로 인쇄하세요.</p>
      </div>

      <div class="card">
        <h2>3. 받는 분: QR 찍어 영상 보기</h2>
        <p class="muted">포장 연결이 끝나면, 휴대폰 카메라로 바로 위 카드 QR을 찍어 보세요. 영상이 재생되고 저장도 할 수 있어요.</p>
        <a class="btn" id="qrLink" href={props.qrUrl}>
          받는 분 화면 열기
        </a>
      </div>
    </Shell>
  );
}

export function DemoBatchPage(props: {
  cfg: ServiceConfig;
  perOrder: boolean;
  stickersUrl: string;
  invoicesUrl: string;
  packUrl: string;
  packQrSvg: string;
  cardCount: number;
  rows: { n: number; orderNo: string; trackingTail: string; startUrl: string; cardCode: string | null; cardUrl: string | null; uploaded: boolean; viewed: boolean }[];
}) {
  const linked = props.rows.filter((r) => r.cardCode).length;
  return (
    <Shell cfg={props.cfg}>
      <h1>{props.perOrder ? "주문마다 바로 출력" : "미리 뽑아 두고 포장 때 연결"}</h1>
      <p class="lead">
        시범 주문 {props.rows.length}건, QR 스티커 {props.cardCount}장을 만들었어요. 이 화면은 새로고침하면 연결 상태가 바뀌어요.
      </p>

      {props.perOrder ? (
        <div class="card">
          <h2>순서</h2>
          <ol>
            <li>아래 "주문별 QR 스티커 인쇄"로 {props.rows.length}장을 뽑아요. 라벨마다 주문 번호(1번, 2번…)와 송장 끝 4자리가 찍혀요.</li>
            <li>번호를 보고 그 주문 꽃에 붙여요. 스캔은 필요 없어요.</li>
            <li>휴대폰으로 스티커 QR을 찍어, 아래 표의 그 번호 주문으로 열리는지 확인해요.</li>
          </ol>
          <a class="btn" id="stickersLink" href={props.stickersUrl} target="_blank" rel="noopener">
            주문별 QR 스티커 인쇄 ({props.rows.length}장)
          </a>
        </div>
      ) : (
        <div class="card">
          <h2>순서</h2>
          <ol>
            <li>"QR 스티커 인쇄"로 서로 다른 스티커 {props.cardCount}장, "시험 송장 인쇄"로 송장 {props.rows.length}장을 뽑아요. 둘 다 같은 라벨 프린터에서 나와요.</li>
            <li>휴대폰으로 아래 QR을 찍어 시범 포장 화면을 열고 "카메라 켜기"를 눌러요.</li>
            <li>시험 송장 하나 → 아무 스티커 하나 순서로 찍어요. 10건 모두 반복해요.</li>
            <li>이 화면을 새로고침하면 각 주문에 어떤 스티커가 연결됐는지 보여요.</li>
          </ol>
          <a class="btn" id="stickersLink" href={props.stickersUrl} target="_blank" rel="noopener">
            QR 스티커 인쇄 ({props.cardCount}장)
          </a>
          <a class="btn soft" id="invoicesLink" href={props.invoicesUrl} target="_blank" rel="noopener">
            시험 송장 인쇄 ({props.rows.length}장)
          </a>
          <div class="qr" dangerouslySetInnerHTML={{ __html: props.packQrSvg }} />
          <a class="btn soft" id="packLink" href={props.packUrl}>
            시범 포장 화면 열기
          </a>
        </div>
      )}

      <div class="card">
        <h2>
          주문과 스티커 연결 {linked}/{props.rows.length}
        </h2>
        <table id="rows">
          <thead>
            <tr>
              <th>번호</th>
              <th>송장</th>
              <th>스티커</th>
              <th>영상</th>
            </tr>
          </thead>
          <tbody>
            {props.rows.map((r) => (
              <tr>
                <td>{r.n}번</td>
                <td class="mono">…{r.trackingTail}</td>
                <td class="mono">{r.cardCode ? (r.cardUrl ? <a href={r.cardUrl}>{r.cardCode}</a> : r.cardCode) : <span class="muted">아직</span>}</td>
                <td>{r.viewed ? <span class="ok">재생됨</span> : r.uploaded ? "올림" : <a href={r.startUrl}>올리기</a>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p class="muted">영상까지 시험하려면 "올리기"를 눌러 그 주문에 영상이나 음성을 올리세요. 주문자 휴대폰 번호는 만들 때 넣은 번호예요.</p>
      </div>
    </Shell>
  );
}
