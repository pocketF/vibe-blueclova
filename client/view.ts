/** 받는 분 재생 화면 스크립트 → public/assets/view.js */

const qr = location.pathname.split("/").filter(Boolean).pop()!;
const api = `/api/c/${qr}`;
const unlockKey = `bc-unlock:${qr}`;
const $ = (id: string) => document.getElementById(id)!;
const show = (id: string, on = true) => $(id).classList.toggle("hidden", !on);

type Playback = { kind: "video"; iframe: string } | { kind: "audio"; src: string };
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
    const wrap = document.createElement("div");
    wrap.className = "player";
    const f = document.createElement("iframe");
    f.src = o.playback.iframe;
    f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    f.setAttribute("allowfullscreen", "");
    f.title = "영상 메시지";
    wrap.append(f);
    box.append(wrap);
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
async function download() {
  const btn = $("download") as HTMLButtonElement;
  btn.disabled = true;
  try {
    const res = await fetch(`${api}/download`, { headers: headers() });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error ?? "저장할 수 없어요.");
    if (d.ready) {
      $("dlMsg").textContent = "";
      const a = document.createElement("a");
      a.href = d.url;
      a.download = "";
      a.rel = "noopener";
      document.body.append(a);
      a.click();
      a.remove();
      btn.disabled = false;
      return;
    }
    if (d.error) throw new Error("저장 파일을 만들지 못했어요. 매장으로 문의해 주세요.");
    $("dlMsg").textContent = `저장용 파일을 만드는 중이에요${d.percent ? ` (${d.percent}%)` : ""}. 잠시만 기다려 주세요.`;
    if (++dlTries < 40) return void setTimeout(download, 4000);
    throw new Error("시간이 걸리고 있어요. 잠시 뒤 다시 눌러 주세요.");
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
