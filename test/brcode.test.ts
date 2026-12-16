import assert from "node:assert/strict";
import { test } from "node:test";
import { buildBrCode, crc16, isValidBrCode, parseBrCode } from "../src/pix/brcode.ts";

test("crc16 matches the CRC-16/CCITT-FALSE check value", () => {
  assert.equal(crc16("123456789"), "29B1");
});

test("the BR Code carries the key, amount, merchant and txid, and its checksum is valid", () => {
  const code = buildBrCode({
    key: "loja@exemplo.com.br",
    merchantName: "Estúdio Exemplo",
    merchantCity: "Ribeirão Preto",
    amountCents: 4700,
    txid: "ABC123xyz",
  });
  assert.ok(isValidBrCode(code));
  const f = parseBrCode(code);
  assert.equal(f.get("00"), "01");
  assert.equal(f.get("53"), "986");
  assert.equal(f.get("54"), "47.00");
  assert.equal(f.get("58"), "BR");
  assert.equal(f.get("59"), "ESTUDIO EXEMPLO");
  assert.equal(f.get("60"), "RIBEIRAO PRETO");
  const account = parseBrCode(f.get("26")!);
  assert.equal(account.get("00"), "br.gov.bcb.pix");
  assert.equal(account.get("01"), "loja@exemplo.com.br");
  assert.equal(parseBrCode(f.get("62")!).get("05"), "ABC123xyz");
});

test("one changed character breaks the checksum", () => {
  const code = buildBrCode({ key: "k@x.com", merchantName: "A", merchantCity: "B", amountCents: 100, txid: "T1" });
  assert.ok(!isValidBrCode(code.replace("1.00", "9.00")));
});

test("invalid txid and amount are refused", () => {
  const base = { key: "k@x.com", merchantName: "A", merchantCity: "B" };
  assert.throws(() => buildBrCode({ ...base, amountCents: 100, txid: "has-dash" }));
  assert.throws(() => buildBrCode({ ...base, amountCents: 0, txid: "T1" }));
  assert.throws(() => buildBrCode({ ...base, amountCents: 10.5, txid: "T1" }));
});
