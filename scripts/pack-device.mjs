#!/usr/bin/env node
/**
 * 관리 화면 로그인 없이 매장 PC에서 회사폰 등록 링크를 만들고, 목록을 보고, 취소합니다.
 * wrangler 로그인이 된 PC에서만 동작합니다(D1에 직접 씀).
 *
 *   node scripts/pack-device.mjs new "포장대 폰" --env staging
 *   node scripts/pack-device.mjs list --env staging
 *   node scripts/pack-device.mjs revoke <id> --env staging
 *
 * --env 생략 = 실제 서비스(prod). 링크 코드는 화면에만 나오고, D1에는 해시만 저장됩니다.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID, webcrypto } from "node:crypto";

const args = process.argv.slice(2);
const envIdx = args.indexOf("--env");
const env = envIdx >= 0 ? args.splice(envIdx, 2)[1] : "";
const [cmd, arg] = args;
const target = env === "staging"
  ? { db: "blueclova-message-staging", flags: ["--env", "staging"], base: "https://test-msg.blueclova.com" }
  : { db: "blueclova-message", flags: ["--env="], base: "https://msg.blueclova.com" };

const sha = (v) => createHash("sha256").update(v).digest("hex");
const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
function d1(sql) {
  const out = execFileSync("npx", ["wrangler", "d1", "execute", target.db, "--remote", ...target.flags, "--json", "--command", sql], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  return JSON.parse(out)[0]?.results ?? [];
}

if (cmd === "new") {
  const name = (arg ?? "회사폰").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 30) || "회사폰";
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
} else if (cmd === "revoke" && arg) {
  d1(`UPDATE pack_devices SET revoked_at = ${Date.now()}, join_hash = NULL WHERE id = ${q(arg)} AND revoked_at IS NULL`);
  console.log("취소했어요:", arg);
} else {
  console.log('사용법: node scripts/pack-device.mjs new "이름" | list | revoke <id>  [--env staging]');
  process.exit(1);
}
