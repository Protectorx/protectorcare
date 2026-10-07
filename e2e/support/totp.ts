// RFC 6238 TOTP (SHA-1, 30 s, 6 digits) — what Supabase Auth's TOTP factor verifies.
import { createHmac } from "node:crypto";

function base32Decode(s: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = s.replace(/=+$/, "").replace(/\s/g, "").toUpperCase();
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) throw new Error(`bad base32 char ${ch}`);
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}

export function totp(secret: string, at = Date.now(), step = 30): string {
  const counter = Math.floor(at / 1000 / step);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const off = h[h.length - 1] & 0xf;
  const code = ((h.readUInt32BE(off) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
  return code;
}

/** A code that will stay valid for at least `minMs` (waits out the tail of the current window). */
export async function freshTotp(secret: string, minMs = 5000): Promise<string> {
  const left = 30_000 - (Date.now() % 30_000);
  if (left < minMs) await new Promise((r) => setTimeout(r, left + 250));
  return totp(secret);
}

const lastWindow = new Map<string, number>();
/** A code from a 30 s window not used before for this secret (Auth rejects a replayed code). */
export async function unusedTotp(secret: string, minMs = 5000): Promise<string> {
  for (;;) {
    const win = Math.floor(Date.now() / 30_000);
    const left = 30_000 - (Date.now() % 30_000);
    if (lastWindow.get(secret) !== win && left >= minMs) { lastWindow.set(secret, win); return totp(secret); }
    await new Promise((r) => setTimeout(r, left + 250));
  }
}
