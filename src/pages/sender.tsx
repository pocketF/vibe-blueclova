import type { ServiceConfig } from "../config";
import { consentItems } from "../consent";
import { LIMITS } from "../db/messages";

const css = `
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#191f28;background:#fff;font-size:16px;line-height:1.55}
main{max-width:520px;margin:0 auto;padding:20px 16px 48px}
.brand{font-size:13px;letter-spacing:.08em;color:#3182f6;font-weight:700}
h1{font-size:22px;margin:6px 0 4px;line-height:1.35}p.lead{margin:0 0 20px;color:#4e5968}
.card{background:#fff;border-radius:20px;padding:20px;margin-bottom:16px;box-shadow:0 2px 16px rgba(0,0,0,.06);border:1px solid #f2f4f6}
.card h2{font-size:17px;margin:0 0 12px}.step{display:inline-block;width:22px;height:22px;border-radius:50%;background:#3182f6;color:#fff;font-size:13px;text-align:center;line-height:22px;margin-right:6px}
label.f{display:block;font-size:14px;color:#4e5968;margin:12px 0 4px}
input[type=text],input[type=tel],textarea{width:100%;border:1px solid #e5e8eb;border-radius:10px;padding:12px;font:inherit;background:#fff}
textarea{min-height:72px;resize:vertical}
.count{float:right;font-size:12px;color:#8b95a1}
.consent{border:1px solid #e5e8eb;border-radius:10px;padding:10px 12px;margin-top:8px;font-size:14px}
.consent summary{cursor:pointer;list-style:none;display:flex;gap:8px;align-items:flex-start}.consent summary::-webkit-details-marker{display:none}
.consent p{margin:8px 0 0 28px;color:#6b7684;font-size:13px}
.consent input{width:20px;height:20px;flex:none;margin-top:1px}
.all{font-weight:700;display:flex;gap:8px;align-items:center;margin-top:12px}.all input{width:20px;height:20px}
.pin{display:flex;gap:8px;align-items:center;margin-top:14px;font-size:15px}.pin input[type=checkbox]{width:20px;height:20px}
button{font:inherit;border:0;border-radius:12px;padding:14px;width:100%;font-weight:700;cursor:pointer}
.primary{background:#3182f6;color:#fff}.primary:disabled{opacity:.45}.ghost{background:#f2f4f6;color:#4e5968}
.choices{display:grid;grid-template-columns:1fr 1fr;gap:10px}.choices .wide{grid-column:1 / -1}.choices button{padding:18px 8px;line-height:1.3}
.choices small{display:block;font-weight:400;font-size:12px;opacity:.8;margin-top:4px}
.bar{height:10px;background:#f2f4f6;border-radius:99px;overflow:hidden;margin:12px 0 6px}.bar i{display:block;height:100%;background:#3182f6;width:0;transition:width .3s}
.err{background:#fff0f1;color:#e42939;border-radius:10px;padding:10px 12px;margin-top:10px;font-size:14px}
.ok{background:#e8f9f1;color:#028a54;border-radius:10px;padding:12px;font-size:15px}
.muted{color:#8b95a1;font-size:13px}.hidden{display:none!important}
.player{position:relative;aspect-ratio:9/16;width:min(100%,calc(60vh * .5625));margin:10px auto 0;border-radius:12px;overflow:hidden;background:#000}.player iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
.player-toggle{display:block;width:auto;max-width:none;font-weight:400;border-radius:0;margin:6px auto 0;background:none;border:0;color:#8b95a1;font:inherit;font-size:13px;text-decoration:underline;cursor:pointer;padding:4px 8px}
audio{width:100%;margin-top:10px}
.rec{font-size:28px;font-weight:700;text-align:center;margin:10px 0;font-variant-numeric:tabular-nums}.dot{display:inline-block;width:12px;height:12px;border-radius:50%;background:#d33;margin-right:8px;animation:b 1s infinite}@keyframes b{50%{opacity:.2}}
`;

