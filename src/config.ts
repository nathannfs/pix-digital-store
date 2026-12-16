import { z } from "zod";

/**
 * Everything comes from the environment. With nothing set, the store runs in mock mode:
 * Pix charges are generated locally, a "simulate payment" button stands in for the bank,
 * and e-mails are kept in memory and shown on the page instead of being sent.
 */
const Env = z.object({
  PORT: z.coerce.number().int().default(3000),
  PUBLIC_URL: z.string().url().default("http://localhost:3000"),
  DB_PATH: z.string().default("data/store.db"),
  PIX_KEY: z.string().default("loja@exemplo.com.br"),
  MERCHANT_NAME: z.string().default("Estudio Exemplo"),
  MERCHANT_CITY: z.string().default("Ribeirao Preto"),
  CHARGE_MINUTES: z.coerce.number().int().positive().default(30),
  WEBHOOK_SECRET: z.string().min(16).default("dev-webhook-secret-change-me"),
  DOWNLOAD_SECRET: z.string().min(16).default("dev-download-secret-change-me"),
  DOWNLOAD_HOURS: z.coerce.number().int().positive().default(72),
  DOWNLOAD_LIMIT: z.coerce.number().int().positive().default(5),
  RESEND_API_KEY: z.string().optional(),
  MAIL_FROM: z.string().default("Loja Exemplo <loja@exemplo.com.br>"),
  MOCK: z.enum(["0", "1"]).optional(),
});

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const e = Env.parse(env);
  return {
    ...e,
    /** Mock e-mail and the payment simulator unless a real mail key is set (or MOCK=1 forces it). */
    mock: e.MOCK === "1" || (e.MOCK !== "0" && !e.RESEND_API_KEY),
  };
}
