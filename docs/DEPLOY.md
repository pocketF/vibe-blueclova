# 배포 순서 (시험 환경 → 실제 서비스)

시험 환경(`test-msg.blueclova.com`, `--env staging`)에서 끝까지 확인한 뒤 실제 서비스(`msg.blueclova.com`)를 엽니다.
두 환경은 DB·음성 저장소·주소·비밀 값이 모두 따로입니다. Cloudflare Stream 계정만 함께 씁니다.

비밀 값은 아래 명령으로 대표님 컴퓨터에서 바로 등록합니다. 화면·채팅·저장소에 남기지 않습니다.

## 0. 대표님이 Cloudflare 화면에서 할 일 (한 번)
1. Stream 켜기, 계정 ID와 Stream 고객 코드(customer-XXXX의 XXXX) 확인
2. API 토큰 만들기: 권한 `Stream:Edit` 하나만 (이름 예: blueclova-stream)
3. Zero Trust(Access): 팀 `pocketflower-video`. 환경마다 셀프 호스팅 앱 하나(공개 호스트 이름 + 경로 `admin`, `api/admin`), 직원 이메일만 허용.
   Worker 화면의 "Access" 탭(Worker 전체 보호)은 손님 화면까지 막으므로 쓰지 않습니다.
   시험 환경 앱 `test-msg`는 만들어 두었고 AUD가 wrangler.jsonc env.staging에 있습니다. 실제 서비스 앱(msg.blueclova.com)의 AUD는 최상위 `ACCESS_AUD`에 넣습니다.

## 1. 시험 환경 (명령은 저장소 폴더에서)
```sh
npm ci
npx wrangler login
npx wrangler d1 create blueclova-message-staging      # 나온 database_id를 wrangler.jsonc env.staging에 넣기
npx wrangler r2 bucket create blueclova-message-audio-staging
# wrangler.jsonc env.staging vars에 CF_ACCOUNT_ID, STREAM_CUSTOMER_CODE, ACCESS_TEAM_DOMAIN, ACCESS_AUD 채우기
npm run db:migrate:staging

# 비밀 값 (화면에 남지 않게 바로 등록)
openssl rand -base64 32 | npx wrangler secret put DATA_KEY --env staging
openssl rand -base64 32 | npx wrangler secret put MEDIA_URL_SECRET --env staging
npx wrangler secret put STREAM_API_TOKEN --env staging          # 0-2에서 만든 토큰 붙여넣기
```
Stream 서명 키와 웹훅(토큰은 환경 변수로만 씀):
```sh
read -s CF_TOKEN; export CF_TOKEN; ACC=<계정 ID>
curl -s -X POST -H "Authorization: Bearer $CF_TOKEN" https://api.cloudflare.com/client/v4/accounts/$ACC/stream/keys > /tmp/k.json
jq -r .result.id /tmp/k.json  | npx wrangler secret put STREAM_SIGNING_KEY_ID --env staging
jq -r .result.jwk /tmp/k.json | npx wrangler secret put STREAM_SIGNING_JWK --env staging
rm /tmp/k.json
curl -s -X PUT -H "Authorization: Bearer $CF_TOKEN" -H "Content-Type: application/json" \
  -d '{"notificationUrl":"https://test-msg.blueclova.com/api/webhooks/stream"}' \
  https://api.cloudflare.com/client/v4/accounts/$ACC/stream/webhook | jq -r .result.secret \
  | npx wrangler secret put STREAM_WEBHOOK_SECRET --env staging
npm run deploy:staging
```
Stream 웹훅은 계정에 하나뿐이라, 실제 서비스를 열 때 주소를 `msg.blueclova.com`으로 다시 등록합니다.
웹훅이 없어도 화면이 Stream에 직접 상태를 물어 동작은 합니다.

## 2. 시험 확인 (대표님 휴대폰)
손님 흐름만 먼저 볼 때는 로그인 없이 `https://test-msg.blueclova.com/demo`에서 휴대폰 번호를 넣으면 시범 주문(시험용 송장 포함) + QR 카드가 만들어지고, ① `/start` 업로드 → ② 시범 포장 화면 `/demo/pack/<키>`에서 송장 QR·카드 QR 차례로 찍기 → ③ 카드 QR로 재생 순서로 시험합니다(`DEMO_ORDERS=on`, 시험 환경에만 있음, 하루 30건까지). 시범 포장 화면 주소에는 시범 주문마다 다른 키가 붙고, 그 키로 만든 주문·카드만 다룹니다. 시범 메시지는 만들 때부터 삭제 기한이 잡힙니다. 실제 서비스 설정에는 `DEMO_ORDERS`를 넣지 않습니다.

- [ ] `https://test-msg.blueclova.com/admin` 로그인(직원 이메일)
- [ ] 시범 주문 등록(주문자 번호 = 대표님 번호) → QR 스티커 1장 인쇄
- [ ] 포장 스캔: 송장 → 스티커 연결
- [ ] `/start`에서 주문번호+번호 확인 → 영상 올리기, 음성 올리기 각각
- [ ] 스티커 QR 찍어 재생, 저장
- [ ] (카페24 문자를 시험할 때) 카페24 앱 Redirect URI를 `https://test-msg.blueclova.com/admin/cafe24/callback`으로, 연결 후 `SMS_PROVIDER=cafe24`로 바꿔 다시 배포 → 첫 재생 알림 수신. 시험 환경은 보관 1일이라 다음 날 삭제 안내·삭제도 확인

## 3. 실제 서비스
1과 같되 `--env staging` 대신 실제 이름을 씁니다: `blueclova-message`, `blueclova-message-audio`, `npm run db:migrate:prod`, `--env=""`로 비밀 값 등록, `npm run deploy:prod`.
비밀 값(DATA_KEY 등)은 시험 환경과 다른 새 값으로 만듭니다. Stream 서명 키는 같은 것을 써도 되지만 새로 만드는 것을 권합니다.
카페24 앱 Redirect URI를 `https://msg.blueclova.com/admin/cafe24/callback`으로 바꾸고 다시 연결합니다.
