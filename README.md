# blueclova 영상·음성 메시지

꽃 선물에 영상·음성 메시지를 담는 유료 옵션입니다. 보내는 분이 링크로 영상이나 음성을 올리면,
받는 분은 꽃과 함께 온 카드의 QR을 찍어 앱 설치나 로그인 없이 바로 재생합니다.

기획 문서(PRD): https://claude.ai/artifact/LtjdTD3uMLASNQNkVgnjEe
예전 목업은 [`legacy/`](legacy/)에 보관되어 있습니다(사용 안 함).

## 1단계 진행 상황

| PR | 내용 | 상태 |
| --- | --- | --- |
| 1 | 기반: Worker·DB 구조, 코드 생성, 암호화, 관리자 로그인, 보관기간 계산 | 완료 |
| 2 | 매장 관리: 주문 등록(엑셀 붙여넣기), 송장번호 입력, QR 스티커 일괄 발급·라벨 파일 | 이 PR |
| 3 | 보내는 분 업로드: 영상·음성, 미리보기, 동의, 선택 PIN | 예정 |
| 4 | 받는 분 재생: 서명 재생, 준비 중·만료 화면, 다운로드 | 예정 |
| 5 | 포장 스캔(폰): 오늘 영상카드 목록, 송장 → 카드 연결, 마감 요약 | 예정 |
| 6 | 보관기간 자동 삭제, 삭제 3일 전 안내 문자 | 예정 |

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
| `VIDEO_PRODUCT_KEYWORD` | 영상카드 | 엑셀 붙여넣기 때 이 글자가 상품명에 있는 주문만 등록 |

## 매장 관리 화면 (`/admin`)

- **주문**: 출고일별 영상카드 주문 목록(업로드 상태, 카드 연결 여부, 송장 끝 4자리). 카페24 주문 엑셀을 머리글째 붙여넣으면 영상카드 주문만 골라 등록하고, 보내는 분 업로드 링크를 보여 줍니다. 송장번호도 붙여넣기로 반영합니다.
- **QR 스티커**: 수량을 정해 묶음 발급 → "인쇄하기"(라벨 1장=1페이지, 브라우저 인쇄로 Xprinter에 바로 출력, 기본 40×30mm·크기 변경 가능) 또는 CSV(라벨 프로그램용). 쓰기 전 카드는 코드로 폐기.

## 개발

```sh
npm ci
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
npm test
```

배포와 비밀 값(`DATA_KEY`, Stream·R2 키) 등록은 대표님 Cloudflare 계정에서 따로 진행합니다. 비밀 값은 저장소에 넣지 않습니다.
