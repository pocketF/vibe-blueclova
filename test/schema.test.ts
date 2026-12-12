import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const now = Date.now();

async function seedOrder(id: string, tracking: string | null = null) {
  await env.DB.prepare(
    `INSERT INTO orders (id, order_no, recipient_name, tracking_no, created_at, created_by)
     VALUES (?, ?, '김받는', ?, ?, 'staff@test')`,
  )
    .bind(id, `ORD-${id}`, tracking, now)
    .run();
}

async function seedCards(batchId: string, n: number) {
  await env.DB.prepare(
    `INSERT INTO card_batches (id, quantity, created_at, created_by) VALUES (?, ?, ?, 'staff@test')`,
  )
    .bind(batchId, n, now)
    .run();
  for (let i = 0; i < n; i++) {
    await env.DB.prepare(
      `INSERT INTO cards (id, batch_id, qr_token, short_code, created_at) VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(`${batchId}-c${i}`, batchId, `${batchId}-tok${i}`, `${batchId}-sc${i}`, now)
      .run();
  }
}

describe("schema rules", () => {
  it("one message per order", async () => {
    await seedOrder("o1");
    const insert = (id: string, h: string) =>
      env.DB.prepare(
        `INSERT INTO messages (id, order_id, upload_token_hash, created_at, updated_at) VALUES (?, 'o1', ?, ?, ?)`,
      )
        .bind(id, h, now, now)
        .run();
    await insert("m1", "h1");
    await expect(insert("m2", "h2")).rejects.toThrow(/UNIQUE/);
  });

  it("tracking numbers are unique", async () => {
    await seedOrder("o2", "123456789012");
    await expect(seedOrder("o3", "123456789012")).rejects.toThrow(/UNIQUE/);
  });

  it("an order can have only one live card; replacing voids the old one", async () => {
    await seedOrder("o4");
    await seedCards("b1", 2);
    const link = (card: string) =>
      env.DB.prepare(`UPDATE cards SET status='linked', order_id='o4', linked_at=? WHERE id=?`).bind(now, card).run();
    await link("b1-c0");
    await expect(link("b1-c1")).rejects.toThrow(/UNIQUE/);
    await env.DB.prepare(`UPDATE cards SET status='void', voided_at=? WHERE id='b1-c0'`).bind(now).run();
    await link("b1-c1");
  });

  it("a card cannot be linked without an order", async () => {
    await seedCards("b2", 1);
    await expect(env.DB.prepare(`UPDATE cards SET status='linked' WHERE id='b2-c0'`).run()).rejects.toThrow(
      /CHECK/,
    );
  });

  it("media kind must match its storage", async () => {
    await seedOrder("o5");
    await env.DB.prepare(
      `INSERT INTO messages (id, order_id, upload_token_hash, created_at, updated_at) VALUES ('m5','o5','h5',?,?)`,
    )
      .bind(now, now)
      .run();
    const add = (id: string, kind: string, uid: string | null, key: string | null) =>
      env.DB.prepare(
        `INSERT INTO media (id, message_id, kind, stream_uid, r2_key, created_at) VALUES (?, 'm5', ?, ?, ?, ?)`,
      )
        .bind(id, kind, uid, key, now)
        .run();
    await add("v1", "video", "uid1", null);
    await add("a1", "audio", null, "audio/a1.m4a");
    await expect(add("v2", "video", null, "x")).rejects.toThrow(/CHECK/);
    await expect(add("a2", "audio", "uid2", null)).rejects.toThrow(/CHECK/);
  });
});
