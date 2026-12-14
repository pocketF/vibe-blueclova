-- 회사폰 등록: 관리자가 만든 한 번짜리 링크를 폰에서 열어 "등록"을 누르면 그 폰에 포장 화면 전용 쿠키를 줍니다.
-- 링크 코드와 쿠키 토큰은 해시만 저장합니다.
CREATE TABLE pack_devices (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  join_hash        TEXT UNIQUE,      -- 등록 링크 코드 해시. 쓰고 나면 NULL
  join_expires_at  INTEGER,
  token_hash       TEXT UNIQUE,      -- 등록된 폰의 쿠키 토큰 해시
  created_by       TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  joined_at        INTEGER,
  last_seen_at     INTEGER,
  revoked_at       INTEGER
);
