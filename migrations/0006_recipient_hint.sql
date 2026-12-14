-- 포장 화면에서 송장과 눈으로 맞추기 위한 받는 분 단서. 송장처럼 가린 모양만 저장합니다
-- (예: "010-7280 · 수지구 죽전동 206동"). 전화 뒷자리·전체 주소는 저장하지 않습니다.
ALTER TABLE orders ADD COLUMN recipient_hint TEXT;
