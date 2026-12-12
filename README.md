# blueclova 영상·음성 메시지

꽃 선물에 영상·음성 메시지를 담는 유료 옵션입니다. 보내는 분이 링크로 영상이나 음성을 올리면,
받는 분은 꽃과 함께 온 카드의 QR을 찍어 앱 설치나 로그인 없이 바로 재생합니다.

기획 문서(PRD): https://claude.ai/artifact/LtjdTD3uMLASNQNkVgnjEe
예전 목업은 [`legacy/`](legacy/)에 보관되어 있습니다(사용 안 함).

## 1단계 진행 상황

| PR | 내용 | 상태 |
| --- | --- | --- |
| 1 | 기반: Worker·DB 구조, 코드 생성, 암호화, 관리자 로그인, 보관기간 계산 | 완료 |
| 2 | 매장 관리: 주문 등록(엑셀 붙여넣기), 송장번호 입력, QR 스티커 일괄 발급·라벨 파일 | 완료 |
| 3 | 보내는 분 업로드: 영상·음성, 미리보기, 동의, 선택 PIN (+스티커 인쇄 화면) | 완료 |
| 4 | 받는 분 재생: 서명 재생, 준비 중·만료 화면, 비밀번호, 다운로드 | 완료 |
| 5 | 포장 스캔(폰): 오늘 영상카드 목록, 송장 → 카드 연결, 마감 요약 | 완료 |
| 6 | 보관기간 자동 삭제, 삭제 3일 전 안내 문자 | 이 PR |

## 정책 값 (코드 수정 없이 `wrangler.jsonc`에서 변경)

| 값 | 현재 | 비고 |
| --- | --- | --- |
| `VIDEO_RECOMMENDED_SECONDS` | 180 | 화면 권장 길이 3분 |
| `VIDEO_MAX_SECONDS` | 300 | 업로드 상한 5분 |
| `RETENTION_AFTER_FIRST_VIEW_DAYS` | 30 | 첫 재생 후 30일 뒤 삭제 |
| `RETENTION_UNVIEWED_DAYS` | 90 | 재생 안 되면 출고 후 90일 뒤 삭제 |
| `DELETION_NOTICE_DAYS` | 3 | 삭제 3일 전 보낸 분께 다운로드 안내 |
| `OPTION_PRICE_KRW` | (미정) | 옵션 판매가 |
| `NO_UPLOAD_POLICY` | undecided | 미업로드 주문: refund / credit / none |
| `BRAND_NAME` | 블루클로바 | 문자 머리말에 쓰는 매장 이름 |
| `SMS_PROVIDER` | none | 문자 발송 업체. none이면 보내지 않음(업체를 정하면 추가) |
| `VIDEO_PRODUCT_KEYWORD` | 영상카드 | 엑셀 붙여넣기 때 이 글자가 상품명에 있는 주문만 등록 |

## 매장 관리 화면 (`/admin`)

- **주문**: 출고일별 영상카드 주문 목록(업로드 상태, 카드 연결 여부, 송장 끝 4자리). 카페24 주문 엑셀을 머리글째 붙여넣으면 영상카드 주문만 골라 등록하고, 보내는 분 업로드 링크를 보여 줍니다. 송장번호도 붙여넣기로 반영합니다.
- **QR 스티커**: 수량을 정해 묶음 발급 → "인쇄하기"(라벨 1장=1페이지, 브라우저 인쇄로 Xprinter에 바로 출력, 기본 40×30mm·크기 변경 가능) 또는 CSV(라벨 프로그램용). 쓰기 전 카드는 코드로 폐기.

## 보내는 분 화면 (`/u/{링크}`)

1. 이름, 받는 분 호칭, 한 줄 메시지, 선택 비밀번호(숫자 4자리), 필수 동의 3개(수집·이용, 국외 이전, 내용 책임)
2. 영상 올리기(촬영 또는 앨범, 끊겨도 이어 올리기) 또는 음성 녹음·파일
3. 미리보기. 받는 분이 처음 열기 전까지 다시 올리기 가능(메시지당 10번)

영상은 브라우저가 Cloudflare Stream으로 직접 올리고(서명 재생 필수, 길이 상한은 Stream이 강제), 음성은 Worker를 거쳐 R2에 저장합니다.

## 받는 분 화면 (`/c/{카드}`)

- 카드 상태별 안내: 없는 카드 / 교체된 카드 / 아직 주문에 연결 안 된 카드 / 메시지 준비 중 / 숨김 / 보관 종료
- 준비된 메시지: 보낸 분 이름, 호칭, 한 줄 메시지와 영상(서명 iframe) 또는 음성 재생, "내 휴대폰에 저장하기"
- 비밀번호가 걸려 있으면 4자리 입력(5번 틀리면 10분 잠금), 맞히면 12시간 동안 다시 묻지 않음
- 화면 스크립트가 재생 주소를 요청할 때 "처음 재생"으로 기록(카톡 미리보기 등 자동 방문 제외) → 그때부터 30일 뒤 삭제

## 배포 전 준비 (대표님 계정에서)

- D1 DB, R2 버킷(`blueclova-message-audio`) 만들기, `wrangler.jsonc`에 계정 ID·Stream 고객 코드 넣기
- Stream 전용 API 토큰, Stream 서명 키, Stream 웹훅(주소 `/api/webhooks/stream`) 만들기
- 비밀 값 등록: `DATA_KEY`, `MEDIA_URL_SECRET`, `STREAM_API_TOKEN`, `STREAM_SIGNING_KEY_ID`, `STREAM_SIGNING_JWK`, `STREAM_WEBHOOK_SECRET`
- Cloudflare Access로 `/admin` 보호, `ACCESS_TEAM_DOMAIN`·`ACCESS_AUD` 넣기

## 개발

```sh
npm ci
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run build   # 업로드 화면 스크립트
npm run dev
npm test
```

배포와 비밀 값(`DATA_KEY`, Stream·R2 키) 등록은 대표님 Cloudflare 계정에서 따로 진행합니다. 비밀 값은 저장소에 넣지 않습니다.
