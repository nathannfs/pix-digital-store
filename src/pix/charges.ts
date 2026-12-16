import { randomBytes } from "node:crypto";
import { buildBrCode } from "./brcode.ts";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/** 25 random letters and digits: the maximum the BR Code allows, so guessing one is hopeless. */
export function newTxid(): string {
  const bytes = randomBytes(25);
  let id = "";
  for (const b of bytes) id += ALPHABET[b % ALPHABET.length];
  return id;
}

export interface ChargeSettings {
  key: string;
  merchantName: string;
  merchantCity: string;
}

/**
 * Creates the Pix charge for one order. Here the BR Code is built locally, which is how a
 * "static with amount" charge works. A real provider (Efí, Mercado Pago, Asaas...) would be
 * called here instead and would return its own BR Code for the same txid and amount.
 */
export function createCharge(settings: ChargeSettings, amountCents: number): { txid: string; brcode: string } {
  const txid = newTxid();
  return { txid, brcode: buildBrCode({ ...settings, amountCents, txid }) };
}
