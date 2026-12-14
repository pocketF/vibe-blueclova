/**
 * 포장 스캔 화면 → public/assets/pack.js
 * 송장 바코드와 카드 QR을 어떤 순서로 찍어도 둘이 모이면 자동 연결합니다.
 * 바코드 인식: zxing-wasm(모든 휴대폰에서 같은 동작). wasm은 /assets에서 받습니다.
 */
import { BarcodeDetector, prepareZXingModule } from "barcode-detector/ponyfill";
import { looksLikeCard } from "../src/lib/scan";

// 포장 API 주소: 관리 화면은 /api/admin/pack, 시험 사이트의 시범 포장 화면은 /api/demo/pack
const API = document.querySelector<HTMLScriptElement>("script[data-api]")?.dataset.api ?? "/api/admin/pack";

prepareZXingModule({
  overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? `/assets/${path}` : prefix + path) },
});

interface Order {
  id: string;
  recipientName: string; // 송장처럼 가운데를 가린 이름(김*수)
  hint: string | null; // 송장과 맞추는 단서: "010-7280 · 수지구 죽전동 206동"
  trackingLast4: string | null;
  cardCode: string | null;
  uploaded: boolean;
}

const $ = (id: string) => document.getElementById(id)!;
const show = (id: string, on = true) => $(id).classList.toggle("hidden", !on);

let orders: Order[] = [];
let order: Order | null = null; // 고른 주문
let card: string | null = null; // 먼저 찍은 카드
let replaceFor: string | null = null; // "카드 바꾸기"를 누른 주문 id. 다른 주문을 고르면 풀립니다.
let busy = false;
let pending = false; // 송장 조회·연결 요청 중에는 주문·카드 선택을 바꿀 수 없습니다.
let resetTimer: number | undefined;
let lastTracking: string | null = null; // 지금 고른 주문을 찾을 때 찍은 송장 값
// 처음 보는 송장을 찍었을 때: 그 송장 값과, 붙일 수 있는 주문 후보(받는 분 이름을 눌러 고릅니다)
interface Candidate {
  id: string;
  recipientName: string;
  hint: string | null;
  orderTail: string;
  trackingLast4: string | null;
  uploaded: boolean;
}
let unknown: { tracking: string; candidates: Candidate[] } | null = null;
// 방금 연결을 끝낸 송장·카드 값. 카메라 앞에 그대로 있어 다시 읽혀도 잠시 무시합니다(같은 경고가 반복되지 않게).
let recent: { values: string[]; until: number } = { values: [], until: 0 };

// ------------------------------------------------------------------ 소리·진동
let audio: AudioContext | null = null;
function beep(ok: boolean) {
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.type = ok ? "sine" : "square";
    o.frequency.value = ok ? 1320 : 220;
    g.gain.value = 0.15;
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + (ok ? 0.12 : 0.45));
  } catch {}
  navigator.vibrate?.(ok ? 80 : [200, 80, 200]);
}

// ------------------------------------------------------------------ 화면
function prompt(kind: "" | "ok" | "err" | "warn", title: string, sub = "") {
  const p = $("prompt");
  p.className = `prompt ${kind}`;
  p.textContent = title;
  if (sub) {
    const s = document.createElement("small");
    s.textContent = sub;
    p.append(s);
  }
}

function who(o: Order) {
  return `${o.recipientName}${o.trackingLast4 ? ` · 송장 ${o.trackingLast4}` : ""}`;
}

function idle() {
  if (pending) return;
  order = null;
  card = null;
  replaceFor = null;
  unknown = null;
  show("cancel", false);
  show("replace", false);
  prompt("", "① 송장 바코드를 카메라에 비추세요", "또는 아래 목록에서 받는 분 이름을 누르세요");
  renderList();
}

/** 처음 보는 송장: 후보 주문을 받는 분 이름으로 보여 주고, 누르면 그 주문에 송장번호를 붙입니다. */
function renderCandidates(u: { tracking: string; candidates: Candidate[] }) {
  const ul = $("list");
  ul.textContent = "";
  $("listTitle").textContent = "이 송장의 받는 분을 누르세요";
  for (const x of u.candidates) {
    const li = document.createElement("li");
    li.classList.add("pick");
    const left = document.createElement("div");
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = x.recipientName;
    const tr = document.createElement("div");
    tr.className = "tr";
    tr.textContent = [x.hint, `주문 ····${x.orderTail}`].filter(Boolean).join(" · ");
    left.append(name, tr);
    const st = document.createElement("div");
    st.className = "st";
    st.textContent = "이 주문";
    if (!x.uploaded) {
      const up = document.createElement("div");
      up.className = "up";
      up.textContent = "영상 아직";
      st.append(up);
    }
    li.append(left, st);
    li.addEventListener("click", () => void attach(u.tracking, x).catch(offline));
    ul.append(li);
  }
}