export function SenderPage(props: { cfg: ServiceConfig; recipientName?: string; notFound?: boolean }) {
  const { cfg } = props;
  const recMin = Math.round(cfg.videoRecommendedSeconds / 60);
  const maxMin = Math.round(cfg.videoMaxSeconds / 60);
  return (
    <html lang="ko">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="robots" content="noindex, nofollow" />
        <meta name="referrer" content="no-referrer" />
        <title>{cfg.brandName ? `꽃과 함께 보낼 영상·음성 메시지 · ${cfg.brandName}` : "꽃과 함께 보낼 영상·음성 메시지"}</title>
        <style dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>
        <main>
          {cfg.brandName && <div class="brand">{cfg.brandName}</div>}
          {props.notFound ? (
            <>
              <h1>링크를 확인해 주세요</h1>
              <p class="lead">주소가 올바르지 않거나 새 링크로 바뀌었습니다. 받은 문자의 링크를 다시 열어 주세요. 계속 안 되면 매장으로 문의해 주세요.</p>
            </>
          ) : (
            <>
              <h1>{props.recipientName}님께 보낼 메시지</h1>
              <p class="lead">
                꽃과 함께 도착하는 카드의 QR을 찍으면 받는 분이 바로 보실 수 있어요. 영상은 {recMin}분 이내를 권해요(최대 {maxMin}분).
              </p>

              <div id="locked" class="card hidden">
                <div class="ok" id="locked-text"></div>
              </div>

              <section class="card" id="step-details">
                <h2>
                  <span class="step">1</span>누가 보내나요?
                </h2>
                <form id="details">
                  <label class="f" for="senderName">
                    보내는 분 이름 <span class="count" data-count="senderName"></span>
                  </label>
                  <input type="text" id="senderName" name="senderName" maxlength={LIMITS.senderName} required placeholder="예: 막내딸 지은" autocomplete="name" />
                  <label class="f" for="recipientLabel">
                    받는 분을 뭐라고 부를까요? (선택) <span class="count" data-count="recipientLabel"></span>
                  </label>
                  <input type="text" id="recipientLabel" name="recipientLabel" maxlength={LIMITS.recipientLabel} placeholder="예: 사랑하는 엄마" />
                  <label class="f" for="text">
                    한 줄 메시지 (선택) <span class="count" data-count="text"></span>
                  </label>
                  <textarea id="text" name="text" maxlength={LIMITS.text} placeholder="예: 생일 축하해요. 늘 고마워요."></textarea>

                  <label class="pin">
                    <input type="checkbox" id="pinOn" /> 비밀번호로 잠그기 (선택)
                  </label>
                  <div id="pinBox" class="hidden">
                    <input type="tel" id="pin" inputmode="numeric" pattern="\d{4}" maxlength={4} placeholder="숫자 4자리" autocomplete="off" />
                    <div class="muted">받는 분께 비밀번호를 따로 알려 주셔야 해요.</div>
                  </div>

                  <label class="all">
                    <input type="checkbox" id="consentAll" /> 아래 내용에 모두 동의합니다
                  </label>
                  {consentItems(cfg).map((item) => (
                    <details class="consent">
                      <summary>
                        <input type="checkbox" name={`consent_${item.id}`} class="consentItem" />
                        <span>{item.title}</span>
                      </summary>
                      <p>{item.body}</p>
                    </details>
                  ))}
                  <div id="details-err" class="err hidden"></div>
                  <div style="margin-top:16px">
                    <button class="primary" type="submit" id="details-btn">
                      다음
                    </button>
                  </div>
                </form>
              </section>

              <section class="card hidden" id="step-upload">
                <h2>
                  <span class="step">2</span>영상이나 음성을 올려 주세요
                </h2>
                <div id="stalled-note" class="err hidden">
                  아까 올리던 영상이 끝까지 올라가지 않았어요. 와이파이에서 화면을 켜 둔 채로 다시 골라 올려 주세요.
                </div>
                <div class="choices" id="choices">
                  {/* 안드로이드 크롬은 앨범 선택 창에 카메라가 없어서, 촬영 버튼을 따로 둡니다. */}
                  <button class="primary wide" type="button" id="captureVideo">
                    📷 영상 촬영하기<small>카메라로 지금 바로 찍기</small>
                  </button>
                  <button class="ghost" type="button" id="pickVideo">
                    🖼️ 앨범 영상<small>찍어 둔 영상 고르기</small>
                  </button>
                  <button class="ghost" type="button" id="startRec">
                    🎙️ 음성 녹음<small>지금 바로 녹음</small>
                  </button>
                </div>
                <div style="margin-top:10px;text-align:center" id="extraPicks">
                  <a href="#" id="pickAudio" class="muted">음성 파일 올리기</a>
                </div>
                <input type="file" id="videoFile" accept="video/*" class="hidden" />
                {/* 안드로이드 크롬은 위 선택 창이 보관함부터 열리므로, 카메라를 바로 여는 입력을 따로 둡니다. */}
                <input type="file" id="videoCapture" accept="video/*" capture="environment" class="hidden" />
                <input type="file" id="audioFile" accept="audio/*" class="hidden" />
                <input type="file" id="videoAnyFile" class="hidden" />

                <div id="recorder" class="hidden">
                  <div class="rec">
                    <span class="dot"></span>
                    <span id="recTime">0:00</span>
                  </div>
                  <button class="primary" type="button" id="stopRec">
                    녹음 끝내기
                  </button>
                </div>

                <div id="progress" class="hidden">
                  <div class="bar">
                    <i id="barFill"></i>
                  </div>
                  <div class="muted" id="progressText">올리는 중…</div>
                  <div class="muted">화면을 닫지 말아 주세요. 끊기면 같은 파일을 다시 고르면 이어서 올라가요.</div>
                </div>
                <div id="upload-err" class="err hidden"></div>
                {/* 일부 안드로이드는 갤러리(앨범)에서 고른 영상을 크롬이 읽지 못합니다(NotReadableError).
                    그때만 보이는 버튼: 파일 종류를 묻지 않는 선택 창을 열면 '내 파일' 등 다른 앱으로 고를 수 있습니다. */}
                <button class="ghost wide hidden" type="button" id="pickVideoFiles" style="margin-top:10px;width:100%">
                  📁 내 파일에서 영상 고르기
                </button>
              </section>

              <section class="card hidden" id="step-done">
                <h2>
                  <span class="step">3</span>미리보기
                </h2>
                <div id="processing" class="hidden">
                  <div class="muted">영상을 정리하고 있어요. 보통 1~2분 걸려요. 이 화면을 닫으셔도 괜찮아요.</div>
                  <div class="bar">
                    <i style="width:60%"></i>
                  </div>
                </div>
                <div id="preview"></div>
                <div id="download-box" class="hidden" style="margin-top:12px">
                  <button class="ghost" type="button" id="download">
                    내 휴대폰에 저장하기
                  </button>
                  <div class="muted" id="dlMsg" style="margin-top:6px"></div>
                </div>
                <div id="done-msg" class="ok hidden" style="margin-top:12px">
                  메시지가 준비됐어요. 받는 분이 카드의 QR을 찍으면 바로 보실 수 있어요. 받는 분이 열어 보기 전까지는 언제든 다시 올릴 수 있어요.
                </div>
                <div style="margin-top:12px" id="redo-box">
                  <button class="ghost" type="button" id="redo">
                    다시 올리기
                  </button>
                </div>
                <div style="margin-top:12px" id="finish-box">
                  <button class="primary" type="button" id="finish">
                    완료
                  </button>
                </div>
              </section>

              <section class="card hidden" id="step-finished">
                <h2>메시지가 등록됐어요</h2>
                <p>꽃과 함께 전달돼요. 받는 분이 카드의 QR을 찍으면 바로 보실 수 있어요.</p>
                <p class="muted">이제 이 창을 닫으셔도 돼요. 받는 분이 열어 보기 전까지는 같은 링크로 들어와 다시 올리거나 저장할 수 있어요.</p>
                <a href="#" id="backToEdit" class="muted">
                  메시지 다시 보기
                </a>
              </section>
              <p class="muted" style="text-align:center">
                받는 분이 처음 재생한 날부터 {cfg.retentionAfterFirstViewDays}일 뒤 자동으로 삭제돼요.
              </p>
            </>
          )}
        </main>
        {!props.notFound && <script src="/assets/upload.js" defer></script>}
      </body>
    </html>
  );
}
