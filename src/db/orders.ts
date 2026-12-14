import { eventStatement } from "./events";
import { sha256Hex } from "../lib/hash";
import { normalizeMobile } from "../lib/phone";
import { randomToken } from "../lib/random";
import { seal } from "../lib/sealed";
import { kstDate, normalizeDate } from "../lib/time";
import { mapHeader, parseDelimited } from "../lib/table";

export interface NewOrder {
  orderNo: string;
  recipientName: string;
  buyerName?: string | null;
  buyerPhone: string;
  shipDate?: string | null;
  trackingNo?: string | null;
  /** 송장과 맞추는 단서용. 가린 모양(recipient_hint)만 저장합니다. */
  recipientPhone?: string | null;
  recipientAddress?: string | null;
}

export type CreateResult =
  | { ok: true; orderId: string; orderNo: string; uploadToken: string }
  | { ok: false; orderNo: string; error: string };

import { normalizeTracking } from "../lib/scan";
import { recipientHint } from "../lib/invoice";
export { normalizeTracking };

export function validateOrder(input: NewOrder): { value?: Required<NewOrder>; error?: string } {
  const orderNo = input.orderNo?.trim();
  if (!orderNo) return { error: "주문번호가 없습니다." };
  if (orderNo.length > 40) return { error: "주문번호가 너무 깁니다." };
  const recipientName = input.recipientName?.trim();
  if (!recipientName) return { error: "받는 분 이름이 없습니다." };
  const phone = normalizeMobile(input.buyerPhone ?? "");
  if (!phone) return { error: "주문자 휴대폰 번호가 올바르지 않습니다." };
  let shipDate: string | null = null;
  if (input.shipDate?.trim()) {
    shipDate = normalizeDate(input.shipDate);
    if (!shipDate) return { error: "출고일 형식이 올바르지 않습니다." };
  }
  const trackingNo = normalizeTracking(input.trackingNo);
  if (trackingNo && !/^[A-Za-z0-9]{6,30}$/.test(trackingNo)) return { error: "송장번호 형식이 올바르지 않습니다." };
  return {
    value: {
      orderNo,
      recipientName: recipientName.slice(0, 40),
      buyerName: input.buyerName?.trim().slice(0, 40) || null,
      buyerPhone: phone,
      shipDate,
      trackingNo,
    } as Required<NewOrder>,
  };
}

function isUnique(err: unknown, column: string): boolean {
  return err instanceof Error && /UNIQUE/i.test(err.message) && err.message.includes(column);
}

