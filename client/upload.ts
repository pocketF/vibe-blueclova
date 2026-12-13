/**
 * 보내는 분 업로드 화면 스크립트. esbuild로 public/assets/upload.js에 묶습니다.
 * 영상: tus(이어 올리기) → Cloudflare Stream으로 직접. 음성: Worker → R2.
 */
import * as tus from "tus-js-client";

interface State {
  recipientName: string;
  senderName: string | null;
  recipientLabel: string | null;
  text: string | null;
  hasPin: boolean;
  consented: boolean;
  locked: string | null;
  current: { kind: "video" | "audio"; durationS: number | null } | null;
  pending: { kind: "video" | "audio"; status: string } | null;
  limits: { maxSeconds: number; recommendedSeconds: number; maxVideoBytes: number; maxAudioBytes: number };
}

const token = location.pathname.split("/").filter(Boolean).pop()!;
const api = `/api/u/${token}`;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const show = (id: string, on = true) => $(id).classList.toggle("hidden", !on);

let state: State;
let pollTimer: number | undefined;
let lastPreviewKey = "";

async function call(path: string, init?: RequestInit): Promise<State> {
  const res = await fetch(api + path, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => ({ error: "잠시 후 다시 시도해 주세요." }));
  if (!res.ok) throw new Error(body.error ?? "오류가 났어요.");
  return body as State;
}