async function attach(tracking: string, x: Candidate) {
  if (pending) return;
  pending = true;
  prompt("", "송장을 붙이는 중…", x.recipientName);
  let res: Response;
  let d: { ok?: boolean; error?: string; order?: Order };
  try {
    res = await fetch(`${API}/attach`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderId: x.id, tracking }) });
    d = await res.json();
  } finally {
    pending = false;
  }
  if (!res.ok || !d.order) {
    beep(false);
    prompt("err", d.error ?? "송장을 붙이지 못했어요", "다시 찍어 주세요.");
    unknown = null;
    void loadList();
    return;
  }
  // 응답을 받은 그 자리에서 바로 고릅니다(목록 새로고침을 기다리지 않음). 기다리는 사이 다음 송장을 찍으면
  // 새로고침이 끝난 뒤 이 주문을 다시 골라 다음 박스의 카드가 여기에 붙을 수 있기 때문입니다.
  unknown = null;
  lastTracking = tracking;
  selectOrder(d.order);
  void loadList();
}

function renderList() {
  if (unknown) return renderCandidates(unknown);
  const ul = $("list");
  ul.textContent = "";
  for (const o of orders) {
    const li = document.createElement("li");
    if (!o.cardCode) li.classList.add("missing");
    if (order?.id === o.id) li.classList.add("sel");
    const left = document.createElement("div");
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = o.recipientName;
    const tr = document.createElement("div");
    tr.className = "tr";
    tr.textContent = [o.hint, o.trackingLast4 ? `송장 ····${o.trackingLast4}` : "송장 아직"].filter(Boolean).join(" · ");
    left.append(name, tr);
    const st = document.createElement("div");
    st.className = "st";
    if (o.cardCode) {
      st.textContent = "연결됨";
      const b = document.createElement("b");
      b.textContent = o.cardCode;
      st.append(b);
    } else st.textContent = "미연결";
    if (!o.uploaded) {
      const up = document.createElement("div");
      up.className = "up";
      up.textContent = "영상 아직";
      st.append(up);
    }
    li.append(left, st);
    li.addEventListener("click", () => {
      if (pending) return;
      lastTracking = null; // 목록에서 고르면 송장 확인 없이 연결
      selectOrder(o);
    });
    ul.append(li);
  }
}

async function loadList() {
  const res = await fetch(`${API}/list`);
  if (!res.ok) {
    prompt("err", "목록을 불러오지 못했어요", "로그인이 풀렸다면 새로고침해 주세요.");
    return;
  }
  const d = (await res.json()) as { date: string; total: number; linked: number; orders: Order[] };
  orders = d.orders;
  $("date").textContent = d.date.slice(5).replace("-", "/");
  $("count").textContent = `${d.linked}/${d.total}건 연결`;
  $("listTitle").textContent =
    d.total === 0 ? "오늘 영상카드 주문이 없어요" : d.linked === d.total ? `오늘 영상카드 ${d.total}건 모두 연결됨 ✓` : `오늘 영상카드 ${d.total}건 · 남은 ${d.total - d.linked}건`;
  renderList();
}

// ------------------------------------------------------------------ 흐름
const replacing = (o: Order | null) => !!o && replaceFor === o.id;

function selectOrder(o: Order) {
  if (pending) return;
  clearTimeout(resetTimer);
  if (replaceFor !== o.id) replaceFor = null;
  order = o;
  show("cancel", true);
  renderList();
  if (o.cardCode && !replacing(o)) {
    // 바쁜 날 같은 송장을 다시 찍는 일은 흔합니다: 경고 대신 "이미 끝났어요"로 알리고 다음으로 넘어갑니다.
    // 먼저 찍어 둔 카드는 붙이지 않고 버립니다(교체는 "카드 바꾸기"를 누를 때만).
    card = null;
    show("replace", true);
    prompt("ok", `이미 연결된 주문이에요 ✓`, `${who(o)} · 카드 ${o.cardCode} · 다음 송장을 찍으세요`);
    beep(true);
    resetTimer = window.setTimeout(idle, 4000);
    return;
  }
  show("replace", false);
  if (card) return void link().catch(offline);
  prompt("", "② 이어서 카드 QR을 카메라에 비추세요", `${who(o)} · 이 화면 그대로 두고 찍으면 돼요`);
  beep(true);
}

