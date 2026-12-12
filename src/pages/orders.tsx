import type { ImportSummary, OrderRow, TrackingSummary } from "../db/orders";
import { Layout, Notice } from "./layout";

export function messageBadge(o: Pick<OrderRow, "message_status" | "first_viewed_at" | "has_media">) {
  if (o.message_status === "expired") return <span class="badge b-gone">보관 종료</span>;
  if (o.message_status === "hidden") return <span class="badge b-gone">숨김</span>;
  if (o.first_viewed_at) return <span class="badge b-viewed">받는 분 재생함</span>;
  if (o.message_status === "ready") return <span class="badge b-ready">업로드 완료</span>;
  if (o.message_status === "processing") return <span class="badge b-proc">변환 중</span>;
  return <span class="badge b-wait">업로드 전</span>;
}

export interface CreatedLink {
  orderNo: string;
  recipientName: string;
  url: string;
}

function LinksTable(props: { links: CreatedLink[] }) {
  return (
    <table>
      <thead>
        <tr>
          <th>주문번호</th>
          <th>받는 분</th>
          <th>보내는 분 업로드 링크</th>
        </tr>
      </thead>
      <tbody>
        {props.links.map((l) => (
          <tr>
            <td class="mono">{l.orderNo}</td>
            <td>{l.recipientName}</td>
            <td class="link mono">{l.url}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function OrdersPage(props: {
  staff: string;
  date: string;
  q: string;
  orders: OrderRow[];
  created?: CreatedLink[];
  importResult?: ImportSummary;
  trackingResult?: TrackingSummary;
  error?: string;
}) {
  const { orders } = props;
  const linked = orders.filter((o) => o.card_short_code).length;
  return (
    <Layout title="주문" nav="orders" staff={props.staff}>
      {props.error && <Notice kind="err">{props.error}</Notice>}
      {props.created && props.created.length > 0 && (
        <Notice kind="ok">
          <strong>{props.created.length}건 등록했습니다.</strong> 아래 링크는 지금만 보입니다. 보내는 분께 전달해 주세요
          (문자 자동 발송은 다음 단계에서 붙습니다).
          <LinksTable links={props.created} />
        </Notice>
      )}
      {props.importResult && (
        <>
          {props.importResult.missingColumns.length > 0 && (
            <Notice kind="err">
              머리글에 다음 열이 없습니다: {props.importResult.missingColumns.join(", ")}. 엑셀 첫 줄(머리글)까지 함께 복사해 주세요.
            </Notice>
          )}
          {props.importResult.skippedNotVideo > 0 && (
            <Notice kind="warn">영상카드 상품이 없는 주문 {props.importResult.skippedNotVideo}건은 건너뛰었습니다.</Notice>
          )}
          {props.importResult.failed.length > 0 && (
            <Notice kind="err">
              <strong>등록하지 못한 주문 {props.importResult.failed.length}건</strong>
              <ul>
                {props.importResult.failed.map((f) => (
                  <li>
                    {f.line}번째 줄 <span class="mono">{f.orderNo || "(주문번호 없음)"}</span>: {f.error}
                  </li>
                ))}
              </ul>
            </Notice>
          )}
        </>
      )}
      {props.trackingResult && (
        <Notice kind={props.trackingResult.failed.length || props.trackingResult.missingColumns.length ? "err" : "ok"}>
          {props.trackingResult.missingColumns.length > 0 ? (
            <>머리글에 다음 열이 없습니다: {props.trackingResult.missingColumns.join(", ")}.</>
          ) : (
            <>
              송장번호 {props.trackingResult.updated}건 입력했습니다.
              {props.trackingResult.failed.length > 0 && (
                <ul>
                  {props.trackingResult.failed.map((f) => (
                    <li>
                      {f.line}번째 줄 <span class="mono">{f.orderNo}</span>: {f.error}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </Notice>
      )}

      <section>
        <form method="get" action="/admin/orders" class="row">
          <div style="width:170px">
            <label>출고일</label>
            <input type="date" name="date" value={props.date} />
          </div>
          <div style="flex:1;min-width:180px">
            <label>검색(주문번호·송장번호·받는 분)</label>
            <input name="q" value={props.q} />
          </div>
          <button type="submit" class="secondary" style="align-self:flex-end">보기</button>
        </form>
      </section>

      <section>
        <h2>
          {props.q ? `검색 결과 ${orders.length}건` : `${props.date} 영상카드 ${orders.length}건`}
          {!props.q && orders.length > 0 && <span class="muted"> · 카드 연결 {linked}/{orders.length}</span>}
        </h2>
        {orders.length === 0 ? (
          <p class="muted">해당하는 주문이 없습니다.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>받는 분</th>
                <th>주문번호</th>
                <th>송장 끝 4자리</th>
                <th>메시지</th>
                <th>QR 카드</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr>
                  <td>
                    <strong>{o.recipient_name}</strong>
                    {o.buyer_name && <div class="muted">보낸 분 {o.buyer_name}</div>}
                  </td>
                  <td class="mono">{o.order_no}</td>
                  <td class="mono">{o.tracking_no ? o.tracking_no.slice(-4) : <span class="muted">없음</span>}</td>
                  <td>{messageBadge(o)}</td>
                  <td class="mono">{o.card_short_code ?? <span class="muted">미연결</span>}</td>
                  <td>
                    <form method="post" action={`/admin/orders/${o.id}/reissue`}>
                      <button class="secondary small" type="submit" title="이전 링크는 바로 쓸 수 없게 됩니다">
                        업로드 링크 다시 만들기
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>엑셀에서 붙여넣어 한 번에 등록</h2>
        <p class="muted">
          카페24 주문 엑셀에서 머리글 줄까지 그대로 복사해 붙여넣으세요. 필요한 열: 주문번호, 수령인, 주문자 휴대전화
          (있으면 주문자, 출고일, 송장번호도 씁니다). 상품명 열이 있으면 "영상카드"가 들어간 주문만 등록하고 나머지는 건너뜁니다.
          이미 등록된 주문은 다시 만들지 않습니다.
        </p>
        <form method="post" action="/admin/orders/import">
          <textarea name="table" placeholder={"주문번호\t수령인\t주문자\t주문자 휴대전화\t상품명\n20261212-0000123\t김받는\t이보냄\t010-1234-5678\t장미 꽃다발 + 영상카드"} required></textarea>
          <div style="margin-top:10px">
            <button type="submit">붙여넣은 주문 등록</button>
          </div>
        </form>
      </section>

      <section>
        <h2>주문 한 건 직접 등록</h2>
        <form method="post" action="/admin/orders">
          <div class="grid">
            <div>
              <label>주문번호 *</label>
              <input name="orderNo" required />
            </div>
            <div>
              <label>받는 분 이름 *</label>
              <input name="recipientName" required />
            </div>
            <div>
              <label>주문자(보내는 분) 휴대폰 *</label>
              <input name="buyerPhone" inputmode="tel" required />
            </div>
            <div>
              <label>주문자 이름</label>
              <input name="buyerName" />
            </div>
            <div>
              <label>출고일</label>
              <input type="date" name="shipDate" value={props.date} />
            </div>
            <div>
              <label>송장번호</label>
              <input name="trackingNo" inputmode="numeric" />
            </div>
          </div>
          <button type="submit">등록</button>
        </form>
      </section>

      <section>
        <h2>송장번호 붙여넣기</h2>
        <p class="muted">
          송장 출력 뒤 주문번호와 송장번호 두 열을 머리글까지 복사해 붙여넣으세요. 전체 주문을 붙여넣어도 영상카드 주문만 반영됩니다.
        </p>
        <form method="post" action="/admin/orders/tracking">
          <textarea name="table" placeholder={"주문번호\t송장번호\n20261212-0000123\t123456789012"} required></textarea>
          <div style="margin-top:10px">
            <button type="submit">송장번호 반영</button>
          </div>
        </form>
      </section>
    </Layout>
  );
}
