import { serve } from "@hono/node-server";
import { loadConfig } from "./config.ts";
import { MemoryMailer, ResendMailer } from "./delivery/mailer.ts";
import { DeliveryWorker } from "./delivery/worker.ts";
import { createApp } from "./server.ts";
import { Store } from "./store.ts";

const config = loadConfig();
const store = new Store(config.DB_PATH);
const mailer = config.RESEND_API_KEY && !config.mock ? new ResendMailer(config.RESEND_API_KEY, config.MAIL_FROM) : new MemoryMailer();
const worker = new DeliveryWorker(store, mailer, {
  publicUrl: config.PUBLIC_URL,
  downloadSecret: config.DOWNLOAD_SECRET,
  downloadHours: config.DOWNLOAD_HOURS,
  downloadLimit: config.DOWNLOAD_LIMIT,
});
const stopWorker = worker.start();
const app = createApp({ config, store, mailer, worker });

const server = serve({ fetch: app.fetch, port: config.PORT }, (info) => {
  console.log(
    `pix-digital-store on http://localhost:${info.port} (${config.mock ? "mock mode: simulated payments and e-mails" : "live mode"})`,
  );
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopWorker();
    server.close(() => {
      store.close();
      process.exit(0);
    });
  });
}
