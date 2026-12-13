import type { ServiceConfig } from "../config";
import type { ViewState } from "../db/recipient";

const css = `
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100vh;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#191f28;background:#fff;line-height:1.6}
main{max-width:560px;margin:0 auto;padding:28px 18px 40px}
.brand{text-align:center;font-size:12px;letter-spacing:.24em;color:#3182f6;font-weight:700}
.to{text-align:center;font-size:15px;color:#4e5968;margin:22px 0 2px}
h1{text-align:center;font-size:23px;line-height:1.4;margin:0 0 8px;font-weight:700}
.text{text-align:center;font-size:17px;color:#333d4b;margin:0 0 20px;white-space:pre-wrap;word-break:keep-all}
.player{position:relative;aspect-ratio:9/16;width:min(100%,calc(72vh * .5625));margin:0 auto;border-radius:16px;overflow:hidden;background:#1d1d1d;box-shadow:0 2px 16px rgba(0,0,0,.08)}
.player iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
.player-toggle{display:block;width:auto;max-width:none;font-weight:400;border-radius:0;margin:8px auto 0;background:none;border:0;color:#8b95a1;font:inherit;font-size:13px;text-decoration:underline;cursor:pointer;padding:4px 8px}
.audio{background:#fff;border-radius:16px;padding:22px 16px;box-shadow:0 2px 16px rgba(0,0,0,.06);border:1px solid #f2f4f6;text-align:center}
.audio .icon{font-size:40px}.audio audio{width:100%;margin-top:10px}
.box{background:#fff;border-radius:16px;padding:22px;box-shadow:0 2px 16px rgba(0,0,0,.06);border:1px solid #f2f4f6;text-align:center}
.box h1{margin-top:6px}.box p{margin:6px 0 0;color:#4e5968}
.pin input{font-size:28px;letter-spacing:.5em;text-align:center;width:100%;max-width:220px;padding:10px;border:1px solid #e5e8eb;border-radius:12px;margin:14px 0 10px}
button{font:inherit;font-weight:700;border:0;border-radius:12px;padding:13px 18px;cursor:pointer;background:#3182f6;color:#fff;width:100%;max-width:320px}
button.soft{background:#f2f4f6;color:#4e5968;border:0}
.err{color:#e42939;font-size:14px;margin-top:8px;min-height:1em}
.actions{text-align:center;margin-top:18px}.note{text-align:center;color:#8b95a1;font-size:13px;margin-top:22px}
.hidden{display:none!important}.loading{text-align:center;color:#8b95a1;padding:40px 0}
`;

const MESSAGES: Record<Exclude<ViewState, "ready">, { icon: string; title: string; body: string }> = {
  unknown: { icon: "🔍", title: "카드를 확인해 주세요", body: "QR을 다시 찍어 주세요. 계속 열리지 않으면 꽃을 보낸 매장으로 문의해 주세요." },
  void: { icon: "🔁", title: "이 카드는 더 이상 쓰지 않아요", body: "새 카드로 바뀌었어요. 꽃과 함께 받은 카드를 확인해 주세요." },
  unlinked: { icon: "💌", title: "아직 메시지가 연결되지 않은 카드예요", body: "꽃과 함께 받은 카드라면 매장으로 문의해 주세요." },
  preparing: {
    icon: "💐",
    title: "메시지를 준비 중이에요",
    body: "보내는 분이 곧 영상이나 음성 메시지를 보내 드릴 거예요. 이 카드를 잘 두셨다가 조금 뒤에 다시 QR을 찍어 주세요.",
  },
  hidden: { icon: "🔒", title: "볼 수 없는 메시지예요", body: "꽃을 보낸 매장으로 문의해 주세요." },
  expired: { icon: "🌙", title: "보관 기간이 끝난 메시지예요", body: "소중한 메시지를 지키기 위해 정해진 기간이 지나면 삭제하고 있어요." },
};

export function RecipientPage(props: {
  state: ViewState;
  locked: boolean;
  senderName: string | null;
  recipientLabel: string | null;
  text: string | null;
  cfg: ServiceConfig;
}) {
  const { state } = props;
  return (
    <html lang="ko">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="robots" content="noindex, nofollow" />
        <meta name="referrer" content="no-referrer" />
        <meta property="og:title" content="꽃과 함께 온 메시지" />
        <title>꽃과 함께 온 메시지</title>
        <style dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>
        <main>
          {props.cfg.brandName && <div class="brand">{props.cfg.brandName}</div>}
          {state !== "ready" ? (
            <div class="box" style="margin-top:28px">
              <div style="font-size:40px">{MESSAGES[state].icon}</div>
              <h1>{MESSAGES[state].title}</h1>
              {state === "preparing" && props.senderName && <p>{props.senderName}님이 준비하고 있어요.</p>}
              <p>{MESSAGES[state].body}</p>
            </div>
          ) : (
            <div id="app" data-locked={props.locked ? "1" : "0"}>
              <div class="to" id="to">
                {props.recipientLabel ? `${props.recipientLabel}께` : ""}
              </div>
              <h1 id="from">{props.senderName ? `${props.senderName}님이 보낸 메시지` : "꽃과 함께 온 메시지"}</h1>
              <p class="text" id="text">
                {props.text ?? ""}
              </p>

              <div id="pin" class="box pin hidden">
                <div style="font-size:34px">🔐</div>
                <p>보내는 분이 정한 비밀번호 4자리를 입력해 주세요.</p>
                <form id="pinForm">
                  <input id="pinInput" type="tel" inputmode="numeric" maxlength={4} pattern="\d{4}" autocomplete="off" aria-label="비밀번호 4자리" />
                  <div class="err" id="pinErr"></div>
                  <button type="submit">열기</button>
                </form>
              </div>

              <div id="loading" class="loading">메시지를 여는 중…</div>
              <div id="media"></div>
              <div id="openErr" class="err" style="text-align:center"></div>

              <div class="actions hidden" id="actions">
                <button class="soft" type="button" id="download">
                  내 휴대폰에 저장하기
                </button>
                <div class="err" id="dlMsg" style="color:#4e5968"></div>
              </div>
              <p class="note">
                이 메시지는 처음 보신 날부터 {props.cfg.retentionAfterFirstViewDays}일 동안 볼 수 있어요. 오래 간직하시려면 저장해 두세요.
              </p>
            </div>
          )}
        </main>
        {state === "ready" && <script src="/assets/view.js" defer></script>}
      </body>
    </html>
  );
}
