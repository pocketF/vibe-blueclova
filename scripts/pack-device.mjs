#!/usr/bin/env node
/**
 * 관리 화면 로그인 없이 매장 PC에서 회사폰 등록 링크를 만들고, 목록을 보고, 취소합니다.
 * wrangler 로그인이 된 PC에서만 동작합니다(D1에 직접 씀).
 *
 *   node scripts/pack-device.mjs new "포장대 폰" --env staging
 *   node scripts/pack-device.mjs list --env staging
 *   node scripts/pack-device.mjs revoke <id> --env staging
 *
 * 실제 서비스는 --env prod 를 꼭 적어야 합니다(실수 방지). 링크 코드는 화면에만 나오고, D1에는 해시만 저장됩니다.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID, webcrypto } from "node:crypto";

const args = process.argv.slice(2);
const envIdx = args.indexOf("--env");
const env = envIdx >= 0 ? args.splice(envIdx, 2)[1] : "";
if (env !== "staging" && env !== "prod") {
  console.log("--env staging 또는 --env prod 를 적어 주세요.");
  process.exit(1);
}
const [cmd, arg] = args;
const target = env === "staging"
  ? { db: "blueclova-message-staging", flags: ["--env", "staging"], base: "https://test-msg.blueclova.com" }
  : { db: "blueclova-message", flags: ["--env="], base: "https://msg.blueclova.com" };

const sha = (v) => createHash("sha256").update(v).digest("hex");
const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
// Windows는 npx가 .cmd라 셸을 거쳐야 하고, 셸은 공백에서 인자를 쪼갭니다. 그래서 SQL을 큰따옴표로 감쌉니다.
// SQL에는 큰따옴표·셸 특수문자가 들어가지 않게 합니다(이름은 아래에서 걸러 냄, id는 형식 검사).
function d1(sql) {
  if (/["%^&|<>!]/.test(sql)) throw new Error("SQL에 쓸 수 없는 문자가 있어요.");
  const win = process.platform === "win32";
  const out = execFileSync("npx", ["wrangler", "d1", "execute", target.db, "--remote", ...target.flags, "--json", "--command", win ? `"${sql}"` : sql], {
    encoding: "utf8",
    shell: win,
    stdio: ["ignore", "pipe", "inherit"],
  });
  return JSON.parse(out.slice(out.indexOf("[")))[0]?.results ?? [];
}

if (cmd === "new") {
  const name = (arg ?? "회사폰").replace(/[\u0000-\u001f"%^&|<>!']/g, "").trim().slice(0, 30) || "회사폰";
  // 저장소 규칙: 토큰·코드는 getRandomValues로만 만듭니다(src/lib/random.ts와 같은 128비트 base64url).
  const code = Buffer.from(webcrypto.getRandomValues(new Uint8Array(16))).toString("base64url");
  const now = Date.now();
  d1(
    `INSERT INTO pack_devices (id, name, join_hash, join_expires_at, created_by, created_at) VALUES (${q(randomUUID())}, ${q(name)}, ${q(sha(code))}, ${now + 7 * 864e5}, 'script', ${now})`,
  );
  console.log(`${name} 등록 링크 (7일, 한 번만): ${target.base}/pack/join/${code}`);
} else if (cmd === "list") {
  for (const r of d1(`SELECT id, name, join_hash IS NOT NULL AS pending, joined_at, last_seen_at, revoked_at FROM pack_devices ORDER BY created_at DESC LIMIT 50`)) {
    const st = r.revoked_at ? "취소됨" : r.pending ? "링크 대기" : "사용 중";
    console.log(`${r.id}  ${r.name}  ${st}  마지막 사용 ${r.last_seen_at ? new Date(r.last_seen_at).toISOString() : "-"}`);
  }
} else if (cmd === "revoke" && /^[0-9a-f-]{36}$/i.test(arg ?? "")) {
  d1(`UPDATE pack_devices SET revoked_at = ${Date.now()}, join_hash = NULL WHERE id = ${q(arg)} AND revoked_at IS NULL`);
  console.log("취소했어요:", arg);
} else {
  console.log('사용법: node scripts/pack-device.mjs new "이름" | list | revoke <id>  --env staging|prod');
  process.exit(1);
}
