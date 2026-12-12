import type { ServiceConfig } from "../config";

const css = `
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#191f28;background:#fff;font-size:16px;line-height:1.55}
main{max-width:520px;margin:0 auto;padding:20px 16px 48px}
.brand{font-size:13px;letter-spacing:.08em;color:#3182f6;font-weight:700}
h1{font-size:22px;margin:6px 0 4px;line-height:1.35}p.lead{margin:0 0 20px;color:#4e5968}
.card{background:#fff;border-radius:20px;padding:20px;margin-bottom:16px;box-shadow:0 2px 16px rgba(0,0,0,.06);border:1px solid #f2f4f6}
label.f{display:block;font-size:14px;color:#4e5968;margin:12px 0 4px}
input{width:100%;border:1px solid #e5e8eb;border-radius:10px;padding:12px;font:inherit;background:#fff}
button{font:inherit;border:0;border-radius:12px;padding:14px;width:100%;font-weight:700;cursor:pointer;margin-top:18px;background:#3182f6;color:#fff}
.err{background:#fff0f1;color:#e42939;border-radius:10px;padding:10px 12px;margin-bottom:12px;font-size:14px}
.muted{color:#8b95a1;font-size:13px}
`;

export type StartError = "invalid_input" | "mismatch" | "locked";

const MESSAGES: Record<StartError, string> = {
  invalid_input: "주문번호와 휴대폰 번호를 모두 정확히 입력해 주세요.",
  mismatch:
    "주문번호나 휴대폰 번호가 맞지 않습니다. 주문하실 때 입력한 주문자 휴대폰 번호인지 확인해 주세요. 방금 주문하셨다면 매장에서 주문을 확인한 뒤(보통 당일) 이용하실 수 있어요.",
  locked: "여러 번 맞지 않아 잠시 막아 두었습니다. 30분쯤 뒤에 다시 시도하시거나 매장으로 문의해 주세요.",
};

export function StartPage(props: { cfg: ServiceConfig; orderNo?: string; error?: StartError }) {
  const brand = props.cfg.brandName;
  return (
    <html lang="ko">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="robots" content="noindex, nofollow" />
        <meta name="referrer" content="no-referrer" />
        <title>영상·음성 메시지 올리기{brand ? ` · ${brand}` : ""}</title>
        <style dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>
        <main>
          {brand && <div class="brand">{brand}</div>}
          <h1>꽃과 함께 보낼 영상·음성 메시지</h1>
          <p class="lead">주문 확인을 위해 주문번호와 주문자 휴대폰 번호를 입력해 주세요. 확인되면 바로 메시지를 올리는 화면으로 이동합니다.</p>
          <form class="card" method="post" action="/start">
            {props.error && (
              <div class="err" role="alert">
                {MESSAGES[props.error]}
              </div>
            )}
            <label class="f" for="orderNo">
              주문번호
            </label>
            <input type="text" id="orderNo" name="orderNo" required maxlength={40} value={props.orderNo ?? ""} placeholder="예: 20261212-0000123" autocomplete="off" />
            <label class="f" for="phone">
              주문자 휴대폰 번호
            </label>
            <input type="tel" id="phone" name="phone" required maxlength={20} inputmode="numeric" placeholder="010-0000-0000" autocomplete="tel" />
            <button type="submit">확인하고 메시지 올리기</button>
            <p class="muted">주문번호는 주문 완료 알림톡이나 쇼핑몰 주문 내역에서 볼 수 있어요.</p>
          </form>
        </main>
      </body>
    </html>
  );
}
