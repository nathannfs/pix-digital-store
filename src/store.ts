import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type OrderStatus = "pending" | "paid" | "expired";

export interface Order {
  id: string;
  productId: string;
  email: string;
  amountCents: number;
  status: OrderStatus;
  txid: string;
  brcode: string;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
  deliveredAt: string | null;
  downloads: number;
}

export interface PaymentEvent {
  /** The provider's id for this notification. The same payment can be notified more than once. */
  eventId: string;
  txid: string;
  amountCents: number;
  paidAt: string;
}

export type PaymentResult = "paid" | "duplicate" | "already_paid" | "unknown_charge" | "amount_mismatch";

export interface OutboxMessage {
  id: number;
  kind: "delivery_email";
  orderId: string;
  attempts: number;
}

/**
 * One SQLite file (node:sqlite), four tables:
 * - orders: one row per checkout, with the Pix charge (txid + BR Code) inside it.
 * - payment_events: every webhook we accepted, keyed by the provider's event id, so a retried
 *   notification is recognised by a single insert.
 * - outbox: work that must happen after a payment (the delivery e-mail). It is written in the same
 *   transaction that marks the order as paid, so "paid but never delivered" cannot happen even if
 *   the process dies right after the commit.
 * - mismatches: payments that did not match their charge, kept for a human to look at.
 */