/** 주문 1건 + 빈 메시지 자리를 만들고, 보내는 분 업로드 토큰(원문)을 이번 한 번만 돌려줍니다. */
export async function createOrder(
  db: D1Database,
  input: NewOrder,
  ctx: { staff: string; dataKey: string; now?: number },
): Promise<CreateResult> {
  const { value, error } = validateOrder(input);
  if (!value) return { ok: false, orderNo: input.orderNo ?? "", error: error! };
  const now = ctx.now ?? Date.now();
  const orderId = crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const uploadToken = randomToken();
  const phoneEnc = await seal(value.buyerPhone, ctx.dataKey);
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO orders (id, order_no, buyer_name, buyer_phone_enc, recipient_name, tracking_no, ship_date, created_at, created_by, recipient_hint)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          orderId,
          value.orderNo,
          value.buyerName,
          phoneEnc,
          value.recipientName,
          value.trackingNo,
          value.shipDate ?? kstDate(now),
          now,
          ctx.staff,
          recipientHint(input.recipientPhone, input.recipientAddress),
        ),
      db
        .prepare(
          `INSERT INTO messages (id, order_id, upload_token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(messageId, orderId, await sha256Hex(uploadToken), now, now),
      eventStatement(db, { type: "order.created", actor: ctx.staff, orderId, messageId }, now),
    ]);
  } catch (err) {
    if (isUnique(err, "order_no")) return { ok: false, orderNo: value.orderNo, error: "이미 등록된 주문입니다." };
    if (isUnique(err, "tracking_no")) return { ok: false, orderNo: value.orderNo, error: "다른 주문에 이미 있는 송장번호입니다." };
    throw err;
  }
  return { ok: true, orderId, orderNo: value.orderNo, uploadToken };
}

/** 업로드 링크 재발급: 이전 링크는 즉시 무효가 됩니다. */
export async function reissueUploadToken(
  db: D1Database,
  orderId: string,
  ctx: { staff: string; now?: number },
): Promise<string | null> {
  const now = ctx.now ?? Date.now();
  const token = randomToken();
  const msg = await db.prepare(`SELECT id FROM messages WHERE order_id = ? AND deleted_at IS NULL`).bind(orderId).first<{ id: string }>();
  if (!msg) return null;
  await db.batch([
    db.prepare(`UPDATE messages SET upload_token_hash = ?, updated_at = ? WHERE id = ?`).bind(await sha256Hex(token), now, msg.id),
    eventStatement(db, { type: "upload_link.reissued", actor: ctx.staff, orderId, messageId: msg.id }, now),
  ]);
  return token;
}

export interface OrderRow {
  id: string;
  order_no: string;
  recipient_name: string;
  buyer_name: string | null;
  tracking_no: string | null;
  ship_date: string | null;
  shipped_at: number | null;
  message_status: string;
  has_media: number;
  first_viewed_at: number | null;
  card_short_code: string | null;
}

export async function listOrders(db: D1Database, filter: { shipDate?: string; q?: string }): Promise<OrderRow[]> {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (filter.q) {
    where.push(`(o.order_no = ? OR o.tracking_no = ? OR o.recipient_name LIKE ?)`);
    binds.push(filter.q, filter.q.replace(/[\s-]/g, ""), `%${filter.q}%`);
  } else if (filter.shipDate) {
    where.push(`o.ship_date = ?`);
    binds.push(filter.shipDate);
  }
  const sql = `
    SELECT o.id, o.order_no, o.recipient_name, o.buyer_name, o.tracking_no, o.ship_date, o.shipped_at,
           m.status AS message_status, (m.current_media_id IS NOT NULL) AS has_media, m.first_viewed_at,
           c.short_code AS card_short_code
    FROM orders o
    JOIN messages m ON m.order_id = o.id
    LEFT JOIN cards c ON c.order_id = o.id AND c.status = 'linked'
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY o.ship_date DESC, o.created_at ASC
    LIMIT 500`;
  const { results } = await db.prepare(sql).bind(...binds).all<OrderRow>();
  return results;
}

// ---------------------------------------------------------------------------
// 엑셀 붙여넣기 일괄 등록

const ORDER_COLUMNS = {
  orderNo: ["주문번호", "order_no", "orderno"],
  recipientName: ["수령인", "수령인명", "수령자", "받는분", "받는사람", "recipient"],
  buyerName: ["주문자", "주문자명", "구매자", "buyer"],
  buyerPhone: ["주문자휴대전화", "주문자휴대폰", "주문자휴대폰번호", "주문자연락처", "주문자전화번호", "구매자휴대폰", "휴대폰", "phone"],
  shipDate: ["출고일", "배송일", "배송희망일", "희망배송일", "ship_date"],
  trackingNo: ["송장번호", "운송장번호", "tracking"],
  recipientPhone: ["수령인휴대전화", "수령인휴대폰", "수령인휴대폰번호", "수령인연락처", "수령인전화번호", "받는분휴대폰", "받는분연락처"],
  recipientAddress: ["수령인주소", "수령인주소(전체)", "배송지주소", "받는분주소", "주소"],
  product: ["상품명", "주문상품명", "상품명(한국어 쇼핑몰)", "product"],
};

export interface ImportSummary {
  created: { orderNo: string; recipientName: string; uploadToken: string }[];
  failed: { orderNo: string; line: number; error: string }[];
  /** 상품명 열이 있을 때 영상카드 상품이 없어 건너뛴 주문 수 */
  skippedNotVideo: number;
  missingColumns: string[];
}

export async function importOrders(
  db: D1Database,
  text: string,
  ctx: { staff: string; dataKey: string; videoKeyword: string; now?: number },
): Promise<ImportSummary> {
  const rows = parseDelimited(text);
  const summary: ImportSummary = { created: [], failed: [], skippedNotVideo: 0, missingColumns: [] };
  const [header, ...body] = rows;
  if (!header) return { ...summary, missingColumns: ["주문번호", "수령인", "주문자 휴대전화"] };
  const col = mapHeader(header, ORDER_COLUMNS);
  const required: [keyof typeof ORDER_COLUMNS, string][] = [
    ["orderNo", "주문번호"],
    ["recipientName", "수령인"],
    ["buyerPhone", "주문자 휴대전화"],
  ];
  summary.missingColumns = required.filter(([k]) => col[k] === undefined).map(([, label]) => label);
  if (summary.missingColumns.length) return summary;

  // 카페24 엑셀은 상품마다 줄이 나뉘므로 주문번호로 묶습니다.
  const groups = new Map<string, { line: number; cells: string[]; isVideo: boolean }>();
  body.forEach((cells, i) => {
    const orderNo = cells[col.orderNo!] ?? "";
    const product = col.product !== undefined ? (cells[col.product] ?? "") : "";
    const hit = col.product === undefined || product.includes(ctx.videoKeyword);
    const g = groups.get(orderNo);
    if (g) g.isVideo ||= hit;
    else groups.set(orderNo, { line: i + 2, cells, isVideo: hit });
  });

  const get = (cells: string[], k: keyof typeof ORDER_COLUMNS) => (col[k] !== undefined ? (cells[col[k]!] ?? "") : "");
  for (const [orderNo, g] of groups) {
    if (!g.isVideo) {
      summary.skippedNotVideo++;
      continue;
    }
    const result = await createOrder(
      db,
      {
        orderNo,
        recipientName: get(g.cells, "recipientName"),
        buyerName: get(g.cells, "buyerName"),
        buyerPhone: get(g.cells, "buyerPhone"),
        shipDate: get(g.cells, "shipDate"),
        trackingNo: get(g.cells, "trackingNo"),
        recipientPhone: get(g.cells, "recipientPhone"),
        recipientAddress: get(g.cells, "recipientAddress"),
      },
      ctx,
    );
    if (result.ok) {
      summary.created.push({ orderNo, recipientName: get(g.cells, "recipientName"), uploadToken: result.uploadToken });
    } else summary.failed.push({ orderNo, line: g.line, error: result.error });
  }
  return summary;
}

// ---------------------------------------------------------------------------
// 송장번호 일괄 입력 (카페24 연동 전 임시 방법)

export interface TrackingSummary {
  updated: number;
  failed: { orderNo: string; line: number; error: string }[];
  missingColumns: string[];
}

export async function importTracking(db: D1Database, text: string, ctx: { staff: string; now?: number }): Promise<TrackingSummary> {
  const rows = parseDelimited(text);
  const out: TrackingSummary = { updated: 0, failed: [], missingColumns: [] };
  const [header, ...body] = rows;
  const col = header ? mapHeader(header, { orderNo: ORDER_COLUMNS.orderNo, trackingNo: ORDER_COLUMNS.trackingNo }) : {};
  if (col.orderNo === undefined) out.missingColumns.push("주문번호");
  if (col.trackingNo === undefined) out.missingColumns.push("송장번호");
  if (out.missingColumns.length) return out;
  const now = ctx.now ?? Date.now();
  const seen = new Set<string>();
  for (const [i, cells] of body.entries()) {
    const orderNo = (cells[col.orderNo!] ?? "").trim();
    const tracking = normalizeTracking(cells[col.trackingNo!]);
    if (!orderNo || seen.has(orderNo)) continue;
    seen.add(orderNo);
    const line = i + 2;
    if (!tracking || !/^[A-Za-z0-9]{6,30}$/.test(tracking)) {
      out.failed.push({ orderNo, line, error: "송장번호 형식이 올바르지 않습니다." });
      continue;
    }
    try {
      const order = await db.prepare(`SELECT id, tracking_no FROM orders WHERE order_no = ?`).bind(orderNo).first<{ id: string; tracking_no: string | null }>();
      if (!order) {
        // 영상카드 주문이 아닌 줄은 조용히 넘어갑니다(전체 송장 목록을 붙여넣어도 됨).
        continue;
      }
      if (order.tracking_no === tracking) continue;
      await db.batch([
        db.prepare(`UPDATE orders SET tracking_no = ? WHERE id = ?`).bind(tracking, order.id),
        eventStatement(db, { type: "order.tracking_set", actor: ctx.staff, orderId: order.id, detail: { from: order.tracking_no, to: tracking } }, now),
      ]);
      out.updated++;
    } catch (err) {
      if (isUnique(err, "tracking_no")) out.failed.push({ orderNo, line, error: "다른 주문에 이미 있는 송장번호입니다." });
      else throw err;
    }
  }
  return out;
}
