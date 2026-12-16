import { loadConfig } from "../src/config.ts";
import { MemoryMailer } from "../src/delivery/mailer.ts";
import { DeliveryWorker } from "../src/delivery/worker.ts";
import { sign, SIGNATURE_HEADER } from "../src/pix/webhook.ts";
import { createApp } from "../src/server.ts";
import { Store } from "../src/store.ts";

export function setup(start = new Date("2026-12-16T12:00:00Z")) {
  let clock = start;
  const config = loadConfig({ MOCK: "1", DB_PATH: ":memory:" } as NodeJS.ProcessEnv);
  const store = new Store(":memory:");
  const mailer = new MemoryMailer();
  const worker = new DeliveryWorker(store, mailer, {
    publicUrl: config.PUBLIC_URL,
    downloadSecret: config.DOWNLOAD_SECRET,
    downloadHours: config.DOWNLOAD_HOURS,
    downloadLimit: config.DOWNLOAD_LIMIT,
  });
  const app = createApp({ config, store, mailer, worker, now: () => clock });

  return {
    app,
    store,
    mailer,
    worker,
    config,
    now: () => clock,
    advance(ms: number) {
      clock = new Date(clock.getTime() + ms);
    },
    async order(productId = "planilha-precos", email = "cliente@exemplo.com") {
      const res = await app.request("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productId, email }),
      });
      return { status: res.status, body: (await res.json()) as Record<string, any> };
    },
    async notify(payload: object, secret = config.WEBHOOK_SECRET) {
      const raw = JSON.stringify(payload);
      const res = await app.request("/webhooks/pix", { method: "POST", body: raw, headers: { [SIGNATURE_HEADER]: sign(raw, secret) } });
      return { status: res.status, body: (await res.json()) as Record<string, any> };
    },
  };
}
