import { encode } from "uqr";

/**
 * QR을 SVG 한 개의 path로 그립니다(감열 라벨 프린터에서 모듈 사이 틈 없이 선명하게).
 * 오류 정정 M(15%): 스티커 긁힘에 견디면서 모듈을 너무 작게 만들지 않는 균형.
 */
export function qrSvg(text: string, opts: { border?: number } = {}): string {
  const border = opts.border ?? 2;
  const { data, size } = encode(text, { ecc: "M", border: 0 });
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
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges"><rect width="${full}" height="${full}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
