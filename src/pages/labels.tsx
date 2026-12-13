import { raw } from "hono/html";
import { qrDraw } from "../lib/qr";

export interface LabelSize {
  /** mm */
  w: number;
  h: number;
  /** 프린터가 용지를 세로로 보고 찍을 때(글자가 옆으로 돌아 나옴) 내용을 90도 돌려 찍습니다. */
  rotate?: boolean;
}

export const DEFAULT_LABEL: LabelSize = { w: 40, h: 30 };

export function parseLabelSize(w?: string, h?: string, r?: string): LabelSize {
  const num = (v: string | undefined, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 20 && n <= 100 ? n : fallback;
  };
  return {
    w: num(w, DEFAULT_LABEL.w),
    h: num(h, DEFAULT_LABEL.h),
    rotate: r === "1",
  };
}

/**
 * 라벨 프린터로 바로 인쇄하는 페이지. 라벨 1장 = 인쇄 1페이지.
 * Argox 등 감열 라벨 프린터 드라이버에서 용지 크기를 라벨 크기와 같게 두고,
 * 브라우저 인쇄에서 여백 없음·배율 100%로 인쇄합니다.
 */
export interface LabelItem {
  /** QR에 담을 값 */
  url: string;
  /** 카드 코드(XXXX-XXXX). lines가 없을 때 두 줄로 나눠 크게 찍습니다. */
  code: string;
  /** 지정하면 브랜드·코드 대신 이 글줄을 찍습니다(첫 줄 작게, 나머지 굵게). 시험 송장 라벨용. */
  lines?: string[];
}

/**
 * 라벨용 QR. 감열 라벨 프린터(203dpi = 1mm에 8점)에서 칸 하나가 정수 개의 점이 되도록
 * 칸 크기를 0.125mm 단위로 내려 맞춥니다(칸마다 굵기가 달라져 뭉개지는 것을 막음).
 * 여백(quiet zone)은 QR 안에 1칸 + 라벨 안쪽 여백으로 둡니다.
 */
function qrBox(url: string, maxMm: number) {
  const { svg, modules } = qrDraw(url, { border: 1 });
  const dot = 0.125;
  const cell = Math.max(dot * 2, Math.floor(maxMm / modules / dot) * dot);
  const mm = +(cell * modules).toFixed(3);
  return <div class="qr" style={`width:${mm}mm;height:${mm}mm`}>{raw(svg)}</div>;
}

export function LabelsPrintPage(props: {
  cards: LabelItem[];
  size: LabelSize;
  brand: string;
  title?: string;
}) {
  const { w, h, rotate } = props.size;
  const pad = h <= 22 ? 1.5 : 2;
  const qr = Math.min(h - pad * 2, w * 0.62);
  // 인쇄 한 쪽(page)의 크기. 돌려 찍기면 가로·세로를 바꾸고, 안의 라벨 내용을 90도 돌립니다.
  const [pw, ph] = rotate ? [h, w] : [w, h];
  const small = h <= 22;
  const css = `
@page{size:${pw}mm ${ph}mm;margin:0}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${pw}mm}
body{font-family:-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#000}
.label{position:relative;width:${pw}mm;height:${ph}mm;page-break-after:always;break-after:page;overflow:hidden}
.label:last-child{page-break-after:auto;break-after:auto}
.inner{position:absolute;left:0;top:0;width:${w}mm;height:${h}mm;display:flex;align-items:center;gap:1.5mm;padding:${pad}mm;overflow:hidden${rotate ? `;transform:translateX(${h}mm) rotate(90deg);transform-origin:0 0` : ""}}
.qr{flex:none}.qr svg{width:100%;height:100%;display:block}
.txt{display:flex;flex-direction:column;justify-content:center;min-width:0;flex:1;overflow:hidden}
.brand{font-size:${small ? 2.1 : 2.4}mm;line-height:1.2;word-break:keep-all;overflow-wrap:normal}
.code{font-family:ui-monospace,Menlo,Consolas,monospace;font-weight:700;font-size:${small ? 3 : 3.4}mm;line-height:1.2;letter-spacing:.2mm;margin-top:.6mm;white-space:nowrap}
.help{position:sticky;top:0;background:#fff;border-bottom:1px solid #e5e8eb;padding:12px 16px;font-size:14px;line-height:1.6}
.help button{font:inherit;padding:6px 14px;margin-left:8px}.help input{width:56px;font:inherit}
@media print{.help{display:none}}
@media screen{html,body{width:auto}body{background:#fff}.label{background:#fff;margin:6px auto;outline:1px dashed #bbb}}
`;
  return (
    <html lang="ko">
      <head>
        <meta charset="utf-8" />
        <meta name="robots" content="noindex, nofollow" />
        <title>
          {props.title ?? "QR 스티커 인쇄"} ({props.cards.length}장)
        </title>
        <style dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>
        <div class="help">
          <strong>{props.cards.length}장</strong>, 라벨 크기 {w}×{h}mm
          {rotate ? " (돌려 찍기)" : ""}.
          <button type="button" onclick="window.print()">
            인쇄
          </button>
          <form method="get" style="display:inline;margin-left:12px">
            크기 바꾸기 가로{" "}
            <input
              name="w"
              type="number"
              min="20"
              max="100"
              value={String(w)}
            />
            mm × 세로{" "}
            <input
              name="h"
              type="number"
              min="20"
              max="100"
              value={String(h)}
            />
            mm {rotate && <input type="hidden" name="r" value="1" />}
            <button type="submit">적용</button>
          </form>
          <span style="margin-left:12px">
            자주 쓰는 크기:{" "}
            <a href={`?w=40&h=30${rotate ? "&r=1" : ""}`}>40×30</a> ·{" "}
            <a href={`?w=40&h=20${rotate ? "&r=1" : ""}`}>40×20</a>
          </span>
          <br />
          <a id="rotateLink" href={`?w=${w}&h=${h}${rotate ? "" : "&r=1"}`}>
            {rotate
              ? "원래 방향으로 찍기"
              : "글자가 옆으로 돌아 나오면: 방향 돌려 찍기"}
          </a>
          <br />
          인쇄 창(설정 더보기)에서 프린터는 라벨 프린터, 용지 크기는 라벨과
          같게({w}×{h}), 여백 없음, 머리글과 바닥글 끄기, 배율 100%로 맞춰
          주세요. 처음에는 2~3장만 시험 인쇄한 뒤 폰 카메라로 QR이 열리는지
          확인하세요.
          <br />
          글자가 돌아가거나 여러 장에 걸쳐 나오면(맨 위에 페이지 제목·시각이
          찍히면): 크롬이 큰 기본 용지로 찍는 중이에요. Windows의 Argox 프린터
          "인쇄 기본 설정"에서 용지를 {w}×{h}mm(간격 있는 라벨, Gap)로 새로
          만들고, 인쇄 창에서 그 용지를 고른 뒤 다시 인쇄하세요.
        </div>
        {props.cards.map((c) => (
          <div class="label">
            <div class="inner">
              {qrBox(c.url, qr)}
              {c.lines ? (
                <div class="txt">
                  <div class="brand">{c.lines[0]}</div>
                  {c.lines.slice(1).map((l) => (
                    <div class="code">{l}</div>
                  ))}
                </div>
              ) : (
                <div class="txt">
                  <div class="brand">
                    {props.brand ? `${props.brand} 메시지` : "영상·음성 메시지"}
                  </div>
                  <div class="code">
                    {c.code.slice(0, 4)}
                    <br />
                    {c.code.slice(5)}
                  </div>
                </div>
              )}
            </div>
          </div>
        ))}
      </body>
    </html>
  );
}
