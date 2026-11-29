/**
 * Password policy (NIST SP 800-63B style): length and a blocklist matter more than "must contain a symbol".
 * Pure functions so the rules are easy to test. Applied when a password is set or changed, never to the
 * stored hash of an existing password.
 */
import { randomInt } from 'crypto';

export const MIN_LENGTH = 12;
export const MAX_LENGTH = 128;

/** Words that make a password guessable wherever they appear (compared after lower-casing and stripping punctuation). */
const BAD_BASES = [
  'password', 'passw0rd', 'qwerty', 'letmein', 'welcome', 'iloveyou', 'admin', 'administrator', 'changeme', 'trustno1',
  'monkey', 'dragon', 'football', 'baseball', 'sunshine', 'princess', 'master', 'login', 'abc123', 'itsm', 'servicenow',
  'secret', 'azerty', '123456', '111111', '000000',
];

/** Whole-password matches from common leaked lists (normalised). */
const COMMON = new Set([
  'passwordpassword', 'qwertyuiopas', 'qwertyuiop123', 'iloveyou1234', '1q2w3e4r5t6y', '1qaz2wsx3edc', 'zaq12wsxcde3',
  'letmein123456', 'welcome12345', 'abcdefghijkl', 'abcd12345678', 'password1234', 'p4ssw0rd1234', 'administrator1',
]);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function isRepetitiveOrSequential(p: string): boolean {
  const n = norm(p);
  if (new Set(n).size <= 3) return true; // "aaaaaaaaaaaa", "abababababab"
  const runs = ['0123456789', '9876543210', 'abcdefghijklmnopqrstuvwxyz', 'zyxwvutsrqponmlkjihgfedcba', 'qwertyuiopasdfghjklzxcvbnm'];
  return runs.some((r) => n.length > 0 && r.includes(n.slice(0, 8)) && r.includes(n.slice(-8)));
}

/** Returns a list of problems (empty = acceptable). Messages are written for the person choosing the password. */
export function checkPassword(password: string, context: { email?: string; name?: string } = {}): string[] {
  const errs: string[] = [];
  if (typeof password !== 'string' || password.length < MIN_LENGTH) errs.push(`Use at least ${MIN_LENGTH} characters. A short phrase of several words works well.`);
  if (typeof password === 'string' && password.length > MAX_LENGTH) errs.push(`Use at most ${MAX_LENGTH} characters.`);
  if (typeof password !== 'string') return errs;

  const n = norm(password);
  if (COMMON.has(n) || BAD_BASES.some((b) => n.includes(b))) errs.push('That password is too common or easy to guess. Avoid words like "password" or "admin".');
  if (isRepetitiveOrSequential(password)) errs.push('Avoid repeated characters and simple sequences such as 123456 or abcdef.');

  const personal = [context.email?.split('@')[0], ...(context.name?.split(/\s+/) ?? [])].map((x) => norm(x ?? '')).filter((x) => x.length >= 4);
  if (personal.some((x) => n.includes(x))) errs.push('Do not include your name or email address in your password.');
  return errs;
}

const ALPHABET = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no look-alikes
/** A strong temporary password for admin-created or admin-reset accounts. Always passes the policy. */
export function generatePassword(length = 20): string {
  for (;;) {
    const p = Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    if (checkPassword(p).length === 0) return p;
  }
}
