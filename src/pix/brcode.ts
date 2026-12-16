/**
 * Pix "copia e cola" (BR Code): the text a banking app reads from the QR code.
 *
 * It is an EMV QR payload: a list of fields written as ID (2 digits) + length (2 digits) + value,
 * closed by a CRC16 checksum. The layout follows the Banco Central do Brasil BR Code manual.
 * Field 26 says "this is Pix" and carries the receiver's key; field 62/05 carries the txid,
 * which is how the payment comes back to us and is matched to one order.
 */

export interface BrCodeInput {
  /** Receiver's Pix key: e-mail, phone, CPF/CNPJ or random key. */
  key: string;
  merchantName: string;
  merchantCity: string;
  amountCents: number;
  /** 1 to 25 letters or digits. Ties the payment to one charge. */
  txid: string;
}

const TXID = /^[A-Za-z0-9]{1,25}$/;

function field(id: string, value: string): string {
  const length = String(value.length).padStart(2, "0");
  if (value.length > 99) throw new Error(`field ${id} is longer than 99 characters`);
  return id + length + value;
}

/** Plain ASCII, upper case: banking apps differ on accents, so the name and city avoid them. */
function ascii(text: string, max: number): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9 ]/g, "")
    .toUpperCase()
    .slice(0, max)
    .trim();
}

/** CRC-16/CCITT-FALSE (polynomial 0x1021, start 0xFFFF), the checksum the BR Code uses. */
export function crc16(text: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(text, "utf8")) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

export function buildBrCode(input: BrCodeInput): string {
  if (!TXID.test(input.txid)) throw new Error("txid must be 1 to 25 letters or digits");
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) throw new Error("amount must be a positive number of cents");

  const account = field("00", "br.gov.bcb.pix") + field("01", input.key);
  const payload =
    field("00", "01") + // payload format version
    field("26", account) + // merchant account: Pix + key
    field("52", "0000") + // merchant category code (not used)
    field("53", "986") + // currency: BRL
    field("54", (input.amountCents / 100).toFixed(2)) +
    field("58", "BR") +
    field("59", ascii(input.merchantName, 25)) +
    field("60", ascii(input.merchantCity, 15)) +
    field("62", field("05", input.txid)) +
    "6304"; // CRC field id + length; the checksum covers everything up to here
  return payload + crc16(payload);
}

/** Reads a BR Code back into its top-level fields. Used by the tests and by the simulator. */
export function parseBrCode(code: string): Map<string, string> {
  const fields = new Map<string, string>();
  let at = 0;
  while (at < code.length) {
    const id = code.slice(at, at + 2);
    const length = Number(code.slice(at + 2, at + 4));
    fields.set(id, code.slice(at + 4, at + 4 + length));
    at += 4 + length;
  }
  return fields;
}

export function isValidBrCode(code: string): boolean {
  if (code.length < 8) return false;
  return crc16(code.slice(0, -4)) === code.slice(-4);
}
