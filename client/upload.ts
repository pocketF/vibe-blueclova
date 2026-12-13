/**
 * 보내는 분 업로드 화면 스크립트. esbuild로 public/assets/upload.js에 묶습니다.
 * 영상: tus(이어 올리기) → Cloudflare Stream으로 직접. 음성: Worker → R2.
 */
import * as tus from "tus-js-client";
import { videoPlayer } from "./player";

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
  show("extraPicks", !on);
  if (on) show("pickVideoFiles", false); // 올리는 동안에는 다른 영상을 못 고르게
  if (on) {
    show("stalled-note", false);
    setBar(0, "올리는 중…");
  }
}

function setBar(ratio: number, text: string) {
  $("barFill").style.width = `${Math.round(ratio * 100)}%`;
  $("progressText").textContent = text;
}

/**
 * 고른 파일을 바로 브라우저 안의 사본(Blob)으로 옮깁니다(4MB씩, 실패하면 다시 읽기).
 * 안드로이드 크롬은 앨범·내 파일에서 고른 파일을 원본 앱(content://)에 대한 참조로만 들고 있어서,
 * 시간이 지나면(올리는 도중) 읽기 권한이 사라져 NotReadableError가 납니다(12-13: 앞부분은 읽혔는데
 * 20초 뒤 첫 조각에서 실패). 고른 직후에 다 읽어 두면 이후 업로드는 사본만 씁니다.
 */
const COPY_LIMIT = 1024 * 1024 * 1024; // 1GB보다 크면 사본을 만들지 않고 원본으로 올림
async function copyFile(file: File, onProgress: (pct: number) => void): Promise<File | string> {
  if (file.size > COPY_LIMIT) return file;
  const step = 4 * 1024 * 1024;
  const parts: Blob[] = [];
  for (let start = 0; start < file.size; start += step) {
    const bytes = await readBytes(file, start, Math.min(file.size, start + step), 20_000);
    if (typeof bytes === "string") return bytes;
    parts.push(new Blob([bytes as BlobPart]));
    onProgress(Math.min(100, Math.round(((start + step) / file.size) * 100)));
  }
  return new File(parts, file.name, { type: file.type, lastModified: file.lastModified });
}

