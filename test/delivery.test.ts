import assert from "node:assert/strict";
import { test } from "node:test";
import { checkLink, signLink } from "../src/delivery/link.ts";
import { backoff } from "../src/delivery/worker.ts";
import { setup } from "./helpers.ts";

async function paidOrder(t: ReturnType<typeof setup>) {
  const { body } = await t.order();
  const order = t.store.getOrder(body.id)!;
  await t.notify({ eventId: "e-" + body.id, txid: order.txid, amountCents: order.amountCents, paidAt: t.now().toISOString() });
  return body.id as string;
}

test("when the mail service fails, the e-mail is retried later with backoff and then sent once", async () => {
  const t = setup();
  const id = await paidOrder(t);
  t.mailer.failNext = 2;

  assert.equal(await t.worker.runOnce(t.now()), 0);
  assert.equal(t.store.outboxState(id)!.attempts, 1);
  assert.equal(await t.worker.runOnce(t.now()), 0, "not due yet");

  t.advance(backoff(0));
  assert.equal(await t.worker.runOnce(t.now()), 0);
  t.advance(backoff(1));
  assert.equal(await t.worker.runOnce(t.now()), 1);
  assert.equal(t.mailer.sent.length, 1);
  assert.equal(t.store.outboxState(id)!.attempts, 3);
});

test("after the last attempt the message is parked, not retried forever", async () => {
  const t = setup();
  const id = await paidOrder(t);
  t.mailer.failNext = 100;
  for (let i = 0; i < 12; i++) {
    await t.worker.runOnce(t.now());
    t.advance(3_600_000);
  }
  const state = t.store.outboxState(id)!;
  assert.equal(state.attempts, 8);
  assert.ok(state.deadAt);
  assert.match(state.lastError!, /unavailable/);
});

test("backoff doubles and is capped at one hour", () => {
  assert.equal(backoff(0), 30_000);
  assert.equal(backoff(1), 60_000);
  assert.equal(backoff(20), 3_600_000);
});

test("download links: valid, tampered, expired", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  const token = signLink("order-1", new Date(now.getTime() + 60_000), "secret-secret-secret");
  assert.deepEqual(checkLink(token, "secret-secret-secret", now), { ok: true, orderId: "order-1" });
  assert.deepEqual(checkLink(token, "other-secret-secret", now), { ok: false, reason: "bad_signature" });
  const [payload, sig] = token.split(".");
  const forged = Buffer.from("order-2.9999999999").toString("base64url") + "." + sig;
  assert.equal(checkLink(forged, "secret-secret-secret", now).ok, false);
  assert.deepEqual(checkLink(token, "secret-secret-secret", new Date(now.getTime() + 61_000)), { ok: false, reason: "expired" });
  assert.deepEqual(checkLink(payload!, "secret-secret-secret", now), { ok: false, reason: "malformed" });
});

test("the e-mailed link downloads the file, up to the limit", async () => {
  const t = setup();
  await paidOrder(t);
  await t.worker.runOnce(t.now());
  const link = t.mailer.sent[0]!.text.match(/https?:\/\/\S+/)![0];
  const path = new URL(link).pathname;

  const first = await t.app.request(path);
  assert.equal(first.status, 200);
  assert.match(first.headers.get("content-disposition")!, /planilha-precificacao\.csv/);
  assert.match(await first.text(), /horas faturaveis/);

  for (let i = 1; i < t.config.DOWNLOAD_LIMIT; i++) assert.equal((await t.app.request(path)).status, 200);
  assert.equal((await t.app.request(path)).status, 410);
});

test("a link for an unpaid order downloads nothing", async () => {
  const t = setup();
  const { body } = await t.order();
  const token = signLink(body.id, new Date(t.now().getTime() + 60_000), t.config.DOWNLOAD_SECRET);
  assert.equal((await t.app.request(`/download/${token}`)).status, 410);
});
