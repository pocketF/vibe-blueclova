const css = `
*{box-sizing:border-box}html,body{margin:0;background:#fff;color:#191f28;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;-webkit-text-size-adjust:100%}
header{display:flex;align-items:center;gap:10px;padding:10px 14px;background:#fff;border-bottom:1px solid #e5e8eb;position:sticky;top:0;z-index:5}
header a{color:#6b7684;text-decoration:none;font-size:14px}header .count{margin-left:auto;font-weight:800;font-size:18px}
header .count small{font-weight:400;font-size:12px;color:#8b95a1;margin-right:6px}
.prompt{margin:10px 12px;border-radius:16px;padding:14px 16px;font-size:20px;font-weight:800;line-height:1.35;background:#3182f6;color:#fff}
.prompt small{display:block;font-size:15px;font-weight:500;opacity:.9;margin-top:4px}
.prompt.ok{background:#03b26c}.prompt.err{background:#f04452}.prompt.warn{background:#ff9f00}
.cam{position:relative;margin:0 12px;border-radius:16px;overflow:hidden;background:#000;aspect-ratio:4/3}
.cam video{width:100%;height:100%;object-fit:cover;display:block}
.cam .frame{position:absolute;inset:18% 12%;border:3px solid rgba(255,255,255,.75);border-radius:12px}
.cam .off{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;color:#d1d6db;font-size:15px;text-align:center;padding:16px}
.row{display:flex;gap:8px;margin:10px 12px}
button{font:inherit;font-weight:700;border:0;border-radius:12px;padding:14px 12px;flex:1;background:#f2f4f6;color:#4e5968}
button.primary{background:#3182f6;color:#fff}button.danger{background:#f04452;color:#fff}
.hidden{display:none!important}
ul{list-style:none;margin:6px 12px 40px;padding:0}
li{display:flex;align-items:center;gap:10px;padding:13px 12px;border-radius:16px;background:#fff;border:1px solid #f2f4f6;box-shadow:0 2px 12px rgba(0,0,0,.05);margin-bottom:8px}
li.missing{border-color:#ffd4d8;background:#fff0f1}li.pick{border:2px solid #3182f6;background:#e8f3ff}li.sel{outline:3px solid #3182f6}
li .name{font-weight:800;font-size:17px}li .tr{color:#6b7684;font-size:14px;margin-top:2px}
li .st{margin-left:auto;text-align:right;font-size:13px;color:#4e5968;white-space:nowrap}li .st b{display:block;font-family:ui-monospace,Menlo,monospace;font-size:14px;color:#03b26c}
li .up{font-size:11px;color:#f08c00}
h2{font-size:14px;color:#6b7684;margin:16px 14px 4px;font-weight:600}
.manual{margin:0 12px;display:flex;gap:8px}.manual input{flex:2;font-size:18px;padding:12px;border-radius:12px;border:1px solid #e5e8eb;background:#f9fafb;color:#191f28;text-transform:uppercase}
`;

/** api·backHref: 시험 사이트의 /demo/pack은 로그인 없는 시범용 API를 씁니다. */
export function PackPage(props: { staff: string; api?: string; backHref?: string; backLabel?: string; manifest?: string }) {
  return (
    <html lang="ko">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="robots" content="noindex, nofollow" />
        <meta name="theme-color" content="#ffffff" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content="포장 스캔" />
        <link rel="apple-touch-icon" href="/assets/pack-180.png" />
        <link rel="icon" href="/assets/pack-192.png" />
        <link rel="manifest" href={props.manifest ?? "/assets/pack.webmanifest"} />
        <title>포장 스캔 · 영상카드</title>
        <style dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>
        <header>
          {props.backHref === "" ? <span></span> : <a href={props.backHref ?? "/admin/orders"}>← {props.backLabel ?? "관리"}</a>}
          <strong>포장 스캔</strong>
          <span class="count">
            <small id="date"></small>
            <span id="count">…</span>
          </span>
        </header>

        <div class="prompt" id="prompt">
          준비 중…
        </div>

        <div class="cam" id="cam">
          <video id="video" playsinline muted></video>
          <div class="frame"></div>
          <div class="off" id="camOff">
            <div id="camMsg">카메라를 켜면 송장 바코드와 카드 QR을 차례로 찍을 수 있어요. 한 번 켜면 계속 켜져 있어요.</div>
            <button class="primary" type="button" id="camStart" style="flex:none;padding:14px 28px">
              카메라 켜기
            </button>
          </div>
        </div>

        <div class="row">
          <button type="button" id="cancel" class="hidden">
            처음부터
          </button>
          <button type="button" id="replace" class="danger hidden">
            카드 바꾸기
          </button>
          <button type="button" id="manualBtn">
            코드 직접 입력
          </button>
        </div>
        <form class="manual hidden" id="manual">
          <input id="manualInput" placeholder="송장번호 또는 카드 코드" autocomplete="off" autocapitalize="characters" />
          <button class="primary" type="submit">
            확인
          </button>
        </form>

        <h2 id="listTitle">오늘 영상카드</h2>
        <ul id="list"></ul>
        <script src="/assets/pack.js" defer data-staff={props.staff} data-api={props.api ?? "/api/admin/pack"}></script>
      </body>
    </html>
  );
}