async function uploadVideo(picked: File) {
  setError("upload-err", null);
  show("pickVideoFiles", false);
  uploading(true);
  const started = Date.now();
  setBar(0, "영상 준비 중…");
  const copied = await copyFile(picked, (p) => setBar(0, `영상 준비 중… ${p}%`));
  if (typeof copied === "string") {
    uploading(false);
    clientLog("error", picked, { sent: 0, seconds: (Date.now() - started) / 1000, message: `read ${copied} via=${lastPicker}` });
    show("pickVideoFiles", true);
    return setError("upload-err", "이 휴대폰에서는 앨범의 이 영상을 읽지 못했어요. 아래 '내 파일에서 영상 고르기'로 같은 영상을 다시 골라 주세요(보통 '내 파일' → 동영상 또는 DCIM 폴더). 안 되면 '영상 촬영하기'로 바로 찍어 올려 주세요.");
  }
  const file = copied;
  const dur = await durationOf(file, "video");
  const maxSeconds = state.limits.maxSeconds;
  const maxVideoBytes = state.limits.maxVideoBytes;
  if (dur !== null && dur > maxSeconds + 1) {
    uploading(false);
    return setError("upload-err", `영상이 ${fmt(dur)}이에요. ${Math.floor(maxSeconds / 60)}분 이내로 잘라서 올려 주세요.`);
  }
  if (file.size > maxVideoBytes) {
    uploading(false);
    return setError("upload-err", "파일이 너무 커요(최대 2GB). 화질을 낮춰 다시 찍어 주세요.");
  }
  setBar(0, "올리는 중…");
  let sentBytes = 0;
  const lock = await keepScreenOn();
  // 0%에서 오래 멈추면(휴대폰이 파일을 준비하는 중이거나 전송이 막힘) 안내를 바꾸고, 원인을 알 수 있게 기록을 남깁니다.
  let stallLogged = false;
  const watch = setInterval(() => {
    const secs = (Date.now() - started) / 1000;
    if (sentBytes === 0 && secs >= 15) {
      setBar(0, "올리는 중… 0% · 연결을 기다리고 있어요. 화면을 켜 둔 채 잠시 기다려 주세요.");
    }
    if (sentBytes === 0 && secs >= 45 && !stallLogged) {
      stallLogged = true;
      clientLog("stall", file, { sent: 0, seconds: secs });
    }
  }, 3000);
  const finish = () => {
    clearInterval(watch);
    lock?.release().catch(() => {});
  };
  const onProgress = (sent: number, total: number) => {
    sentBytes = sent;
    setBar(sent / total, `올리는 중… ${Math.round((sent / total) * 100)}%`);
  };

  // 같은 파일을 다시 고르면 이어 올리도록 업로드 자리를 기억합니다(약 5시간; Stream 업로드 자리는 6시간 유효).
  const resumeKey = `vu:${token.slice(-16)}:${file.name}:${file.size}:${file.lastModified}`;
  let slot: Slot | null = null;
  try {
    const saved = JSON.parse(store.get(resumeKey) ?? "null") as Slot | null;
    if (saved && Date.now() - saved.at < 5 * 3600_000) slot = saved;
  } catch {}

  let result: Attempt = { ok: false, sent: 0, status: 0, message: "" };
  for (let round = 0; round < 2; round++) {
    const resumed = !!slot;
    if (!slot) {
      const made = await createSlot(file);
      if ("error" in made) {
        result = { ok: false, sent: 0, status: made.status, message: made.error, userMessage: made.error };
        break;
      }
      slot = made;
      store.set(resumeKey, JSON.stringify(slot));
    }
    // 앞서 직접 연결이 안 됐던 휴대폰은 처음부터 예비 경로로 보냅니다.
    const preferProxy = !!slot.proxy && store.get(VIA_KEY) === "proxy";
    result = await runTus(file, preferProxy ? slot.proxy! : slot.direct, onProgress, preferProxy || !slot.proxy ? 0 : DIRECT_STALL_MS);
    if (!result.ok && !preferProxy && slot.proxy && result.sent === 0 && sentBytes === 0) {
      // 휴대폰 → Stream 직접 연결이 안 됨(일부 와이파이 등): 우리 서버를 거쳐 같은 업로드 자리로 다시 보냅니다.
      clientLog("retry", file, { sent: 0, seconds: (Date.now() - started) / 1000, message: `direct ${result.status} ${result.message}` });
      store.set(VIA_KEY, "proxy");
      setBar(0, "올리는 중… 0% · 다른 길로 다시 보내고 있어요.");
      result = await runTus(file, slot.proxy, onProgress, 0);
    }
    // 기억해 둔 업로드 자리가 이미 끝났거나 바뀌었으면 새로 만들어 한 번 더 합니다.
    if (!result.ok && resumed && (result.status === 404 || result.status === 410 || result.status === 403)) {
      store.remove(resumeKey);
      slot = null;
      continue;
    }
    break;
  }

  finish();
  if (result.ok) {
    uploadedAt = Date.now();
    redoMode = false;
    store.remove(resumeKey);
    if (stallLogged) clientLog("done", file, { sent: file.size, seconds: (Date.now() - started) / 1000 });
    uploading(false);
    refresh();
    return;
  }
  uploading(false);
  // 오류 문구에는 업로드 주소(토큰)가 들어 있을 수 있으므로 주소는 지우고 보냅니다(서버도 한 번 더 지움).
  clientLog("error", file, {
    sent: sentBytes,
    seconds: (Date.now() - started) / 1000,
    message: `${result.status} ${result.message}`.replace(/https?:\/\/\S+/g, "[주소]").replace(/\/api\/u\/\S+/g, "[주소]"),
  });
  setError("upload-err", result.userMessage ?? "업로드가 끊겼어요. 같은 파일을 다시 고르면 이어서 올라가요.");
}

const VIA_KEY = "vu:via";

/** localStorage를 쓸 수 없는 브라우저(개인정보 보호 설정 등)에서도 업로드가 멈추지 않게 감쌉니다. */
const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {}
  },
  remove(key: string) {
    try {
      localStorage.removeItem(key);
    } catch {}
  },
};
/** 직접 보내기에서 이 시간 동안 한 바이트도 못 보내면 예비 경로로 바꿉니다. */
const DIRECT_STALL_MS = 20_000;

interface Slot {
  direct: string;
  proxy: string | null;
  at: number;
}
type Attempt = { ok: true } | { ok: false; sent: number; status: number; message: string; userMessage?: string };

/** 파일의 [start, end) 구간을 읽습니다. 실패하거나 시간이 지나면 이유 문자열을 돌려줍니다. */
/** 읽기가 잠깐 거부될 때(안드로이드 원본 앱이 아직 파일을 내주는 중 등) 0.25·0.5·1초 쉬고 다시 읽습니다. */
async function readBytes(file: Blob, start: number, end: number, timeoutMs: number): Promise<Uint8Array | string> {
  let r = await readOnce(file, start, end, timeoutMs);
  for (const wait of [250, 500, 1000]) {
    if (typeof r !== "string" || r === "timeout") return r;
    await new Promise((ok) => setTimeout(ok, wait));
    r = await readOnce(file, start, end, timeoutMs);
  }
  return r;
}

