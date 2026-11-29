/**
 * Time-based one-time passwords (RFC 6238) and the small crypto helpers MFA needs.
 * Pure functions, no I/O: deterministic and unit-testable. Uses only Node's crypto.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';

// ───────── base32 (RFC 4648), the encoding authenticator apps expect ─────────
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('Invalid base32 character');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

// ───────── HOTP / TOTP ─────────
export const STEP_SECONDS = 30;
export const DIGITS = 6;

export function hotp(secret: Buffer, counter: number, digits = DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', secret).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** The time step (counter) a moment falls in. */
export const stepAt = (ms: number, stepSeconds = STEP_SECONDS) => Math.floor(ms / 1000 / stepSeconds);

export const totp = (secretB32: string, ms: number, digits = DIGITS) => hotp(base32Decode(secretB32), stepAt(ms), digits);

const safeEq = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Check a code against the current step and `window` steps either side (clock drift).
 * Returns the matched step, or null. Callers store the matched step and reject anything not newer,
 * so a captured code cannot be replayed.
 */
export function verifyTotp(secretB32: string, code: string, ms: number, window = 1): number | null {
  const c = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const secret = base32Decode(secretB32);
  const now = stepAt(ms);
  let matched: number | null = null;
  // evaluate every candidate (no early exit) so timing does not reveal which step matched
  for (let w = -window; w <= window; w++) {
    if (safeEq(hotp(secret, now + w), c)) matched = now + w;
  }
  return matched;
}

export const generateSecret = () => base32Encode(randomBytes(20)); // 160 bits, as recommended by RFC 4226

export function otpauthUrl(secretB32: string, account: string, issuer: string): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

// ───────── recovery codes ─────────
const RC_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alikes (i, l, o, 0, 1)

/** e.g. "k3m9-x7qa-b2nd": 12 characters, about 59 bits. Shown once; only a hash is stored. */
export function generateRecoveryCodes(count = 10): string[] {
  return Array.from({ length: count }, () => {
    const bytes = randomBytes(12);
    const chars = Array.from(bytes, (b) => RC_ALPHABET[b % RC_ALPHABET.length]).join('');
    return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  });
}

export const normalizeRecoveryCode = (c: string) => c.toLowerCase().replace(/[^a-z0-9]/g, '');
export const hashRecoveryCode = (c: string) => createHash('sha256').update(normalizeRecoveryCode(c)).digest('hex');

// ───────── encrypting the shared secret at rest (AES-256-GCM) ─────────
function key(): Buffer {
  const raw = process.env.MFA_ENCRYPTION_KEY ?? `derived:${process.env.JWT_REFRESH_SECRET ?? 'dev-only-key'}`;
  return createHash('sha256').update(raw).digest(); // any passphrase -> 32 bytes
}

/** Output: base64(iv ‖ tag ‖ ciphertext). A fresh random IV per message. */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

export function decryptSecret(blob: string): string {
  const b = Buffer.from(blob, 'base64');
  const d = createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
