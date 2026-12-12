export interface EventInput {
  type: string;
  actor: string;
  orderId?: string | null;
  messageId?: string | null;
  cardId?: string | null;
  detail?: Record<string, unknown>;
}

export function eventStatement(db: D1Database, e: EventInput, now = Date.now()): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO events (type, actor, order_id, message_id, card_id, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(e.type, e.actor, e.orderId ?? null, e.messageId ?? null, e.cardId ?? null, e.detail ? JSON.stringify(e.detail) : null, now);
}