async function readOnce(file: Blob, start: number, end: number, timeoutMs: number): Promise<Uint8Array | string> {
  let timer: number | undefined;
  try {
    const timeout = new Promise<string>((resolve) => {
      timer = window.setTimeout(() => resolve("timeout"), timeoutMs);
    });
    const read = file
      .slice(start, end)
      .arrayBuffer()
      .then((b) => new Uint8Array(b));
    return await Promise.race([read, timeout]);
  } catch (err) {
    return `${(err as Error)?.name ?? "Error"}: ${(err as Error)?.message ?? err}`;
  } finally {
    clearTimeout(timer);
  }
}

/** tus용 파일 읽기: 조각마다 실제 바이트를 읽어 넘깁니다. */
const memoryChunkReader = {
  async openFile(input: Blob) {
    return {
      size: input.size,
      async slice(start: number, end: number) {
        const last = Math.min(end, input.size);
        const bytes = await readBytes(input, start, last, 60_000);
        if (typeof bytes === "string") throw new Error(`파일 읽기 실패(${bytes})`);
        // tus는 조각 크기를 value.size로 봅니다. 읽은 바이트로 메모리 Blob을 만들어 넘깁니다(파일 참조가 아님).
        return { value: new Blob([bytes as BlobPart]), done: last >= input.size };
      },
      close() {},
    };
  },
};

/** 업로드 자리 만들기(서버가 Stream에 만들고, 직접 주소와 예비 경로 주소를 돌려줌). */
async function createSlot(file: File): Promise<Slot | { error: string; status: number }> {
  let res: Response;
  try {
    res = await fetch(`${api}/tus`, {
      method: "POST",
      headers: { "Tus-Resumable": "1.0.0", "Upload-Length": String(file.size), "Upload-Metadata": `filetype ${btoa(file.type || "video/mp4")}` },
    });
  } catch {
    return { error: "인터넷 연결을 확인하고 다시 시도해 주세요.", status: 0 };
  }
  const direct = res.headers.get("Location");
  if (!res.ok || !direct) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return { error: body.error ?? "업로드를 시작하지 못했어요. 다시 시도해 주세요.", status: res.status };
  }
  const proxy = res.headers.get("X-Proxy-Location");
  return { direct, proxy: proxy ? new URL(proxy, location.origin).href : null, at: Date.now() };
}

