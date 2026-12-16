import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import QRCode from "qrcode";
import { z } from "zod";
import { CATALOG, findProduct } from "./catalog.ts";
import type { Config } from "./config.ts";
import { checkLink } from "./delivery/link.ts";
import { MemoryMailer, type Mailer } from "./delivery/mailer.ts";
import type { DeliveryWorker } from "./delivery/worker.ts";
import { createCharge } from "./pix/charges.ts";
import { PaymentNotification, SIGNATURE_HEADER, sign, verifySignature } from "./pix/webhook.ts";
import type { Order, Store } from "./store.ts";

export interface Deps {
  config: Config;
  store: Store;
  mailer: Mailer;
  worker: DeliveryWorker;
  now?: () => Date;
}

const NewOrder = z.object({
  productId: z.string(),
  email: z.string().trim().toLowerCase().pipe(z.email()),
});

const FILES = new URL("../files/", import.meta.url);
const PAGE = new URL("../public/index.html", import.meta.url);

export function createApp(deps: Deps) {
  const { config, store, worker } = deps;
  const now = deps.now ?? (() => new Date());
  const app = new Hono();
  const page = readFileSync(PAGE, "utf8");

  app.get("/", (c) => c.html(page));
  app.get("/api/config", (c) => c.json({ mock: config.mock, merchant: config.MERCHANT_NAME }));
  app.get("/api/products", (c) => c.json(CATALOG.map(({ file: _file, ...p }) => p)));

  app.post("/api/orders", async (c) => {
    const body = NewOrder.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Informe um produto e um e-mail válido." }, 400);
    const product = findProduct(body.data.productId);
    if (!product) return c.json({ error: "Produto não encontrado." }, 404);

    const created = now();
    const charge = createCharge(
      { key: config.PIX_KEY, merchantName: config.MERCHANT_NAME, merchantCity: config.MERCHANT_CITY },
      product.priceCents,
    );
    const order = store.createOrder({
      id: randomUUID(),
      productId: product.id,
      email: body.data.email,
      amountCents: product.priceCents,
      txid: charge.txid,
      brcode: charge.brcode,
      createdAt: created.toISOString(),
      expiresAt: new Date(created.getTime() + config.CHARGE_MINUTES * 60_000).toISOString(),
    });
    return c.json(await publicOrder(order), 201);
  });

  app.get("/api/orders/:id", async (c) => {
    const order = store.getOrder(c.req.param("id"));
    if (!order) return c.json({ error: "Pedido não encontrado." }, 404);
    return c.json(await publicOrder(order));
  });

  /** The provider calls this when a Pix is paid. Signature first, then parsing, then the order. */
  app.post("/webhooks/pix", async (c) => {
    const raw = await c.req.text();
    if (!verifySignature(raw, c.req.header(SIGNATURE_HEADER), config.WEBHOOK_SECRET)) return c.json({ error: "invalid signature" }, 401);
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return c.json({ error: "invalid json" }, 400);
    }
    const event = PaymentNotification.safeParse(json);
    if (!event.success) return c.json({ error: "invalid payload" }, 400);
    const result = store.applyPayment(event.data, now());
    // 200 for every business outcome (duplicate, unknown charge, wrong amount): retrying the
    // same notification would not change the answer, so the provider should stop sending it.
    return c.json({ result });
  });

  app.get("/download/:token", (c) => {
    const check = checkLink(c.req.param("token"), config.DOWNLOAD_SECRET, now());
    if (!check.ok)
      return c.text(
        check.reason === "expired" ? "Este link expirou. Responda o e-mail para receber um novo." : "Link inválido.",
        check.reason === "expired" ? 410 : 403,
      );
    const order = store.getOrder(check.orderId);
    const product = order && findProduct(order.productId);
    if (!order || !product) return c.text("Link inválido.", 403);
    if (!store.takeDownload(order.id, config.DOWNLOAD_LIMIT)) return c.text("Este link já atingiu o limite de downloads.", 410);
    const file = readFileSync(new URL(product.file, FILES));
    return c.body(file, 200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${product.file}"`,
      "Cache-Control": "no-store",
    });
  });

  if (config.mock) {
    /** Stands in for the bank: signs a notification like a provider would and sends it through the real webhook. */
    app.post("/api/simulate/pay/:id", async (c) => {
      const order = store.getOrder(c.req.param("id"));
      if (!order) return c.json({ error: "Pedido não encontrado." }, 404);
      const extra = z
        .object({ amountCents: z.number().int().positive().optional(), eventId: z.string().optional() })
        .parse(await c.req.json().catch(() => ({})));
      const raw = JSON.stringify({
        eventId: extra.eventId ?? `evt_${randomUUID()}`,
        txid: order.txid,
        amountCents: extra.amountCents ?? order.amountCents,
        paidAt: now().toISOString(),
      });
      const res = await app.request("/webhooks/pix", {
        method: "POST",
        body: raw,
        headers: { [SIGNATURE_HEADER]: sign(raw, config.WEBHOOK_SECRET) },
      });
      const answer = (await res.json()) as { result?: string };
      await worker.runOnce(now());
      return c.json({ webhookStatus: res.status, result: answer.result });
    });

    app.get("/api/simulate/inbox/:id", (c) => {
      const order = store.getOrder(c.req.param("id"));
      const mailer = deps.mailer;
      if (!order || !(mailer instanceof MemoryMailer)) return c.json([]);
      return c.json(
        mailer.sent
          .filter((e) => e.idempotencyKey === `delivery/${order.id}`)
          .map(({ to, subject, text, html }) => ({ to, subject, text, html })),
      );
    });
  }

  async function publicOrder(order: Order) {
    const product = findProduct(order.productId)!;
    return {
      id: order.id,
      status: order.status,
      product: product.title,
      amountCents: order.amountCents,
      emailHint: order.email.replace(/^(.).*(@.*)$/, "$1***$2"),
      expiresAt: order.expiresAt,
      paidAt: order.paidAt,
      deliveredAt: order.deliveredAt,
      brcode: order.status === "pending" ? order.brcode : null,
      qrSvg: order.status === "pending" ? await QRCode.toString(order.brcode, { type: "svg", margin: 1, errorCorrectionLevel: "M" }) : null,
      delivery: store.outboxState(order.id) ?? null,
    };
  }

  return app;
}