export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      pragma journal_mode = wal;
      pragma foreign_keys = on;
      create table if not exists orders (
        id text primary key,
        product_id text not null,
        email text not null,
        amount_cents integer not null check (amount_cents > 0),
        status text not null check (status in ('pending', 'paid', 'expired')),
        txid text not null unique,
        brcode text not null,
        created_at text not null,
        expires_at text not null,
        paid_at text,
        delivered_at text,
        downloads integer not null default 0
      );
      create table if not exists payment_events (
        event_id text primary key,
        txid text not null,
        amount_cents integer not null,
        received_at text not null
      );
      create table if not exists outbox (
        id integer primary key autoincrement,
        kind text not null,
        order_id text not null references orders(id),
        attempts integer not null default 0,
        next_attempt_at text not null,
        sent_at text,
        dead_at text,
        last_error text,
        unique (kind, order_id)
      );
      create table if not exists mismatches (
        id integer primary key autoincrement,
        event_id text not null,
        txid text not null,
        expected_cents integer,
        received_cents integer not null,
        at text not null
      );
    `);
  }

  createOrder(order: Omit<Order, "status" | "paidAt" | "deliveredAt" | "downloads">): Order {
    this.db
      .prepare(
        `insert into orders (id, product_id, email, amount_cents, status, txid, brcode, created_at, expires_at)
         values (?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
      )
      .run(order.id, order.productId, order.email, order.amountCents, order.txid, order.brcode, order.createdAt, order.expiresAt);
    return this.getOrder(order.id)!;
  }

  getOrder(id: string): Order | undefined {
    const row = this.db.prepare("select * from orders where id = ?").get(id);
    return row ? toOrder(row) : undefined;
  }

  /**
   * Applies one payment notification, all or nothing. The steps run inside one transaction:
   * record the event (a repeat stops here), find the charge, check the amount, mark the order
   * paid and queue the delivery e-mail.
   */
  applyPayment(event: PaymentEvent, now: Date): PaymentResult {
    return this.transaction(() => {
      const inserted = this.db
        .prepare("insert or ignore into payment_events (event_id, txid, amount_cents, received_at) values (?, ?, ?, ?)")
        .run(event.eventId, event.txid, event.amountCents, now.toISOString());
      if (inserted.changes === 0) return "duplicate";

      const row = this.db.prepare("select * from orders where txid = ?").get(event.txid);
      if (!row) return "unknown_charge";
      const order = toOrder(row);

      if (event.amountCents !== order.amountCents) {
        this.db
          .prepare("insert into mismatches (event_id, txid, expected_cents, received_cents, at) values (?, ?, ?, ?, ?)")
          .run(event.eventId, event.txid, order.amountCents, event.amountCents, now.toISOString());
        return "amount_mismatch";
      }
      if (order.status === "paid") return "already_paid";

      // An expired order that still gets paid is delivered anyway: the money arrived, and
      // refusing it would mean a manual refund. The expiry only stops showing the QR code.
      this.db.prepare("update orders set status = 'paid', paid_at = ? where id = ?").run(event.paidAt, order.id);
      this.db
        .prepare("insert or ignore into outbox (kind, order_id, next_attempt_at) values ('delivery_email', ?, ?)")
        .run(order.id, now.toISOString());
      return "paid";
    });
  }

  /** Pending orders whose charge ran out. Returns how many were expired. */
  expireOverdue(now: Date): number {
    return Number(
      this.db.prepare("update orders set status = 'expired' where status = 'pending' and expires_at <= ?").run(now.toISOString()).changes,
    );
  }

  dueMessages(now: Date, limit = 10): OutboxMessage[] {
    return this.db
      .prepare(
        `select id, kind, order_id, attempts from outbox
         where sent_at is null and dead_at is null and next_attempt_at <= ?
         order by id limit ?`,
      )
      .all(now.toISOString(), limit)
      .map((r) => ({ id: Number(r.id), kind: "delivery_email" as const, orderId: String(r.order_id), attempts: Number(r.attempts) }));
  }

  markSent(message: OutboxMessage, now: Date): void {
    this.transaction(() => {
      this.db
        .prepare("update outbox set sent_at = ?, attempts = attempts + 1, last_error = null where id = ?")
        .run(now.toISOString(), message.id);
      this.db.prepare("update orders set delivered_at = ? where id = ? and delivered_at is null").run(now.toISOString(), message.orderId);
    });
  }

  markFailed(message: OutboxMessage, error: string, nextAttemptAt: Date | null, now: Date): void {
    if (nextAttemptAt) {
      this.db
        .prepare("update outbox set attempts = attempts + 1, last_error = ?, next_attempt_at = ? where id = ?")
        .run(error.slice(0, 500), nextAttemptAt.toISOString(), message.id);
    } else {
      this.db
        .prepare("update outbox set attempts = attempts + 1, last_error = ?, dead_at = ? where id = ?")
        .run(error.slice(0, 500), now.toISOString(), message.id);
    }
  }

  outboxState(orderId: string): { attempts: number; sentAt: string | null; deadAt: string | null; lastError: string | null } | undefined {
    const r = this.db.prepare("select attempts, sent_at, dead_at, last_error from outbox where order_id = ?").get(orderId);
    if (!r) return undefined;
    return {
      attempts: Number(r.attempts),
      sentAt: r.sent_at === null ? null : String(r.sent_at),
      deadAt: r.dead_at === null ? null : String(r.dead_at),
      lastError: r.last_error === null ? null : String(r.last_error),
    };
  }

  /**
   * Counts one download if the order is under the limit. A single conditional update, so two
   * clicks at the same moment cannot both slip past the limit.
   */
  takeDownload(orderId: string, limit: number): boolean {
    const r = this.db
      .prepare("update orders set downloads = downloads + 1 where id = ? and status = 'paid' and downloads < ?")
      .run(orderId, limit);
    return r.changes === 1;
  }

  mismatchCount(): number {
    return Number(this.db.prepare("select count(*) as n from mismatches").get()!.n);
  }

  close(): void {
    this.db.close();
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("begin immediate");
    try {
      const result = work();
      this.db.exec("commit");
      return result;
    } catch (error) {
      this.db.exec("rollback");
      throw error;
    }
  }
}

function toOrder(r: Record<string, unknown>): Order {
  return {
    id: String(r.id),
    productId: String(r.product_id),
    email: String(r.email),
    amountCents: Number(r.amount_cents),
    status: r.status as OrderStatus,
    txid: String(r.txid),
    brcode: String(r.brcode),
    createdAt: String(r.created_at),
    expiresAt: String(r.expires_at),
    paidAt: r.paid_at === null ? null : String(r.paid_at),
    deliveredAt: r.delivered_at === null ? null : String(r.delivered_at),
    downloads: Number(r.downloads),
  };
}
