# AGENTS.md

blueclova 영상·음성 메시지 QR 카드 서비스. 꽃 선물에 붙은 QR 카드로 받는 분이 보낸 분의 영상·음성을 재생합니다.
기획·개발은 Claude, 리뷰는 Codex가 맡습니다. 기존 목업은 `legacy/`에 보관만 하고 수정하지 않습니다.

## 구조
- Cloudflare Worker 하나(`src/index.ts`, Hono)가 API와 화면을 모두 제공합니다.
- DB: Cloudflare D1, 스키마는 `migrations/`. 영상은 Cloudflare Stream(서명 URL), 음성은 R2.
- 관리자·직원 로그인: Cloudflare Access. Worker가 `Cf-Access-Jwt-Assertion`을 다시 검증합니다(`src/auth/access.ts`).
- 정책 값(영상 길이, 보관 기간, 가격 등)은 `wrangler.jsonc`의 vars → `src/config.ts`.

## 꼭 지킬 규칙
- QR 카드는 주문에 연결, 영상은 업로드 때 그 주문의 메시지에 연결. 주문 1건 = 메시지 1개 = 살아 있는 카드 1장.
- 토큰·코드는 `crypto.getRandomValues`로만 만듭니다. 업로드 토큰은 해시만 저장. PIN은 PBKDF2 해시, 서버에서만 검증.
- 개인정보(휴대폰)는 `src/lib/sealed.ts`로 암호화해 저장. 비밀 값은 Worker secret에만, 코드·커밋·프런트 빌드에 금지.
- 매장 화면은 바쁜 날 직원이 헷갈리지 않게: 단계 최소화, 실수는 화면에서 바로 막기.
- 사용자에게 보이는 문구는 한국어.
- 화면은 흰 배경, 파란 포인트(`docs/DEVELOPMENT.md` 5절 디자인 규칙).
- PR마다 `docs/DEVELOPMENT.md`의 작업 기록과 관련 절을 함께 고칩니다.

## 명령
- `npm test` (Workers 런타임에서 vitest, D1 마이그레이션 자동 적용)
- `npm run typecheck`
- `npm run dev` (`.dev.vars.example`을 `.dev.vars`로 복사 후)

## Review guidelines
- 보안을 최우선으로 봐 주세요: 인증 누락, 토큰·PIN 노출, 남의 메시지 접근, 요청 제한 누락, 비밀 값 커밋.
- 개인 영상이 서명 없이 재생되거나, 보관 기간 뒤에도 남는 경로를 지적해 주세요.
- 직원 포장 흐름에서 실수를 만들 수 있는 동작(이중 연결, 잘못된 주문 연결)을 지적해 주세요.
- 문체·취향보다 버그와 위험을 우선해 주세요.
