import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createOrder, importOrders, importTracking, listOrders, reissueUploadToken } from "../src/db/orders";
import { sha256Hex } from "../src/lib/hash";
import { parseDelimited } from "../src/lib/table";
import { normalizeMobile } from "../src/lib/phone";
import { normalizeDate } from "../src/lib/time";
import { unseal } from "../src/lib/sealed";

const ctx = { staff: "staff@test", dataKey: env.DATA_KEY, videoKeyword: "영상카드" };

describe("input helpers", () => {
  it("normalizes phones", () => {
    expect(normalizeMobile("010-1234-5678")).toBe("01012345678");
    expect(normalizeMobile("+82 10 1234 5678")).toBe("01012345678");
    expect(normalizeMobile("02-123-4567")).toBeNull();
  });

  it("normalizes dates", () => {
    expect(normalizeDate("2026.12.5")).toBe("2026-12-05");
    expect(normalizeDate("20261212")).toBe("2026-12-12");
    expect(normalizeDate("2026-12-12 14:30:00")).toBe("2026-12-12");
    expect(normalizeDate("2026-02-30")).toBeNull();
  });

  it("parses Excel paste and quoted CSV", () => {
    expect(parseDelimited("a\tb\n1\t2\n\n")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseDelimited('﻿a,b\r\n"x, y","say ""hi"""\r\n')).toEqual([["a", "b"], ["x, y", 'say "hi"']]);
  });
});

describe("orders", () => {
  it("creates order + empty message, stores only token hash and encrypted phone", async () => {
    const r = await createOrder(env.DB, { orderNo: "A-1", recipientName: "김받는", buyerPhone: "010-1111-2222", shipDate: "2026-12-12" }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const row = await env.DB.prepare(
      `SELECT o.buyer_phone_enc, m.upload_token_hash, m.status FROM orders o JOIN messages m ON m.order_id=o.id WHERE o.id=?`,
    )
      .bind(r.orderId)
      .first<{ buyer_phone_enc: string; upload_token_hash: string; status: string }>();
    expect(row!.status).toBe("awaiting_upload");
    expect(row!.upload_token_hash).toBe(await sha256Hex(r.uploadToken));
    expect(row!.buyer_phone_enc).not.toContain("1111");
    expect(await unseal(row!.buyer_phone_enc, env.DATA_KEY)).toBe("01011112222");
  });

  it("refuses duplicates and bad input with a clear message", async () => {
    await createOrder(env.DB, { orderNo: "A-2", recipientName: "가", buyerPhone: "01011112222", trackingNo: "111122223333" }, ctx);
    expect(await createOrder(env.DB, { orderNo: "A-2", recipientName: "가", buyerPhone: "01011112222" }, ctx)).toMatchObject({
      ok: false,
      error: "이미 등록된 주문입니다.",
    });
    expect(
      await createOrder(env.DB, { orderNo: "A-3", recipientName: "가", buyerPhone: "01011112222", trackingNo: "1111-2222-3333" }, ctx),
    ).toMatchObject({ ok: false, error: "다른 주문에 이미 있는 송장번호입니다." });
    expect(await createOrder(env.DB, { orderNo: "A-4", recipientName: "", buyerPhone: "01011112222" }, ctx)).toMatchObject({ ok: false });
    expect(await createOrder(env.DB, { orderNo: "A-5", recipientName: "가", buyerPhone: "123" }, ctx)).toMatchObject({ ok: false });
  });

  it("reissuing the upload link invalidates the old one", async () => {
    const r = await createOrder(env.DB, { orderNo: "A-6", recipientName: "가", buyerPhone: "01011112222" }, ctx);
    if (!r.ok) throw new Error();
    const next = await reissueUploadToken(env.DB, r.orderId, { staff: "s" });
    expect(next).not.toBe(r.uploadToken);
    const hashes = await env.DB.prepare(`SELECT upload_token_hash h FROM messages WHERE order_id=?`).bind(r.orderId).all<{ h: string }>();
    expect(hashes.results.map((x) => x.h)).toEqual([await sha256Hex(next!)]);
  });
});

describe("Excel import", () => {
  const paste = [
    "주문번호\t주문자\t주문자 휴대전화\t수령인\t상품명\t배송희망일",
    "20261212-01\t이보냄\t010-1234-5678\t김받는\t장미 꽃다발\t2027-01-05",
    "20261212-01\t이보냄\t010-1234-5678\t김받는\t영상카드(추가구성)\t2027-01-05",
    "20261212-02\t박보냄\t010-2222-3333\t최받는\t튤립 꽃다발\t2027-01-05",
    "20261212-03\t정보냄\t잘못된번호\t한받는\t영상카드\t2027-01-05",
    "20261212-04\t오보냄\t01099998888\t윤받는\t영상카드\t2027.01.06",
  ].join("\n");

  it("imports only video-card orders, groups multi-line orders, reports bad rows", async () => {
    const s = await importOrders(env.DB, paste, ctx);
    expect(s.missingColumns).toEqual([]);
    expect(s.created.map((c) => c.orderNo)).toEqual(["20261212-01", "20261212-04"]);
    expect(s.skippedNotVideo).toBe(1);
    expect(s.failed).toEqual([{ orderNo: "20261212-03", line: 5, error: "주문자 휴대폰 번호가 올바르지 않습니다." }]);
    const today = await listOrders(env.DB, { shipDate: "2027-01-05" });
    expect(today.map((o) => o.recipient_name)).toEqual(["김받는"]);
    expect((await listOrders(env.DB, { shipDate: "2027-01-06" }))[0]!.recipient_name).toBe("윤받는");
  });

  it("pasting the same sheet twice creates nothing new", async () => {
    await importOrders(env.DB, paste, ctx);
    const again = await importOrders(env.DB, paste, ctx);
    expect(again.created).toEqual([]);
    expect(again.failed.filter((f) => f.error === "이미 등록된 주문입니다.").length).toBe(2);
  });

  it("tells staff which header is missing", async () => {
    const s = await importOrders(env.DB, "주문번호\t수령인\nX\tY", ctx);
    expect(s.missingColumns).toEqual(["주문자 휴대전화"]);
  });

  it("sets tracking numbers for known orders and ignores the rest", async () => {
    await importOrders(env.DB, paste, ctx);
    const t = await importTracking(
      env.DB,
      "주문번호\t송장번호\n20261212-01\t5555-6666-7777\n20261212-02\t888899990000\n20261212-04\t5555-6666-7777\nNOPE\t123456789",
      { staff: "s" },
    );
    expect(t.updated).toBe(1);
    expect(t.failed).toEqual([{ orderNo: "20261212-04", line: 4, error: "다른 주문에 이미 있는 송장번호입니다." }]);
    const [o] = await listOrders(env.DB, { q: "555566667777" });
    expect(o!.order_no).toBe("20261212-01");
  });
});
