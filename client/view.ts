/** 받는 분 재생 화면 스크립트 → public/assets/view.js */

const qr = location.pathname.split("/").filter(Boolean).pop()!;
const api = `/api/c/${qr}`;
const unlockKey = `bc-unlock:${qr}`;
const $ = (id: string) => document.getElementById(id)!;
const show = (id: string, on = true) => $(id).classList.toggle("hidden", !on);

import { videoPlayer } from "./player";

type Playback = { kind: "video"; iframe: string; width?: number | null; height?: number | null } | { kind: "audio"; src: string };
interface Opened {
  senderName: string | null;
  recipientLabel: string | null;
  text: string | null;
  playback: Playback;
  unlock: string | null;
}

function headers(): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const u = localStorage.getItem(unlockKey);
    if (u) h["X-Unlock"] = u;
  } catch {}
  return h;
}

function render(o: Opened) {
  if (o.unlock) {
    try {
      localStorage.setItem(unlockKey, o.unlock);
    } catch {}
  }
  $("to").textContent = o.recipientLabel ? `${o.recipientLabel}께` : "";
  $("from").textContent = o.senderName ? `${o.senderName}님이 보낸 메시지` : "꽃과 함께 온 메시지";
  $("text").textContent = o.text ?? "";
  const box = $("media");
  box.textContent = "";
  if (o.playback.kind === "video") {
    box.append(videoPlayer(o.playback.iframe, o.playback.width, o.playback.height));
  } else {
    const wrap = document.createElement("div");
    wrap.className = "audio";
    wrap.innerHTML = '<div class="icon">🎙️</div><div>음성 메시지</div>';
    const a = document.createElement("audio");
    a.controls = true;
    a.preload = "metadata";
    a.src = o.playback.src;
    wrap.append(a);
    box.append(wrap);
  }
  show("pin", false);
  show("loading", false);
  show("actions", true);
}

async function open(pin?: string) {
  $("pinErr").textContent = "";
  const res = await fetch(`${api}/open`, { method: "POST", headers: headers(), body: JSON.stringify(pin ? { pin } : {}) });
  const body = await res.json().catch(() => ({}));
  if (res.ok) return render(body as Opened);
  if (body.needPin) {
    try {
      localStorage.removeItem(unlockKey);
    } catch {}
    show("loading", false);
    show("pin", true);
    if (body.error) $("pinErr").textContent = body.error;
    ($("pinInput") as HTMLInputElement).value = "";
    ($("pinInput") as HTMLInputElement).focus();
    return;
  }
  if (body.state && body.state !== "ready") return location.reload();
  show("loading", false);
  $("openErr").textContent = "메시지를 불러오지 못했어요. 잠시 뒤 다시 열어 주세요.";
}

$("pinForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = ($("pinInput") as HTMLInputElement).value.trim();
  if (!/^\d{4}$/.test(v)) {
    $("pinErr").textContent = "숫자 4자리를 입력해 주세요.";
    return;
  }
  open(v);
});

let dlTries = 0;
let saved: File | null = null; // 아이폰: 받아 둔 파일(공유 창은 새로 누른 순간에만 열 수 있음)
const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

/** 같은 출처 /file 을 받아 File로. 진행률을 보여 줍니다. 아직 준비 전이면 null + 진행률. */
async function fetchFile(): Promise<File | { percent: number; error: boolean }> {
  const res = await fetch(`${api}/file`, { headers: headers() });
  if (res.status === 409) {
    const d = await res.json();
    return { percent: d.percent ?? 0, error: !!d.error };
  }
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.error ?? "저장할 수 없어요. 잠시 뒤 다시 눌러 주세요.");
  }
  const type = res.headers.get("Content-Type") ?? "video/mp4";
  const total = Number(res.headers.get("Content-Length") ?? 0);
  const cd = res.headers.get("Content-Disposition") ?? "";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1];
  const name = (star ? decodeURIComponent(star) : /filename="([^"]+)"/.exec(cd)?.[1]) ?? "flower-message.mp4";
  const reader = res.body!.getReader();
  const parts: BlobPart[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value as BlobPart);
    got += value.length;
    $("dlMsg").textContent = total ? `저장 파일 받는 중… ${Math.round((got / total) * 100)}%` : "저장 파일 받는 중…";
  }
  return new File(parts, name, { type });
}

function saveWithLink(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function shareToPhotos(file: File) {
  try {
    await navigator.share({ files: [file] });
    // 공유 창에서 무엇을 골랐는지는 알 수 없어서, 저장했을 때 기준으로 안내합니다.
    $("dlMsg").textContent = "✅ 저장했어요. 사진 앱(보관함)에서 확인해 보세요.";
    ($("dlMsg") as HTMLElement).style.color = "#3182f6";
  } catch (err) {
    if ((err as Error)?.name === "AbortError") return; // 공유 창을 닫음
    saveWithLink(file); // 공유가 안 되면 파일로 받기
  }
}

async function download() {
  const btn = $("download") as HTMLButtonElement;
  if (saved && isIOS) return shareToPhotos(saved);
  btn.disabled = true;
  try {
    const got = await fetchFile();
    if (!(got instanceof File)) {
      if (got.error) throw new Error("저장 파일을 만들지 못했어요. 매장으로 문의해 주세요.");
      $("dlMsg").textContent = `저장용 파일을 만드는 중이에요${got.percent ? ` (${got.percent}%)` : ""}. 잠시만 기다려 주세요.`;
      if (++dlTries < 40) return void setTimeout(download, 4000);
      throw new Error("시간이 걸리고 있어요. 잠시 뒤 다시 눌러 주세요.");
    }
    btn.disabled = false;
    if (isIOS && navigator.canShare?.({ files: [got] })) {
      // 아이폰은 받는 동안 '누른 순간'이 지나 공유 창을 바로 열 수 없어서, 한 번 더 누르게 합니다.
      saved = got;
      btn.textContent = "📲 사진 앱에 저장하기";
      $("dlMsg").textContent = "준비됐어요. 위 버튼을 누른 뒤 '비디오 저장'(또는 '오디오 저장')을 고르세요.";
      return;
    }
    $("dlMsg").textContent = isIOS ? "파일 앱의 '다운로드'에 저장됐어요." : "저장했어요. 갤러리나 '내 파일' → 다운로드에서 볼 수 있어요.";
    saveWithLink(got);
  } catch (err) {
    $("dlMsg").textContent = (err as Error).message;
    btn.disabled = false;
    dlTries = 0;
  }
}
$("download").addEventListener("click", () => {
  dlTries = 0;
  download();
});

open();
