-- 카페24 앱 연결(OAuth)과 안내 문자 발송 기록
-- 토큰은 DATA_KEY로 암호화해 저장합니다. 쇼핑몰 1곳만 연결하므로 행은 1개(id=1)입니다.
CREATE TABLE cafe24_auth (
  id                 INTEGER PRIMARY KEY CHECK (id = 1),
  mall_id            TEXT NOT NULL,
  access_token_enc   TEXT NOT NULL,
  access_expires_at  INTEGER NOT NULL,
  refresh_token_enc  TEXT NOT NULL,
  refresh_expires_at INTEGER NOT NULL,
  scopes             TEXT,
  -- 토큰 갱신 중 표시(갱신하면 이전 refresh token이 무효가 되므로 동시에 한 곳만 갱신)
  lease_until        INTEGER,
  connected_by       TEXT NOT NULL,
  updated_at         INTEGER NOT NULL
);

-- 연결 시작 때 만든 state(위조 요청 방지), 10분 안에 한 번만 사용
CREATE TABLE oauth_states (
  state       TEXT PRIMARY KEY,
  staff       TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

ALTER TABLE messages ADD COLUMN first_view_notice_sent_at INTEGER;
ALTER TABLE messages ADD COLUMN upload_reminder_sent_at INTEGER;
