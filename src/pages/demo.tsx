import type { ServiceConfig } from "../config";

const css = `
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#22302a;background:#f7f5f0;font-size:16px;line-height:1.55}
main{max-width:520px;margin:0 auto;padding:20px 16px 48px}
.brand{font-size:13px;letter-spacing:.08em;color:#5b7a68;font-weight:700}
.badge{display:inline-block;background:#fff4d6;color:#8a5a00;border-radius:8px;padding:2px 8px;font-size:12px;font-weight:700}
h1{font-size:22px;margin:6px 0 4px;line-height:1.35}h2{font-size:17px;margin:0 0 6px}p.lead{margin:0 0 20px;color:#5f6b64}
.card{background:#fff;border-radius:14px;padding:18px;margin-bottom:14px;box-shadow:0 1px 2px rgba(0,0,0,.05)}
label.f{display:block;font-size:14px;color:#56625b;margin:12px 0 4px}
input{width:100%;border:1px solid #d5dad5;border-radius:10px;padding:12px;font:inherit;background:#fff}
button,a.btn{display:block;text-align:center;text-decoration:none;font:inherit;border:0;border-radius:12px;padding:14px;width:100%;font-weight:700;cursor:pointer;margin-top:14px;background:#2f5d48;color:#fff}
.err{background:#fdecec;color:#9b2c2c;border-radius:10px;padding:10px 12px;margin-bottom:12px;font-size:14px}
.muted{color:#7d8781;font-size:13px}.big{font-size:20px;font-weight:700;letter-spacing:.02em}
.qr{width:220px;height:220px;margin:8px auto;display:block}
ol{padding-left:20px;margin:6px 0}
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

export function DemoFormPage(props: { cfg: ServiceConfig; error?: string }) {
  return (
    <Shell cfg={props.cfg}>
      <h1>시범 주문 만들기</h1>
      <p class="lead">
        직원 화면 없이 손님 흐름을 시험하는 곳이에요. 휴대폰 번호를 넣으면 시범 주문 1건과 QR 카드 1장이 만들어지고, 포장까지 끝난 상태가 돼요.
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
        <button type="submit">시범 주문 만들기</button>
        <p class="muted">시험 사이트에서는 문자가 나가지 않고, 올린 영상은 짧은 기간 뒤 자동으로 지워져요.</p>
      </form>
    </Shell>
  );
}

export function DemoResultPage(props: { cfg: ServiceConfig; orderNo: string; startUrl: string; qrUrl: string; qrSvg: string }) {
  return (
    <Shell cfg={props.cfg}>
      <h1>시범 주문이 만들어졌어요</h1>
      <div class="card">
        <div class="muted">주문번호</div>
        <div class="big" id="orderNo">
          {props.orderNo}
        </div>
        <p class="muted">이 화면을 캡처해 두세요. 다시 볼 수 없어요.</p>
      </div>
      <div class="card">
        <h2>1. 보내는 분처럼 영상 올리기</h2>
        <ol>
          <li>아래 버튼을 누르면 손님이 알림톡 링크로 들어오는 화면이 열려요.</li>
          <li>방금 넣은 휴대폰 번호를 입력하고 영상이나 음성을 올려 주세요.</li>
        </ol>
        <a class="btn" id="startLink" href={props.startUrl}>
          보내는 분 화면 열기
        </a>
      </div>
      <div class="card">
        <h2>2. 받는 분처럼 QR 찍기</h2>
        <p class="muted">올리기가 끝난 뒤, 다른 휴대폰 카메라로 이 QR을 찍어 보세요(꽃에 붙는 스티커와 같은 QR이에요). 휴대폰이 하나면 아래 링크를 눌러도 돼요.</p>
        <div class="qr" dangerouslySetInnerHTML={{ __html: props.qrSvg }} />
        <a class="btn" id="qrLink" href={props.qrUrl}>
          받는 분 화면 열기
        </a>
      </div>
    </Shell>
  );
}
