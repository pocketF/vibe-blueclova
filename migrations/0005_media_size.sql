-- 영상의 가로·세로 크기(재생 칸 모양을 영상에 맞추기 위함). 모르면 NULL.
ALTER TABLE media ADD COLUMN width INTEGER;
ALTER TABLE media ADD COLUMN height INTEGER;