function fmt(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function setError(id: string, msg: string | null) {
  $(id).textContent = msg ?? "";
  show(id, !!msg);
}

// ---------------------------------------------------------------- 1단계

function fillDetails(s: State) {
  ($("senderName") as HTMLInputElement).value ||= s.senderName ?? "";
  ($("recipientLabel") as HTMLInputElement).value ||= s.recipientLabel ?? "";
  ($("text") as HTMLTextAreaElement).value ||= s.text ?? "";
  const pinOn = $("pinOn") as HTMLInputElement;
  pinOn.checked = s.hasPin;
  ($("pin") as HTMLInputElement).placeholder = s.hasPin ? "설정됨 (바꾸려면 새로 입력)" : "숫자 4자리";
  show("pinBox", s.hasPin);
  if (s.consented) {
    document.querySelectorAll<HTMLInputElement>(".consentItem, #consentAll").forEach((c) => (c.checked = true));
  }
  $("details-btn").textContent = s.consented ? "이름·메시지 저장" : "다음";
  updateCounts();
}

function updateCounts() {
  document.querySelectorAll<HTMLElement>("[data-count]").forEach((el) => {
    const input = $(el.dataset.count!) as HTMLInputElement;
    el.textContent = `${input.value.length}/${input.maxLength}`;
  });
}

function wireDetails() {
  ["senderName", "recipientLabel", "text"].forEach((id) => $(id).addEventListener("input", updateCounts));
  $("pinOn").addEventListener("change", () => show("pinBox", ($("pinOn") as HTMLInputElement).checked));
  const all = $("consentAll") as HTMLInputElement;
  const items = () => [...document.querySelectorAll<HTMLInputElement>(".consentItem")];
  all.addEventListener("change", () => items().forEach((c) => (c.checked = all.checked)));
  items().forEach((c) => {
    c.addEventListener("click", (e) => e.stopPropagation());
    c.addEventListener("change", () => (all.checked = items().every((x) => x.checked)));
  });

  $("details").addEventListener("submit", async (e) => {
    e.preventDefault();
    setError("details-err", null);
    const pinOn = ($("pinOn") as HTMLInputElement).checked;
    const pinVal = ($("pin") as HTMLInputElement).value.trim();
    if (pinOn && pinVal && !/^\d{4}$/.test(pinVal)) return setError("details-err", "비밀번호는 숫자 4자리로 정해 주세요.");
    if (pinOn && !pinVal && !state.hasPin) return setError("details-err", "비밀번호 숫자 4자리를 입력해 주세요.");
    const consents = Object.fromEntries(items().map((c) => [c.name.replace("consent_", ""), c.checked]));
    if (Object.values(consents).some((v) => !v)) return setError("details-err", "필수 동의 항목에 모두 동의해 주세요.");
    const btn = $("details-btn") as HTMLButtonElement;
    btn.disabled = true;
    try {
      state = await call("/details", {
        method: "POST",
        body: JSON.stringify({
          senderName: ($("senderName") as HTMLInputElement).value,
          recipientLabel: ($("recipientLabel") as HTMLInputElement).value,
          text: ($("text") as HTMLTextAreaElement).value,
          pin: pinOn ? (pinVal || undefined) : "",
          consents,
        }),
      });
      render();
      $("step-upload").scrollIntoView({ behavior: "smooth" });
    } catch (err) {
      setError("details-err", (err as Error).message);
    } finally {
      btn.disabled = false;
    }
  });
}

// ---------------------------------------------------------------- 2단계

function durationOf(file: File, kind: "video" | "audio"): Promise<number | null> {
  return new Promise((resolve) => {
    const el = document.createElement(kind);
    el.preload = "metadata";
    const url = URL.createObjectURL(file);
    const done = (v: number | null) => {
      URL.revokeObjectURL(url);
      resolve(v);
    };
    el.onloadedmetadata = () => done(Number.isFinite(el.duration) ? el.duration : null);
    el.onerror = () => done(null);
    setTimeout(() => done(null), 8000);
    el.src = url;
  });
}

/** 이 브라우저에서 올리거나 녹음하는 중인지(이때 창을 닫으면 안 되므로 "완료"를 숨깁니다) */
function localBusy(): boolean {
  return !$("progress").classList.contains("hidden") || !$("recorder").classList.contains("hidden");
}

function uploading(on: boolean) {
  show("progress", on);
  show("finish-box", !on);
  show("choices", !on);
  show("pickAudio", !on);
  if (on) {
    show("stalled-note", false);
    setBar(0, "올리는 중…");
  }
}

function setBar(ratio: number, text: string) {
  $("barFill").style.width = `${Math.round(ratio * 100)}%`;
  $("progressText").textContent = text;
}

async function uploadVideo(file: File) {
  setError("upload-err", null);
  const dur = await durationOf(file, "video");
  const maxSeconds = state.limits.maxSeconds;
  const maxVideoBytes = state.limits.maxVideoBytes;
  if (dur !== null && dur > maxSeconds + 1) {
    return setError("upload-err", `영상이 ${fmt(dur)}이에요. ${Math.floor(maxSeconds / 60)}분 이내로 잘라서 올려 주세요.`);
  }
  if (file.size > maxVideoBytes) return setError("upload-err", "파일이 너무 커요(최대 2GB). 화질을 낮춰 다시 찍어 주세요.");
  uploading(true);
  const started = Date.now();
  let sentBytes = 0;
  const lock = await keepScreenOn();
  // 0%에서 오래 멈추면(휴대폰이 파일을 준비하는 중이거나 전송이 막힘) 안내를 바꾸고, 원인을 알 수 있게 기록을 남깁니다.
  let stallLogged = false;
  const watch = setInterval(() => {
    const secs = (Date.now() - started) / 1000;
    if (sentBytes === 0 && secs >= 15) {
      setBar(0, "올리는 중… 0% · 휴대폰이 파일을 준비하고 있어요. 와이파이에서 화면을 켜 둔 채 잠시 기다려 주세요.");
    }
    if (sentBytes === 0 && secs >= 45 && !stallLogged) {
      stallLogged = true;
      clientLog("stall", file, { sent: 0, seconds: secs });
    }
  }, 3000);
  await new Promise<void>((resolve) => {
    const upload = new tus.Upload(file, {
      endpoint: `${api}/tus`,
      // 휴대폰 망에서 끊겨도 처음부터 다시 보내지 않고 진행률도 자주 오르도록 10MB씩(Stream: 5MB 이상, 256KiB 배수).
      chunkSize: 10 * 1024 * 1024,
      retryDelays: [0, 2000, 5000, 10000, 20000, 30000],
      metadata: { filetype: file.type || "video/mp4" },
      removeFingerprintOnSuccess: true,
      onProgress: (sent, total) => {
        sentBytes = sent;
        setBar(sent / total, `올리는 중… ${Math.round((sent / total) * 100)}%`);
      },
      onError: (err) => {
        clearInterval(watch);
        lock?.release().catch(() => {});
        uploading(false);
        const body = (err as tus.DetailedError).originalResponse?.getBody?.();
        let msg = "업로드가 끊겼어요. 같은 파일을 다시 고르면 이어서 올라가요.";
        try {
          if (body) msg = JSON.parse(body).error ?? msg;
        } catch {}
        // 오류 문구에는 업로드 주소(토큰)가 들어 있으므로 주소는 지우고 보냅니다(서버도 한 번 더 지움).
        const raw = String((err as Error)?.message ?? err);
        clientLog("error", file, {
          sent: sentBytes,
          seconds: (Date.now() - started) / 1000,
          message: raw.replace(/https?:\/\/\S+/g, "[주소]").replace(/\/api\/u\/\S+/g, "[주소]"),
        });
        setError("upload-err", msg);
        resolve();
      },
      onSuccess: () => {
        uploadedAt = Date.now();
        clearInterval(watch);
        lock?.release().catch(() => {});
        if (stallLogged) clientLog("done", file, { sent: file.size, seconds: (Date.now() - started) / 1000 });
        uploading(false);
        resolve();
        refresh();
      },
    });
    upload.findPreviousUploads().then((prev) => {
      if (prev[0]) upload.resumeFromPreviousUpload(prev[0]);
      upload.start();
    });
  });
}

/** 올리는 동안 화면이 꺼지지 않게(안드로이드 크롬은 화면이 꺼지면 전송을 멈추기도 함). 지원하지 않으면 그냥 넘어갑니다. */
async function keepScreenOn(): Promise<{ release(): Promise<void> } | null> {
  try {
    const wl = (navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock;
    return wl ? await wl.request("screen") : null;
  } catch {
    return null;
  }
}

/** 업로드 문제 기록(서버 events에 남음). 실패해도 화면에는 영향 없음. */
function clientLog(event: "stall" | "error" | "done", file: File, extra: { sent?: number; seconds?: number; message?: string }) {
  fetch(`${api}/client-log`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event, fileType: file.type, fileSize: file.size, ...extra }),
    keepalive: true,
  }).catch(() => {});
}

