import {
  base32Decode, base32Encode, decryptSecret, encryptSecret, generateRecoveryCodes, generateSecret, hashRecoveryCode, hotp,
  normalizeRecoveryCode, otpauthUrl, stepAt, totp, verifyTotp,
} from './totp';

// RFC 6238 appendix B: SHA-1, secret "12345678901234567890"
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('base32', () => {
  it('matches the RFC 4648 test vectors', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Encode(Buffer.from('f'))).toBe('MY');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
  });
  it('round-trips random data and ignores spaces, dashes, padding and case', () => {
    const buf = Buffer.from(Array.from({ length: 20 }, (_, i) => (i * 37 + 11) % 256));
    expect(base32Decode(base32Encode(buf)).equals(buf)).toBe(true);
    expect(base32Decode('mzxw 6ytb-oi======').toString()).toBe('foobar');
  });
  it('rejects characters outside the alphabet', () => {
    expect(() => base32Decode('MZXW1')).toThrow(/Invalid base32/);
  });
});

describe('HOTP / TOTP (RFC test vectors)', () => {
  it('HOTP RFC 4226 vectors (6 digits)', () => {
    const secret = Buffer.from('12345678901234567890');
    expect([0, 1, 2, 3, 4].map((c) => hotp(secret, c))).toEqual(['755224', '287082', '359152', '969429', '338314']);
  });
  it('TOTP RFC 6238 vectors (8 digits)', () => {
    expect(totp(RFC_SECRET, 59_000, 8)).toBe('94287082');
    expect(totp(RFC_SECRET, 1111111109_000, 8)).toBe('07081804');
    expect(totp(RFC_SECRET, 1234567890_000, 8)).toBe('89005924');
    expect(totp(RFC_SECRET, 20000000000_000, 8)).toBe('65353130');
  });
  it('computes the time step', () => {
    expect(stepAt(0)).toBe(0);
    expect(stepAt(29_999)).toBe(0);
    expect(stepAt(30_000)).toBe(1);
  });
});

describe('verifyTotp', () => {
  const t = 1_700_000_000_000;
  it('accepts the current code and returns its step', () => {
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, t), t)).toBe(stepAt(t));
  });
  it('tolerates one step of clock drift either way, but not two', () => {
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, t - 30_000), t)).toBe(stepAt(t) - 1);
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, t + 30_000), t)).toBe(stepAt(t) + 1);
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, t - 60_000), t)).toBeNull();
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, t + 60_000), t)).toBeNull();
  });
  it('rejects wrong, malformed and empty codes; ignores spaces', () => {
    expect(verifyTotp(RFC_SECRET, '000000', t)).toBeNull();
    expect(verifyTotp(RFC_SECRET, '12345', t)).toBeNull();
    expect(verifyTotp(RFC_SECRET, 'abcdef', t)).toBeNull();
    expect(verifyTotp(RFC_SECRET, '', t)).toBeNull();
    const code = totp(RFC_SECRET, t);
    expect(verifyTotp(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, t)).toBe(stepAt(t));
  });
  it('a code from another secret does not verify', () => {
    expect(verifyTotp(generateSecret(), totp(RFC_SECRET, t), t)).toBeNull();
  });
});

describe('secrets and URLs', () => {
  it('generates 160-bit secrets that authenticator apps accept', () => {
    const s = generateSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(s)).toHaveLength(20);
    expect(generateSecret()).not.toBe(s);
  });
  it('builds a standard otpauth URL with escaped label parts', () => {
    const u = otpauthUrl('ABCDEF234567', 'lee@example.test', 'ITSM Platform');
    expect(u).toBe('otpauth://totp/ITSM%20Platform:lee%40example.test?secret=ABCDEF234567&issuer=ITSM%20Platform&algorithm=SHA1&digits=6&period=30');
  });
});

describe('recovery codes', () => {
  it('are unique, well-formed and hashed regardless of formatting', () => {
    const codes = generateRecoveryCodes(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    const c = codes[0];
    expect(hashRecoveryCode(c)).toBe(hashRecoveryCode(c.toUpperCase().replace(/-/g, ' ')));
    expect(hashRecoveryCode(c)).not.toBe(hashRecoveryCode(codes[1]));
    expect(normalizeRecoveryCode(' AB-cd ')).toBe('abcd');
  });
});

describe('secret encryption at rest', () => {
  it('round-trips and never stores the plaintext', () => {
    const s = generateSecret();
    const blob = encryptSecret(s);
    expect(blob).not.toContain(s);
    expect(decryptSecret(blob)).toBe(s);
  });
  it('uses a fresh IV each time and detects tampering', () => {
    const s = generateSecret();
    expect(encryptSecret(s)).not.toBe(encryptSecret(s));
    const raw = Buffer.from(encryptSecret(s), 'base64');
    raw[raw.length - 1] ^= 1;
    expect(() => decryptSecret(raw.toString('base64'))).toThrow();
  });
});
