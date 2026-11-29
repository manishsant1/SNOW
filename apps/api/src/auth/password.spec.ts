import { checkPassword, generatePassword, MAX_LENGTH, MIN_LENGTH } from './password';

describe('password policy', () => {
  it('accepts a long, unguessable passphrase without demanding symbols', () => {
    expect(checkPassword('correct horse battery staple')).toEqual([]);
    expect(checkPassword('tulips-bicycle-harbour-77')).toEqual([]);
  });

  it(`requires at least ${MIN_LENGTH} characters`, () => {
    expect(checkPassword('Sh0rt!pw')[0]).toMatch(/at least 12/);
    expect(checkPassword('x'.repeat(MIN_LENGTH - 1))[0]).toMatch(/at least 12/);
  });

  it(`caps the length at ${MAX_LENGTH} (protects the hash function)`, () => {
    expect(checkPassword(`a1${'xyz'.repeat(50)}`).join(' ')).toMatch(/at most 128/);
    expect(checkPassword('Ab1-' + 'qzxjwk'.repeat(5))).toEqual([]);
  });

  it('rejects common words however they are dressed up', () => {
    for (const p of ['Passw0rd!Passw0rd!', 'MyPassword12345!', 'Admin-Admin-2026', 'qwertyuiop123', 'Welcome-to-ITSM-1', 'ServiceNow2026!!']) {
      expect(checkPassword(p).join(' ')).toMatch(/too common/);
    }
  });

  it('rejects the demo password and its obvious variants', () => {
    expect(checkPassword('Passw0rd!').length).toBeGreaterThan(0);
    expect(checkPassword('Passw0rd!2026-ok').join(' ')).toMatch(/too common/);
  });

  it('rejects repeats and simple sequences', () => {
    expect(checkPassword('aaaaaaaaaaaaaaaa').join(' ')).toMatch(/repeated/);
    expect(checkPassword('abababababababab').join(' ')).toMatch(/repeated/);
    expect(checkPassword('1234567890123456').join(' ')).toMatch(/repeated|common/);
    expect(checkPassword('abcdefghijklmnop').join(' ')).toMatch(/repeated/);
  });

  it('rejects passwords containing the name or email of the account', () => {
    const ctx = { email: 'priyanka.rao@example.test', name: 'Priyanka Rao' };
    expect(checkPassword('priyanka-loves-tulips', ctx).join(' ')).toMatch(/name or email/);
    expect(checkPassword('PRIYANKA.RAO-2026-xyz', ctx).join(' ')).toMatch(/name or email/);
    expect(checkPassword('harbour-tulips-bicycle', ctx)).toEqual([]);
    // short name fragments (< 4 letters) are not treated as personal data
    expect(checkPassword('rao-harbour-tulips-bicycle', ctx)).toEqual([]);
  });

  it('reports every problem at once, not just the first', () => {
    expect(checkPassword('password').length).toBeGreaterThanOrEqual(2);
  });

  it('generates temporary passwords that satisfy the policy and differ each time', () => {
    const a = generatePassword();
    expect(a).toHaveLength(20);
    expect(checkPassword(a)).toEqual([]);
    expect(generatePassword()).not.toBe(a);
    expect(a).not.toMatch(/[Il1O0]/); // no look-alikes
  });

  it('copes with non-string input', () => {
    expect(checkPassword(undefined as unknown as string).length).toBeGreaterThan(0);
  });
});
