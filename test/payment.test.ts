import assert from "node:assert/strict";
import { test } from "node:test";
import { isValidBrCode, parseBrCode } from "../src/pix/brcode.ts";
import { setup } from "./helpers.ts";

test("checkout creates a pending order with a valid Pix code for the product price", async () => {
  const t = setup();
  const { status, body } = await t.order("guia-agenda");
  assert.equal(status, 201);
  assert.equal(body.status, "pending");
  assert.ok(isValidBrCode(body.brcode));
  assert.equal(parseBrCode(body.brcode).get("54"), "47.00");
  assert.match(body.qrSvg, /^<svg/);
  assert.equal(body.emailHint, "c***@exemplo.com");
});

test("checkout refuses a bad e-mail and an unknown product", async () => {
  const t = setup();
  assert.equal((await t.order("planilha-precos", "not-an-email")).status, 400);
  assert.equal((await t.order("nope")).status, 404);
});

test("a webhook with a wrong signature is rejected before anything changes", async () => {
  const t = setup();
  const { body } = await t.order();
  const order = t.store.getOrder(body.id)!;
  const res = await t.notify(
    { eventId: "e1", txid: order.txid, amountCents: order.amountCents, paidAt: t.now().toISOString() },
    "another-secret-1234567",
  );
  assert.equal(res.status, 401);
  assert.equal(t.store.getOrder(body.id)!.status, "pending");
});

test("payment marks the order paid and queues exactly one delivery, even if notified twice", async () => {
  const t = setup();
  const { body } = await t.order();
  const order = t.store.getOrder(body.id)!;
  const event = { eventId: "evt_1", txid: order.txid, amountCents: order.amountCents, paidAt: t.now().toISOString() };

  assert.equal((await t.notify(event)).body.result, "paid");
  assert.equal((await t.notify(event)).body.result, "duplicate");
  assert.equal((await t.notify({ ...event, eventId: "evt_2" })).body.result, "already_paid");

  assert.equal(await t.worker.runOnce(t.now()), 1);
  assert.equal(await t.worker.runOnce(t.now()), 0);
  assert.equal(t.mailer.sent.length, 1);
  assert.equal(t.mailer.sent[0]!.to, "cliente@exemplo.com");
  assert.ok(t.store.getOrder(body.id)!.deliveredAt);
});

test("a payment with the wrong amount does not release the file and is kept for review", async () => {
  const t = setup();
  const { body } = await t.order();
  const order = t.store.getOrder(body.id)!;
  const res = await t.notify({ eventId: "e1", txid: order.txid, amountCents: 100, paidAt: t.now().toISOString() });
  assert.equal(res.body.result, "amount_mismatch");
  assert.equal(t.store.getOrder(body.id)!.status, "pending");
  assert.equal(t.store.mismatchCount(), 1);
  assert.equal(await t.worker.runOnce(t.now()), 0);
});

test("an unknown txid is answered 200 so the provider stops retrying, and nothing changes", async () => {
  const t = setup();
  const res = await t.notify({ eventId: "e1", txid: "UNKNOWN1", amountCents: 100, paidAt: t.now().toISOString() });
  assert.equal(res.status, 200);
  assert.equal(res.body.result, "unknown_charge");
});

test("unpaid orders expire, and a late payment is still delivered", async () => {
  const t = setup();
  const { body } = await t.order();
  t.advance(31 * 60_000);
  await t.worker.runOnce(t.now());
  assert.equal(t.store.getOrder(body.id)!.status, "expired");

  const order = t.store.getOrder(body.id)!;
  assert.equal(
    (await t.notify({ eventId: "late", txid: order.txid, amountCents: order.amountCents, paidAt: t.now().toISOString() })).body.result,
    "paid",
  );
  assert.equal(await t.worker.runOnce(t.now()), 1);
});

test("the simulator goes through the real signed webhook", async () => {
  const t = setup();
  const { body } = await t.order();
  const res = await t.app.request(`/api/simulate/pay/${body.id}`, { method: "POST", body: "{}" });
  const answer = (await res.json()) as Record<string, unknown>;
  assert.equal(answer.webhookStatus, 200);
  assert.equal(answer.result, "paid");
  const inbox = (await (await t.app.request(`/api/simulate/inbox/${body.id}`)).json()) as unknown[];
  assert.equal(inbox.length, 1);
});
