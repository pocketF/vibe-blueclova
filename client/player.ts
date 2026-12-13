/**
 * 영상 재생 칸. 영상의 가로·세로 비율에 맞춰 칸 모양을 정합니다(휴대폰 세로 영상이면 세로로 크게).
 * 크기를 모르면 세로(9:16)로 시작하고, "가로로 보기/세로로 보기"로 바꿀 수 있습니다.
 */
export function videoPlayer(iframeUrl: string, width?: number | null, height?: number | null, title = "영상 메시지"): HTMLElement {
  const known = !!width && !!height && width > 0 && height > 0;
  const portraitRatio = known && height! > width! ? width! / height! : 9 / 16;
  const landscapeRatio = known && width! >= height! ? width! / height! : 16 / 9;
  let landscape = known && width! >= height!;

  const outer = document.createElement("div");
  outer.className = "player-wrap";
  const wrap = document.createElement("div");
  wrap.className = "player";
  const f = document.createElement("iframe");
  f.src = iframeUrl;
  f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
  f.setAttribute("allowfullscreen", "");
  f.title = title;
  wrap.append(f);

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "player-toggle";

  const apply = () => {
    const r = landscape ? landscapeRatio : portraitRatio;
    wrap.style.aspectRatio = String(r);
    // 세로 영상이 화면 높이를 넘지 않게: 폭 = min(전체 폭, 화면 높이 72% × 비율)
    wrap.style.width = `min(100%, calc(72vh * ${r.toFixed(4)}))`;
    toggle.textContent = landscape ? "세로로 보기" : "가로로 보기";
  };
  toggle.addEventListener("click", () => {
    landscape = !landscape;
    apply();
  });
  apply();
  outer.append(wrap, toggle);
  return outer;
}
