import { raw } from "hono/html";
import { qrSvg } from "../lib/qr";

export interface LabelSize {
  /** mm */
  w: number;
  h: number;
}

export const DEFAULT_LABEL: LabelSize = { w: 40, h: 30 };

export function parseLabelSize(w?: string, h?: string): LabelSize {
  const num = (v: string | undefined, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 20 && n <= 100 ? n : fallback;
  };
  return { w: num(w, DEFAULT_LABEL.w), h: num(h, DEFAULT_LABEL.h) };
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

export function LabelsPrintPage(props: { cards: LabelItem[]; size: LabelSize; brand: string; title?: string }) {
  const { w, h } = props.size;
  const qr = Math.min(h - 4, w * 0.62);
  const css = `
@page{size:${w}mm ${h}mm;margin:0}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#000}
.label{width:${w}mm;height:${h}mm;display:flex;align-items:center;gap:1.5mm;padding:2mm;page-break-after:always;break-after:page;overflow:hidden}
.label:last-child{page-break-after:auto;break-after:auto}
.qr{width:${qr}mm;height:${qr}mm;flex:none}.qr svg{width:100%;height:100%;display:block}
.txt{display:flex;flex-direction:column;justify-content:center;min-width:0}
.brand{font-size:2.4mm;line-height:1.2}.code{font-family:ui-monospace,Menlo,Consolas,monospace;font-weight:700;font-size:3.4mm;line-height:1.2;letter-spacing:.2mm;margin-top:.8mm}
.help{position:sticky;top:0;background:#fff;border-bottom:1px solid #e5e8eb;padding:12px 16px;font-size:14px;line-height:1.6}
.help button{font:inherit;padding:6px 14px;margin-left:8px}.help input{width:56px;font:inherit}
@media print{.help{display:none}}
@media screen{body{background:#fff}.label{background:#fff;margin:6px auto;outline:1px dashed #bbb}}
`;
  return (
    <html lang="ko">
      <head>
        <meta charset="utf-8" />
        <meta name="robots" content="noindex, nofollow" />
        <title>{props.title ?? "QR 스티커 인쇄"} ({props.cards.length}장)</title>
        <style dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>
        <div class="help">
          <strong>{props.cards.length}장</strong>, 라벨 크기 {w}×{h}mm.
          <button type="button" onclick="window.print()">인쇄</button>
          <form method="get" style="display:inline;margin-left:12px">
            크기 바꾸기 가로 <input name="w" type="number" min="20" max="100" value={String(w)} />mm × 세로{" "}
            <input name="h" type="number" min="20" max="100" value={String(h)} />
            mm <button type="submit">적용</button>
          </form>
          <span style="margin-left:12px">
            자주 쓰는 크기: <a href="?w=40&h=30">40×30</a> · <a href="?w=40&h=20">40×20</a>
          </span>
          <br />
          인쇄 창에서 프린터는 라벨 프린터, 용지 크기는 라벨과 같게, 여백 없음, 배율 100%(실제 크기)로 맞춰 주세요. 처음에는 2~3장만
          시험 인쇄한 뒤 폰 카메라로 QR이 열리는지 확인하세요.
          <br />
          라벨이 밀리거나 두 장에 걸쳐 나오면: Windows의 Argox 프린터 "기본 설정"에서 용지 크기를 {w}×{h}mm, 용지 종류를 간격 있는 라벨(Gap)로 맞춘 뒤 다시 인쇄하세요.
        </div>
        {props.cards.map((c) => (
          <div class="label">
            <div class="qr">{raw(qrSvg(c.url))}</div>
            {c.lines ? (
              <div class="txt">
                <div class="brand">{c.lines[0]}</div>
                {c.lines.slice(1).map((l) => (
                  <div class="code">{l}</div>
                ))}
              </div>
            ) : (
              <div class="txt">
                <div class="brand">{props.brand ? `${props.brand} 메시지` : "영상·음성 메시지"}</div>
                <div class="code">
                  {c.code.slice(0, 4)}
                  <br />
                  {c.code.slice(5)}
                </div>
              </div>
            )}
          </div>
        ))}
      </body>
    </html>
  );
}
