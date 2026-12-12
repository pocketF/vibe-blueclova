-- 고정 링크(/start)에서 주문번호+휴대폰 번호 확인 시도 횟수 제한
-- key: 'o:<주문번호>' 또는 'ip:<IP 해시>'
CREATE TABLE verify_attempts (
  key           TEXT PRIMARY KEY,
  failures      INTEGER NOT NULL,
  window_start  INTEGER NOT NULL,
  locked_until  INTEGER
);
