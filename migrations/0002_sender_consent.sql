-- 보내는 분 동의 기록: 어느 문구 버전에 언제 동의했는지
ALTER TABLE messages ADD COLUMN consent_version TEXT;
ALTER TABLE messages ADD COLUMN consented_at INTEGER;
CREATE INDEX media_pending ON media(message_id, status) WHERE status IN ('uploading', 'processing');
