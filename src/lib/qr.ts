import { encode } from "uqr";

/**
 * QR을 SVG 한 개의 path로 그립니다(감열 라벨 프린터에서 모듈 사이 틈 없이 선명하게).
 * 오류 정정: 가장 작은 버전(칸 수)을 먼저 고르고, 그 버전 안에서 남는 만큼 오류 정정을 올립니다
 * (L에서 시작, boostEcc). 새 카드 주소(대문자 38자)는 버전 2 + M(15%)이 됩니다.
 */
export function qrSvg(text: string, opts: { border?: number } = {}): string {
  return qrDraw(text, opts).svg;
}

/** SVG와 함께 가로 칸 수(여백 포함)를 돌려줍니다. 라벨에서 칸 하나 크기를 프린터 점에 맞출 때 씁니다. */
export function qrDraw(text: string, opts: { border?: number } = {}): { svg: string; modules: number } {
  const border = opts.border ?? 2;
  const { data, size } = encode(text, { ecc: "L", boostEcc: true, border: 0 });
  const full = size + border * 2;
  let d = "";
  for (let y = 0; y < size; y++) {
    const row = data[y]!;
    for (let x = 0; x < size; x++) {
      if (!row[x]) continue;
      let run = 1;
      while (x + run < size && row[x + run]) run++;
      d += `M${x + border} ${y + border}h${run}v1h-${run}z`;
      x += run - 1;
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges"><rect width="${full}" height="${full}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  return { svg, modules: full };
}