async function onTracking(value: string) {
  if (pending) return;
  // 새 송장을 찍은 순간 이전 선택은 무효: 조회가 실패(네트워크 등)해도 이전 주문에 카드가 붙지 않게.
  order = null;
  replaceFor = null;
  // 이전 송장의 후보 줄(그 송장번호로 붙이는 버튼)을 먼저 지웁니다. 조회가 실패해도 남아 있으면 다른 송장이 붙을 수 있어요.
  unknown = null;
  show("replace", false);
  renderList();
  pending = true;
  let res: Response;
  let d: { error?: string; code?: string; order?: Order; candidates?: Candidate[] };
  try {
    res = await fetch(`${API}/lookup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tracking: value }) });
    d = await res.json();
  } finally {
    pending = false; // 조회 중에는 목록 선택·취소가 막혀 있어 응답이 다른 선택을 덮어쓰지 않습니다.
  }
  if (d.code === "unknown_tracking" && d.candidates?.length) {
    // 포장 때는 아직 카페24에 송장번호가 없으므로, 처음 보는 송장은 받는 분 이름을 눌러 붙입니다.
    lastTracking = null;
    unknown = { tracking: value, candidates: d.candidates };
    beep(true);
    show("cancel", true);
    prompt("warn", "처음 보는 송장이에요", "아래에서 이 박스의 받는 분 이름을 누르세요");
    renderList();
    return;
  }
  if (!res.ok || !d.order) {
    lastTracking = null;
    beep(false);
    prompt("err", d.error ?? "송장을 찾지 못했어요", "영상카드 주문이 아니면 카드를 넣지 마세요.");
    order = null;
    replaceFor = null;
    renderList();
    return;
  }
  lastTracking = value;
  const found = d.order;
  const o = orders.find((x) => x.id === found.id) ?? found;
  selectOrder(o);
}

function onCard(value: string) {
  card = value;
  if (order && (!order.cardCode || replacing(order))) return link();
  beep(true);
  show("cancel", true);
  prompt("", "카드를 읽었어요. 이어서 송장 바코드를 비추세요", "또는 목록에서 받는 분 이름을 누르세요");
}

async function link() {
  if (!order || !card || pending) return;
  // 보낸 주문·카드를 고정: 응답을 기다리는 동안 목록을 눌러도 바뀌지 않습니다.
  const o = order;
  const c = card;
  const replace = replacing(o);
  pending = true;
  prompt("", "연결하는 중…", who(o));
  let res: Response;
  let d: { ok?: boolean; code?: string; error?: string; cardCode?: string; replaced?: string | null };
  try {
    res = await fetch(`${API}/link`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // 송장을 찍어 고른 주문이면 그 송장도 보내, 그 사이 다른 기기가 송장을 바꿨으면 연결을 막습니다.
      body: JSON.stringify({ orderId: o.id, card: c, replace, tracking: lastTracking }),
    });
    d = await res.json();
  } catch (e) {
    card = null; // 실패한 카드가 다음에 고르는 주문에 자동으로 붙지 않게
    throw e;
  } finally {
    pending = false;
  }
  card = null;
  if (res.ok && d.ok) {
    recent = { values: [c, ...(lastTracking ? [lastTracking] : [])], until: Date.now() + 15000 };
    beep(true);
    prompt("ok", `연결 완료 ✓ ${o.recipientName}`, d.replaced ? `카드 ${d.replaced} → ${d.cardCode}로 바꿨어요` : `카드 ${d.cardCode}`);
    order = null;
    replaceFor = null;
    show("replace", false);
    show("cancel", false);
    // 초기화 예약을 목록 새로고침 전에: 그 사이 다음 주문을 고르면 selectOrder가 이 예약을 지웁니다.
    resetTimer = window.setTimeout(idle, 2500);
    await loadList();
    return;
  }
  if (d.code === "same_card") {
    beep(true);
    prompt("ok", `이미 연결된 카드예요 ✓`, `${who(o)} · 다음 송장을 찍으세요`);
    order = null;
    show("cancel", false);
    resetTimer = window.setTimeout(idle, 3000);
    return;
  }
  beep(false);
  if (d.code === "already_linked") {
    show("replace", true);
    prompt("warn", "이미 카드가 연결된 주문이에요", `${who(o)} · ${d.error}`);
    return;
  }
  if (d.code === "tracking_changed" || d.code === "unknown_order") {
    // 주문 쪽이 바뀜: 고른 주문을 풀고 송장부터 다시 찍게 합니다.
    order = null;
    lastTracking = null;
    show("cancel", false);
    prompt("err", d.error ?? "송장을 다시 찍어 주세요", "이 카드는 아직 아무 주문에도 붙지 않았어요.");
    void loadList();
    return;
  }
  // 카드 문제: 주문은 그대로 두고 다른 카드를 찍게 합니다.
  prompt("err", d.error ?? "연결하지 못했어요", `${who(o)} · 다른 카드를 찍으세요`);
}


let last = "";
let lastAt = 0;
async function handle(value: string) {
  const v = value.trim();
  const now = Date.now();
  if (busy || pending || (v === last && now - lastAt < 3000)) return;
  if (now < recent.until && recent.values.includes(v)) return; // 방금 연결한 송장·카드가 다시 읽힘
  last = v;
  lastAt = now;
  busy = true;
  clearTimeout(resetTimer);
  try {
    if (looksLikeCard(v)) await Promise.resolve(onCard(v));
    else await onTracking(v);
  } catch {
    offline();
  } finally {
    busy = false;
  }
}

function offline() {
  beep(false);
  prompt("err", "연결이 끊겼어요", "인터넷 연결을 확인하고 다시 찍어 주세요.");
}

// ------------------------------------------------------------------ 카메라
// 한 번 켜면 계속 켜져 있어야 합니다(송장 → 카드를 같은 화면에서 이어서 찍음).
// 아이폰은 소리 재생·키보드·화면 전환 뒤에 카메라 화면이 멈추거나 까매질 수 있어서,
// 1초마다 살펴보고 멈췄으면 다시 재생하고, 끊겼으면 다시 켭니다. 그래도 안 되면 "카메라 다시 켜기"를 보여 줍니다.
let stream: MediaStream | null = null;
let detector: InstanceType<typeof BarcodeDetector> | null = null;
let ticking = false;
let lastTime = -1;
let stuckSince = 0;
let restarting = false;

function cameraOff(message: string) {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  $("camStart").textContent = "카메라 다시 켜기";
  $("camMsg").textContent = message;
  show("camOff", true);
}

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
let opening: Promise<boolean> | null = null;

/** 카메라 열기. 동시에 두 번 열지 않고(자동 재시작과 버튼이 겹치지 않게), 실패하면 쉬었다가 다시 시도합니다. */
function openStream(): Promise<boolean> {
  opening ??= openStreamOnce().finally(() => (opening = null));
  return opening;
}

async function openStreamOnce(): Promise<boolean> {
  const video = $("video") as HTMLVideoElement;
  // 안드로이드는 이전 카메라를 놓는 데 시간이 걸려, 바로 다시 열면 "장치 사용 중"(NotReadableError)으로 실패합니다.
  // 그래서 먼저 확실히 끄고 잠깐 기다린 뒤, 실패하면 0.5·1·2초 쉬며 다시 엽니다. 마지막에는 해상도 조건 없이 엽니다.
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    await sleep(300);
  }
  const hd: MediaStreamConstraints = { video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false };
  const plain: MediaStreamConstraints = { video: { facingMode: { ideal: "environment" } }, audio: false };
  let lastErr = "";
  for (const [i, wait] of [0, 500, 1000, 2000].entries()) {
    if (wait) await sleep(wait);
    try {
      // 8초 안에 안 열리면 포기하되, 늦게 열린 카메라는 바로 꺼서 다음 시도를 막지 않게 합니다.
      let timedOut = false;
      const asking = navigator.mediaDevices.getUserMedia(i < 3 ? hd : plain);
      asking.then((late) => timedOut && late.getTracks().forEach((t) => t.stop())).catch(() => {});
      const s = await Promise.race([
        asking,
        sleep(8000).then(() => {
          timedOut = true;
          return Promise.reject(new Error("timeout"));
        }),
      ]);
      stream = s;
      // 작은 스티커 QR을 가까이 대도 초점이 맞도록 연속 초점을 켭니다(지원하는 폰만).
      const track = s.getVideoTracks()[0];
      const caps = (track?.getCapabilities?.() ?? {}) as { focusMode?: string[] };
      if (track && caps.focusMode?.includes("continuous")) {
        track.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }).catch(() => {});
      }
      video.srcObject = s;
      await video.play().catch(() => {});
      lastTime = -1;
      stuckSince = 0;
      show("camOff", false);
      return true;
    } catch (err) {
      lastErr = (err as Error)?.name || (err as Error)?.message || "error";
      // 권한 거부는 다시 해도 같으니 바로 멈춥니다.
      if (lastErr === "NotAllowedError" || lastErr === "SecurityError") break;
    }
  }
  cameraOff(
    lastErr === "NotAllowedError"
      ? "카메라 권한이 꺼져 있어요. 주소창 왼쪽 아이콘 → 권한에서 카메라를 허용한 뒤 다시 켜 주세요."
      : `카메라가 꺼졌어요. 아래 버튼을 눌러 다시 켜 주세요. 계속 안 되면 이 화면을 새로고침해 주세요. (${lastErr})`,
  );
  return false;
}

async function keepAlive() {
  if (!stream || restarting || document.hidden) return;
  const video = $("video") as HTMLVideoElement;
  const track = stream.getVideoTracks()[0];
  if (!track || track.readyState === "ended") {
    restarting = true;
    await openStream();
    restarting = false;
    return;
  }
  if (video.paused) {
    video.play().catch(() => {});
    return;
  }
  // 재생 중인데 화면이 6초 넘게 그대로면(까만 화면) 다시 켭니다.
  if (video.currentTime === lastTime) {
    stuckSince ||= Date.now();
    if (Date.now() - stuckSince > 6000) {
      restarting = true;
      await openStream();
      restarting = false;
    }
  } else {
    lastTime = video.currentTime;
    stuckSince = 0;
  }
}

async function startCamera() {
  if (!(await openStream())) {
    prompt("err", "카메라를 켜지 못했어요", "아래 '카메라 다시 켜기'를 누르거나, '코드 직접 입력'을 쓰세요.");
    return;
  }
  if (!order && !card) idle(); // 앞서 뜬 "카메라를 켜지 못했어요"를 지웁니다
  detector ??= new BarcodeDetector({ formats: ["qr_code", "code_128", "code_39", "code_93", "ean_13", "itf", "codabar"] });
  if (ticking) return;
  ticking = true;
  const video = $("video") as HTMLVideoElement;
  const tick = async () => {
    if (stream && video.readyState >= 2 && !busy) {
      try {
        const found = await detector!.detect(video);
        if (found[0]?.rawValue) await handle(found[0].rawValue);
      } catch {}
    }
    setTimeout(tick, 200);
  };
  tick();
  setInterval(keepAlive, 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void keepAlive();
  });
}

// ------------------------------------------------------------------ 버튼
$("camStart").addEventListener("click", () => {
  audio ??= new AudioContext(); // iOS는 사용자 동작 안에서 소리를 켜야 함
  startCamera();
});
$("cancel").addEventListener("click", idle);
$("replace").addEventListener("click", () => {
  if (pending || !order) return;
  clearTimeout(resetTimer); // 교체를 고른 동안에는 처음 화면으로 돌아가지 않습니다(취소는 "처음부터")
  replaceFor = order.id;
  show("replace", false);
  prompt("warn", "새 카드 QR을 찍으세요", order ? `${who(order)} · 이전 카드 ${order.cardCode}는 바로 못 쓰게 돼요` : "");
});
$("manualBtn").addEventListener("click", () => {
  show("manual", true);
  ($("manualInput") as HTMLInputElement).focus();
});
$("manual").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("manualInput") as HTMLInputElement;
  const v = input.value.trim();
  input.value = "";
  input.blur();
  show("manual", false);
  if (v) {
    last = "";
    handle(v);
  }
});

idle();
loadList();
setInterval(() => !order && !card && loadList(), 30000);
