import { findProduct } from "../catalog.ts";
import type { Store, OutboxMessage } from "../store.ts";
import { signLink } from "./link.ts";
import type { Mailer } from "./mailer.ts";

export interface WorkerSettings {
  publicUrl: string;
  downloadSecret: string;
  downloadHours: number;
  downloadLimit: number;
  maxAttempts?: number;
}

/** 30 s, 1 min, 2 min, 4 min... capped at 1 h. A mail service that is down for a while is fine. */
export function backoff(attempts: number): number {
  return Math.min(30_000 * 2 ** attempts, 3_600_000);
}

/**
 * Reads the outbox and sends what is due. Runs on a timer in the same process; because the
 * outbox lives in the database, a crash or a deploy only delays the e-mail, it never loses it.
 * Each run also expires charges that ran out.
 */
export class DeliveryWorker {
  private readonly store: Store;
  private readonly mailer: Mailer;
  private readonly settings: WorkerSettings;
  private running = false;

  constructor(store: Store, mailer: Mailer, settings: WorkerSettings) {
    this.store = store;
    this.mailer = mailer;
    this.settings = settings;
  }

  /** One pass. Returns how many e-mails went out. Overlapping calls are skipped. */
  async runOnce(now: Date = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      this.store.expireOverdue(now);
      let sent = 0;
      for (const message of this.store.dueMessages(now)) {
        if (await this.deliver(message, now)) sent++;
      }
      return sent;
    } finally {
      this.running = false;
    }
  }

  start(everyMs = 2000): () => void {
    const timer = setInterval(() => void this.runOnce().catch((e) => console.error("worker", e)), everyMs);
    return () => clearInterval(timer);
  }

  private async deliver(message: OutboxMessage, now: Date): Promise<boolean> {
    const order = this.store.getOrder(message.orderId);
    const product = order && findProduct(order.productId);
    if (!order || !product) {
      this.store.markFailed(message, "order or product not found", null, now);
      return false;
    }
    const expires = new Date(now.getTime() + this.settings.downloadHours * 3_600_000);
    const link = `${this.settings.publicUrl}/download/${signLink(order.id, expires, this.settings.downloadSecret)}`;
    try {
      await this.mailer.send({
        to: order.email,
        subject: `Seu arquivo: ${product.title}`,
        idempotencyKey: `delivery/${order.id}`,
        text: `Pagamento confirmado. Baixe "${product.title}" em ${link}\nO link vale ${this.settings.downloadHours} horas e até ${this.settings.downloadLimit} downloads.`,
        html: `<p>Pagamento confirmado.</p><p><a href="${link}">Baixar ${escapeHtml(product.title)}</a></p><p>O link vale ${this.settings.downloadHours} horas e até ${this.settings.downloadLimit} downloads.</p>`,
      });
      this.store.markSent(message, now);
      return true;
    } catch (error) {
      const attempts = message.attempts + 1;
      const giveUp = attempts >= (this.settings.maxAttempts ?? 8);
      this.store.markFailed(message, String(error), giveUp ? null : new Date(now.getTime() + backoff(message.attempts)), now);
      return false;
    }
  }
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
