import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Download links that carry their own proof: orderId and expiry, signed with a server secret.
 * Nothing to store per link; changing the secret invalidates every link at once.
 * Format: base64url(orderId.expiresAtSeconds).signature
 */
export function signLink(orderId: string, expiresAt: Date, secret: string): string {
  const payload = Buffer.from(`${orderId}.${Math.floor(expiresAt.getTime() / 1000)}`).toString("base64url");
  return `${payload}.${mac(payload, secret)}`;
}

export type LinkCheck = { ok: true; orderId: string } | { ok: false; reason: "malformed" | "bad_signature" | "expired" };

export function checkLink(token: string, secret: string, now: Date): LinkCheck {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return { ok: false, reason: "malformed" };
  const expected = Buffer.from(mac(payload, secret));
  const received = Buffer.from(signature);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return { ok: false, reason: "bad_signature" };
  const [orderId, seconds] = Buffer.from(payload, "base64url").toString().split(".");
  if (!orderId || !seconds) return { ok: false, reason: "malformed" };
  if (Number(seconds) * 1000 <= now.getTime()) return { ok: false, reason: "expired" };
  return { ok: true, orderId };
}

function mac(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}