async function uploadAudio(blob: Blob, seconds: number | null) {
  setError("upload-err", null);
  const maxSeconds = state.limits.maxSeconds;
  const maxAudioBytes = state.limits.maxAudioBytes;
  if (seconds !== null && seconds > maxSeconds + 1) {
    return setError("upload-err", `음성이 ${fmt(seconds)}이에요. ${Math.floor(maxSeconds / 60)}분 이내로 올려 주세요.`);
  }
  if (blob.size > maxAudioBytes) return setError("upload-err", "음성 파일이 너무 커요(최대 30MB).");
  uploading(true);
  const type = (blob.type || "audio/mp4").split(";")[0]!;
  const xhr = new XMLHttpRequest();
  xhr.open("PUT", `${api}/audio`);
  xhr.setRequestHeader("Content-Type", type);
  if (seconds !== null) xhr.setRequestHeader("X-Duration-Seconds", seconds.toFixed(1));
  xhr.upload.onprogress = (e) => e.lengthComputable && setBar(e.loaded / e.total, `올리는 중… ${Math.round((e.loaded / e.total) * 100)}%`);
  xhr.onload = () => {
    uploading(false);
    let body: { error?: string } = {};
    try {
      body = JSON.parse(xhr.responseText);
    } catch {}
    if (xhr.status >= 400) return setError("upload-err", body.error ?? "업로드에 실패했어요. 다시 시도해 주세요.");
    state = body as unknown as State;
    render();
  };
  xhr.onerror = () => {
    uploading(false);
    setError("upload-err", "업로드가 끊겼어요. 다시 시도해 주세요.");
  };
  xhr.send(blob);
}

