import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * The payment notification. Every Pix provider has its own format and its own way of proving
 * the call is genuine (HMAC header, mTLS, or "call us back to confirm"). This project uses the
 * common HMAC shape: the provider signs the raw body with a shared secret and sends the result
 * in a header. Adapting to a real provider means changing this file, not the order logic.
 */
export const PaymentNotification = z.object({
  eventId: z.string().min(1).max(100),
  txid: z.string().regex(/^[A-Za-z0-9]{1,25}$/),
  amountCents: z.number().int().positive(),
  paidAt: z.string().datetime(),
});

export const SIGNATURE_HEADER = "x-pix-signature";

export function sign(rawBody: string, secret: string): string {
  return "sha256=" + createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
}

/** Constant-time comparison over the exact bytes received, before anything is parsed. */
export function verifySignature(rawBody: string, header: string | undefined, secret: string): boolean {
  if (!header) return false;
  const expected = Buffer.from(sign(rawBody, secret));
  const received = Buffer.from(header);
  return expected.length === received.length && timingSafeEqual(expected, received);
}
