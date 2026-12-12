-- blueclova 영상·음성 메시지: 초기 스키마
-- 시각은 모두 Unix 밀리초(INTEGER), 날짜(출고일)는 한국 날짜 'YYYY-MM-DD' 문자열입니다.
-- 원칙: QR 카드는 "주문"에 연결되고, 영상·음성은 업로드 때 그 주문의 메시지에 붙습니다.

-- 영상카드 옵션이 붙은 주문 (카페24 주문 1건 = 1행)
CREATE TABLE orders (
  id              TEXT PRIMARY KEY,
  order_no        TEXT NOT NULL UNIQUE,        -- 카페24 주문번호
  buyer_name      TEXT,
  buyer_phone_enc TEXT,                        -- 구매자 휴대폰(AES-GCM 암호문), 평문 저장 금지
  recipient_name  TEXT NOT NULL,               -- 받는 분 이름(포장 화면 목록용)
  tracking_no     TEXT UNIQUE,                 -- 송장번호(포장 스캔으로 주문을 찾는 키)
  ship_date       TEXT,                        -- 출고 예정일 'YYYY-MM-DD'
  shipped_at      INTEGER,                     -- 카드 연결(포장) 시각 = 보관기간 기준 시각
  created_at      INTEGER NOT NULL,
  created_by      TEXT NOT NULL
);
CREATE INDEX orders_ship_date ON orders(ship_date);

-- 주문 1건당 메시지 1개. 업로드 전에도 행이 먼저 있습니다("메시지 자리").
CREATE TABLE messages (
  id                      TEXT PRIMARY KEY,
  order_id                TEXT NOT NULL UNIQUE REFERENCES orders(id),
  upload_token_hash       TEXT NOT NULL UNIQUE, -- 보내는 분 링크 토큰의 SHA-256, 원문은 저장하지 않음
  status                  TEXT NOT NULL DEFAULT 'awaiting_upload'
                          CHECK (status IN ('awaiting_upload','processing','ready','hidden','expired')),
  sender_name             TEXT,
  recipient_label         TEXT,                 -- 영상 화면에 보일 받는 분 호칭
  text                    TEXT,                 -- 한 줄 메시지
  pin_hash                TEXT,                 -- 선택 PIN(PBKDF2). NULL이면 잠금 없음
  pin_failures            INTEGER NOT NULL DEFAULT 0,
  pin_locked_until        INTEGER,
  current_media_id        TEXT,
  confirmed_at            INTEGER,
  first_viewed_at         INTEGER,
  delete_at               INTEGER,              -- 예정 삭제 시각(보관 정책으로 계산)
  deletion_notice_sent_at INTEGER,
  deleted_at              INTEGER,
  created_at              INTEGER NOT NULL,
  updated_at              INTEGER NOT NULL,
  -- 현재 미디어는 반드시 이 메시지 소유여야 합니다(다른 주문 영상 연결 방지).
  FOREIGN KEY (current_media_id, id) REFERENCES media(id, message_id)
);
CREATE INDEX messages_delete_at ON messages(delete_at) WHERE deleted_at IS NULL;

-- 올린 파일. 다시 올리면 새 행이 생기고 messages.current_media_id가 바뀝니다.
CREATE TABLE media (
  id          TEXT PRIMARY KEY,
  message_id  TEXT NOT NULL REFERENCES messages(id),
  kind        TEXT NOT NULL CHECK (kind IN ('video','audio')),
  stream_uid  TEXT UNIQUE,                     -- 영상: Cloudflare Stream UID
  r2_key      TEXT UNIQUE,                     -- 음성: R2 객체 키
  duration_s  REAL,
  size_bytes  INTEGER,
  status      TEXT NOT NULL DEFAULT 'uploading'
              CHECK (status IN ('uploading','processing','ready','failed','deleted')),
  created_at  INTEGER NOT NULL,
  ready_at    INTEGER,
  deleted_at  INTEGER,
  UNIQUE (id, message_id),
  CHECK ((kind = 'video' AND stream_uid IS NOT NULL AND r2_key IS NULL)
      OR (kind = 'audio' AND r2_key IS NOT NULL AND stream_uid IS NULL))
);
CREATE INDEX media_message ON media(message_id);

-- QR 스티커 발급 묶음 (라벨 프린터로 한 번에 뽑는 단위)
CREATE TABLE card_batches (
  id          TEXT PRIMARY KEY,
  quantity    INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 2000),
  note        TEXT,
  created_at  INTEGER NOT NULL,
  created_by  TEXT NOT NULL
);

-- QR 스티커(카드) 1장 = 1행
CREATE TABLE cards (
  id          TEXT PRIMARY KEY,
  batch_id    TEXT NOT NULL REFERENCES card_batches(id),
  qr_token    TEXT NOT NULL UNIQUE,            -- QR 주소에 들어가는 22자 난수
  short_code  TEXT NOT NULL UNIQUE,            -- 스티커에 사람이 읽게 찍는 코드(직원 수동 입력용)
  status      TEXT NOT NULL DEFAULT 'unused' CHECK (status IN ('unused','linked','void')),
  order_id    TEXT REFERENCES orders(id),
  linked_at   INTEGER,
  linked_by   TEXT,
  voided_at   INTEGER,
  created_at  INTEGER NOT NULL,
  -- 미사용은 주문 없음, 연결은 주문 필수, 폐기는 둘 다 허용(인쇄 불량·분실 카드 폐기)
  CHECK ((status = 'unused' AND order_id IS NULL)
      OR (status = 'linked' AND order_id IS NOT NULL)
      OR status = 'void')
);
CREATE INDEX cards_batch ON cards(batch_id);
-- 한 주문에는 살아 있는 카드가 1장만 (카드 교체 시 이전 카드는 void)
CREATE UNIQUE INDEX cards_one_live_per_order ON cards(order_id) WHERE status = 'linked';

-- 감사 로그: 업로드, 재생, PIN 실패, 카드 연결·교체, 관리자 조회 등
CREATE TABLE events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  type        TEXT NOT NULL,
  order_id    TEXT,
  message_id  TEXT,
  card_id     TEXT,
  actor       TEXT,                            -- 직원 이메일 또는 'sender' / 'recipient' / 'system'
  ip_hash     TEXT,
  detail      TEXT,                            -- JSON
  created_at  INTEGER NOT NULL
);
CREATE INDEX events_order ON events(order_id, created_at);