/** tus로 한 번 보내기. stallMs가 있으면 그 시간 동안 0바이트일 때 멈추고 실패로 돌려줍니다. */
function runTus(file: File, uploadUrl: string, onProgress: (sent: number, total: number) => void, stallMs: number): Promise<Attempt> {
  return new Promise<Attempt>((resolve) => {
    let sent = 0;
    let done = false;
    const end = (a: Attempt) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(a);
    };
    const upload = new tus.Upload(file, {
      uploadUrl,
      // 휴대폰 망에서 끊겨도 처음부터 다시 보내지 않고 진행률도 자주 오르도록 10MB씩(Stream: 5MB 이상, 256KiB 배수).
      chunkSize: 10 * 1024 * 1024,
      retryDelays: [0, 2000, 5000, 10000, 20000, 30000],
      metadata: { filetype: file.type || "video/mp4" },
      storeFingerprintForResuming: false,
      // 조각을 먼저 메모리로 읽어서 보냅니다(파일 참조를 그대로 보내면 일부 안드로이드에서 0바이트로 끊김).
      fileReader: memoryChunkReader,
      onProgress: (s, total) => {
        sent = s;
        onProgress(s, total);
      },
      onError: (err) => {
        const res = (err as tus.DetailedError).originalResponse;
        let userMessage: string | undefined;
        try {
          const body = res?.getBody?.();
          if (body) userMessage = JSON.parse(body).error;
        } catch {}
        end({ ok: false, sent, status: res?.getStatus?.() ?? 0, message: String((err as Error)?.message ?? err), userMessage });
      },
      onSuccess: () => end({ ok: true }),
    });
    const timer = stallMs
      ? setTimeout(() => {
          if (sent > 0) return;
          upload.abort(false).catch(() => {});
          end({ ok: false, sent: 0, status: 0, message: "direct stall" });
        }, stallMs)
      : undefined;
    upload.start();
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
function clientLog(event: "stall" | "error" | "done" | "retry", file: File, extra: { sent?: number; seconds?: number; message?: string }) {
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
    redoMode = false;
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
  show("pickVideoFiles", false); // 녹음 중에는 영상 선택 버튼도 숨김
  show("recorder", true);
  show("finish-box", false);
  recorder.start(1000);
}

/**
 * 파일 선택 창을 엽니다. 같은 파일을 다시 고를 수 있게 값은 "열기 직전에" 비웁니다.
 * 고른 직후에 비우면 안 됩니다: 안드로이드 크롬은 앨범·내 파일에서 고른 파일을 원본(content://)에 대한
 * 참조로만 들고 있어서, 입력 값을 비우면 그 참조의 읽기 권한이 사라져 NotReadableError가 납니다
 * (카메라로 찍은 파일은 크롬이 직접 가진 파일이라 괜찮았음). 2026-12-13 안드로이드 10 확인.
 */
let lastPicker = "";
function openPicker(input: HTMLInputElement) {
  lastPicker = input.id;
  input.value = "";
  input.click();
}

function wireUpload() {
  const videoFile = $("videoFile") as HTMLInputElement;
  const audioFile = $("audioFile") as HTMLInputElement;
  // 안드로이드 크롬은 accept="video/*"이면 자체 사진 선택 창을 여는데, 거기서 고른 앨범 영상은
  // 읽기가 막힐 때가 있습니다(12-13, 안드로이드 10). 종류 제한 없는 선택 창(내 파일 등)에서는 잘 읽혀서,
  // 안드로이드에서는 "앨범 영상"이 처음부터 그 창을 엽니다. 아이폰은 그대로(사진 보관함).
  const isAndroid = /Android/i.test(navigator.userAgent);
  $("pickVideo").addEventListener("click", () => openPicker(isAndroid ? (document.getElementById("videoAnyFile") as HTMLInputElement) : videoFile));
  const videoCapture = $("videoCapture") as HTMLInputElement;
  $("captureVideo").addEventListener("click", () => openPicker(videoCapture));
  videoCapture.addEventListener("change", () => {
    const f = videoCapture.files?.[0];
    if (f) uploadVideo(f);
  });
  $("pickAudio").addEventListener("click", (e) => {
    e.preventDefault();
    openPicker(audioFile);
  });
  videoFile.addEventListener("change", () => {
    const f = videoFile.files?.[0];
    if (f) uploadVideo(f);
  });
  const videoAnyFile = $("videoAnyFile") as HTMLInputElement;
  $("pickVideoFiles").addEventListener("click", () => openPicker(videoAnyFile));
  videoAnyFile.addEventListener("change", () => {
    const f = videoAnyFile.files?.[0];
    if (!f) return;
    // 종류를 묻지 않는 선택 창이라 영상이 아닌 파일도 고를 수 있습니다.
    if (!f.type.startsWith("video/") && !/\.(mp4|mov|m4v|3gp|webm|mkv)$/i.test(f.name)) {
      return setError("upload-err", "영상 파일이 아니에요. 동영상을 골라 주세요.");
    }
    uploadVideo(f);
  });
  audioFile.addEventListener("change", async () => {
    const f = audioFile.files?.[0];
    if (f) uploadAudio(f, await durationOf(f, "audio"));
  });
  $("startRec").addEventListener("click", startRecording);
  $("stopRec").addEventListener("click", () => recorder?.stop());
  $("redo").addEventListener("click", () => {
    // 다시 올리기: 다음에 화면을 다시 그려도 올리기 칸이 열려 있게 표시해 둡니다(새 파일이 올라가면 해제).
    redoMode = true;
    render();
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
    const p = (await res.json()) as { kind: "video"; iframe: string; width?: number | null; height?: number | null } | { kind: "audio"; src: string };
    if (p.kind === "video") {
      box.append(videoPlayer(p.iframe, p.width, p.height, "미리보기"));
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
/** "다시 올리기"를 눌러 올리기 칸을 연 상태(이미 올린 메시지가 있어도 열어 둠). */
let redoMode = false;
let redoFrom: string | null = null;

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
  // 새 파일이 준비되면(현재 메시지가 바뀌면) 다시 올리기 상태를 끝냅니다.
  const curKey = JSON.stringify(s.current);
  if (redoMode && redoFrom !== null && curKey !== redoFrom) redoMode = false;
  if (!redoMode) redoFrom = curKey;
  show("step-upload", canUpload && (!s.current || redoMode) && !s.pending);
  show("step-done", !!s.current || !!s.pending);
  show("processing", !!processing || (!!s.pending && s.pending.kind === "video"));
  show("done-msg", !!s.current && !s.pending);
  show("redo-box", canUpload && !!s.current && !s.pending && !redoMode);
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
