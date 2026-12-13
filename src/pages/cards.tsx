import type { BatchRow } from "../db/cards";
import { Layout, Notice } from "./layout";

function fmt(ms: number): string {
  return new Date(ms + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
}

export function CardsPage(props: { staff: string; batches: BatchRow[]; message?: { kind: "ok" | "err"; text: string } }) {
  return (
    <Layout title="QR 스티커" nav="cards" staff={props.staff}>
      {props.message && <Notice kind={props.message.kind}>{props.message.text}</Notice>}
      <section>
        <h2>새 스티커 묶음 만들기</h2>
        <p class="muted">
          장마다 추측할 수 없는 QR 주소와 8자리 코드가 만들어집니다. 만든 뒤 "인쇄하기"를 누르면 라벨 1장이 1페이지인 인쇄 화면이
          열리고, 브라우저 인쇄로 Argox 라벨 프린터에 바로 뽑습니다. 라벨 프로그램(BarTender 등)을 쓰시면 CSV를 받아 "QR주소" 열을 QR로 지정하세요. 이 스티커는 포장할 때 주문에 연결되기 전까지 아무 내용도 열리지
          않습니다.
        </p>
        <form method="post" action="/admin/cards/batches" class="row">
          <div style="width:140px">
            <label>수량(최대 2000)</label>
            <input type="number" name="quantity" min="1" max="2000" value="500" required />
          </div>
          <div style="flex:1;min-width:200px">
            <label>메모</label>
            <input name="note" placeholder="예: 12월 크리스마스 카드용" />
          </div>
          <button type="submit" style="align-self:flex-end">만들기</button>
        </form>
      </section>

      <section>
        <h2>발급한 묶음</h2>
        {props.batches.length === 0 ? (
          <p class="muted">아직 없습니다.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>만든 때</th>
                <th>메모</th>
                <th>수량</th>
                <th>남은 카드</th>
                <th>연결</th>
                <th>폐기</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {props.batches.map((b) => (
                <tr>
                  <td>{fmt(b.created_at)}</td>
                  <td>{b.note ?? ""}</td>
                  <td>{b.quantity}</td>
                  <td>{b.unused ?? 0}</td>
                  <td>{b.linked ?? 0}</td>
                  <td>{b.void ?? 0}</td>
                  <td>
                    <a href={`/admin/cards/batches/${b.id}/print`} target="_blank">
                      <strong>인쇄하기</strong>
                    </a>{" "}
                    · <a href={`/admin/cards/batches/${b.id}/labels.csv`}>CSV</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p class="muted">인쇄 화면과 CSV에는 아직 주문에 연결되지 않은 카드만 들어갑니다. 인쇄가 중간에 끊겼다면 다시 내려받아도 됩니다.</p>
      </section>

      <section>
        <h2>쓰기 전 카드 폐기</h2>
        <p class="muted">인쇄가 잘못됐거나 잃어버린 스티커의 8자리 코드를 넣으면 그 카드는 다시 쓸 수 없게 됩니다.</p>
        <form method="post" action="/admin/cards/void" class="row">
          <div style="width:200px">
            <label>카드 코드</label>
            <input name="code" placeholder="A7K2-9QXM" required />
          </div>
          <button type="submit" class="secondary" style="align-self:flex-end">폐기</button>
        </form>
      </section>
    </Layout>
  );
}