let recorder: MediaRecorder | null = null;
async function startRecording() {
  setError("upload-err", null);
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    return setError("upload-err", "이 브라우저에서는 녹음이 안 돼요. 음성 파일을 올리거나 다른 브라우저(사파리·크롬)로 열어 주세요.");
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    return setError("upload-err", "마이크 사용을 허용해 주세요.");
  }
  const mime = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find((t) => MediaRecorder.isTypeSupported(t));
  recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  const started = Date.now();
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const timer = window.setInterval(() => {
    const sec = (Date.now() - started) / 1000;
    $("recTime").textContent = `${fmt(sec)} / ${fmt(state.limits.maxSeconds)}`;
    if (sec >= state.limits.maxSeconds) recorder?.stop();
  }, 250);
  recorder.onstop = () => {
    clearInterval(timer);
    stream.getTracks().forEach((t) => t.stop());
    show("recorder", false);
    show("choices", true);
    show("finish-box", true);
    const seconds = Math.min((Date.now() - started) / 1000, state.limits.maxSeconds);
    if (seconds < 1) return;
    uploadAudio(new Blob(chunks, { type: recorder?.mimeType || mime || "audio/mp4" }), seconds);
  };
  show("choices", false);
  show("recorder", true);
  show("finish-box", false);
  recorder.start(1000);
}

function wireUpload() {
  const videoFile = $("videoFile") as HTMLInputElement;
  const audioFile = $("audioFile") as HTMLInputElement;
  $("pickVideo").addEventListener("click", () => videoFile.click());
  $("pickAudio").addEventListener("click", (e) => {
    e.preventDefault();
    audioFile.click();
  });
  videoFile.addEventListener("change", () => {
    const f = videoFile.files?.[0];
    videoFile.value = "";
    if (f) uploadVideo(f);
  });
  audioFile.addEventListener("change", async () => {
    const f = audioFile.files?.[0];
    audioFile.value = "";
    if (f) uploadAudio(f, await durationOf(f, "audio"));
  });
  $("startRec").addEventListener("click", startRecording);
  $("stopRec").addEventListener("click", () => recorder?.stop());
  $("redo").addEventListener("click", () => {
    show("step-upload", true);
    $("step-upload").scrollIntoView({ behavior: "smooth" });
  });
}

// ---------------------------------------------------------------- 3단계·전체 상태

async function loadPreview() {
  const key = JSON.stringify(state.current);
  if (key === lastPreviewKey) return;
  lastPreviewKey = key;
  const box = $("preview");
  box.textContent = "";
  try {
    const res = await fetch(`${api}/preview`);
    if (!res.ok) return;
    const p = (await res.json()) as { kind: "video"; iframe: string } | { kind: "audio"; src: string };
    if (p.kind === "video") {
      const wrap = document.createElement("div");
      wrap.className = "player";
      const f = document.createElement("iframe");
      f.src = p.iframe;
      f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
      f.setAttribute("allowfullscreen", "");
      wrap.append(f);
      box.append(wrap);
    } else {
      const a = document.createElement("audio");
      a.controls = true;
      a.src = p.src;
      box.append(a);
    }
  } catch {}
}

