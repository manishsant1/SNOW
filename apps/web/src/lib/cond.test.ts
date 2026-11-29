import { describe, expect, it } from 'vitest';
import { evalCond } from './cond';

describe('evalCond (conditional form fields)', () => {
  it('matches everything when empty', () => {
    expect(evalCond(undefined, {})).toBe(true);
    expect(evalCond({}, { a: 1 })).toBe(true);
  });
  it('compares values, treating numbers and strings alike', () => {
    expect(evalCond({ field: 'qty', op: 'eq', value: 2 }, { qty: '2' })).toBe(true);
    expect(evalCond({ field: 'qty', op: 'gt', value: 1 }, { qty: 2 })).toBe(true);
    expect(evalCond({ field: 'qty', op: 'lte', value: 1 }, { qty: 2 })).toBe(false);
  });
  it('supports in / nin / contains / emptiness', () => {
    expect(evalCond({ field: 'sw', op: 'in', value: ['Visio', 'Figma'] }, { sw: 'Figma' })).toBe(true);
    expect(evalCond({ field: 'sw', op: 'nin', value: ['Visio'] }, { sw: 'Figma' })).toBe(true);
    expect(evalCond({ field: 't', op: 'contains', value: 'vpn' }, { t: 'My VPN broke' })).toBe(true);
    expect(evalCond({ field: 'x', op: 'is_empty' }, {})).toBe(true);
    expect(evalCond({ field: 'x', op: 'not_empty' }, { x: ['a'] })).toBe(true);
    expect(evalCond({ field: 'x', op: 'not_empty' }, { x: [] })).toBe(false);
  });
  it('combines with all / any / not', () => {
    const ctx = { a: 1, b: 2 };
    expect(evalCond({ all: [{ field: 'a', op: 'eq', value: 1 }, { field: 'b', op: 'eq', value: 2 }] }, ctx)).toBe(true);
    expect(evalCond({ any: [{ field: 'a', op: 'eq', value: 9 }, { field: 'b', op: 'eq', value: 2 }] }, ctx)).toBe(true);
    expect(evalCond({ not: { field: 'a', op: 'eq', value: 1 } }, ctx)).toBe(false);
  });
});