// "완료": 할 일이 끝났다는 마무리 화면. 서버 상태는 바꾸지 않습니다(올린 순간 이미 등록됨).
const FLOW = ["locked", "step-details", "step-upload", "step-done"];
let finished = false;
let flowShown: string[] = []; // 완료 전에 보이던 단계(돌아올 때 그대로 되살림)
$("finish").addEventListener("click", () => {
  if (localBusy()) return; // 다시 올리는 중·녹음 중에는 닫으면 안 됩니다
  finished = true;
  flowShown = FLOW.filter((id) => !$(id).classList.contains("hidden"));
  FLOW.forEach((id) => show(id, false));
  show("step-finished", true);
  window.scrollTo(0, 0);
});
$("backToEdit").addEventListener("click", (e) => {
  e.preventDefault();
  finished = false;
  show("step-finished", false);
  flowShown.forEach((id) => show(id, true));
  render();
});

/** 이 브라우저에서 마지막으로 영상 전송을 끝낸 시각(직후 잠깐은 서버가 아직 '올리는 중'으로 볼 수 있음) */
let uploadedAt = 0;

/**
 * 서버에 '올리는 중'으로 남은 영상이 있는데 이 브라우저는 올리고 있지 않으면, 앞서 올리다 멈춘 것입니다
 * (창을 닫음, 전송 실패 등). 이때 "처리 중"·"완료"를 보여 주면 올린 것처럼 보이므로, 다시 올릴 수 있게 합니다.
 * 새 업로드를 시작하면 서버가 멈춘 것을 실패로 정리합니다.
 */
function stalledUpload(s: State): boolean {
  return !!s.pending && s.pending.status === "uploading" && !localBusy() && Date.now() - uploadedAt > 120_000;
}

function render() {
  // 이 브라우저에서 올리거나 녹음하는 중에는 화면을 바꾸지 않습니다(멈춘 업로드를 다시 올리는 중에 5초 갱신이
  // '처리 중' 화면으로 덮어 진행률·"녹음 끝내기"를 가리지 않도록). 끝나면 다시 그립니다.
  if (localBusy()) {
    clearTimeout(pollTimer);
    pollTimer = window.setTimeout(refresh, 5000);
    return;
  }
  const s0 = state;
  const stalled = stalledUpload(s0);
  const s = stalled ? { ...s0, pending: null } : s0;
  show("stalled-note", stalled && !s.current);
  if (s.locked) {
    $("locked-text").textContent = s.locked;
    show("locked", true);
    show("step-details", false);
    show("step-upload", false);
    show("redo-box", false);
  } else {
    fillDetails(s);
  }
  const canUpload = !s.locked && s.consented;
  const processing = s.pending && !s.current;
  show("step-upload", canUpload && !s.current && !s.pending);
  show("step-done", !!s.current || !!s.pending);
  show("processing", !!processing || (!!s.pending && s.pending.kind === "video"));
  show("done-msg", !!s.current && !s.pending);
  show("redo-box", canUpload && !!s.current && !s.pending);
  show("download-box", !!s.current);
  if (s.current) loadPreview();
  if (finished && !s.current && !s.pending) {
    // 완료 뒤 영상 처리가 실패해 등록된 메시지가 없어졌으면 마무리 화면을 걷고 다시 올리기 화면을 보여 줍니다.
    finished = false;
    show("step-finished", false);
  } else if (finished) FLOW.forEach((id) => show(id, false)); // 마무리 화면에서는 새로고침 결과가 화면을 덮지 않게
  clearTimeout(pollTimer);
  if (s0.pending) pollTimer = window.setTimeout(refresh, 5000);
}

// 보낸 분도 보관 기간이 끝나기 전에 직접 저장할 수 있습니다(삭제 안내 문자의 링크가 이 화면으로 옵니다).
let dlTries = 0;
async function download() {
  const btn = $("download") as HTMLButtonElement;
  btn.disabled = true;
  try {
    const res = await fetch(`${api}/download`);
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

async function refresh() {
  try {
    state = await call("");
    render();
  } catch (err) {
    setError("upload-err", (err as Error).message);
  }
}

wireDetails();
wireUpload();
refresh();
