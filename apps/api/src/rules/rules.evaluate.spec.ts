import { evaluate, validateCondition } from './rules.evaluate';

const ctx = {
  priority: 1,
  category: 'Network',
  state: 'In Progress',
  assignedToId: null,
  shortDescription: 'VPN is down for Finance',
  caller: { email: 'uma@example.test' },
  event: { type: 'task.state_changed', from: 'New', to: 'In Progress' },
  changes: { state: { from: 'New', to: 'In Progress' }, assignedToId: { from: null, to: 'u-1' } },
};

describe('rule conditions', () => {
  it('matches everything when empty', () => {
    expect(evaluate({}, ctx)).toBe(true);
    expect(evaluate(null, ctx)).toBe(true);
  });

  it('compares scalars (numbers and strings interchangeably)', () => {
    expect(evaluate({ field: 'priority', op: 'eq', value: 1 }, ctx)).toBe(true);
    expect(evaluate({ field: 'priority', op: 'eq', value: '1' }, ctx)).toBe(true);
    expect(evaluate({ field: 'priority', op: 'neq', value: 2 }, ctx)).toBe(true);
    expect(evaluate({ field: 'priority', op: 'lte', value: 2 }, ctx)).toBe(true);
    expect(evaluate({ field: 'priority', op: 'gt', value: 1 }, ctx)).toBe(false);
  });

  it('supports in / nin', () => {
    expect(evaluate({ field: 'category', op: 'in', value: ['Network', 'Email'] }, ctx)).toBe(true);
    expect(evaluate({ field: 'category', op: 'nin', value: ['Network'] }, ctx)).toBe(false);
  });

  it('supports contains (case-insensitive) and dotted paths', () => {
    expect(evaluate({ field: 'shortDescription', op: 'contains', value: 'vpn' }, ctx)).toBe(true);
    expect(evaluate({ field: 'caller.email', op: 'eq', value: 'uma@example.test' }, ctx)).toBe(true);
    expect(evaluate({ field: 'caller.nothing.deeper', op: 'is_empty' }, ctx)).toBe(true);
  });

  it('is_empty / not_empty treat null, undefined and "" as empty', () => {
    expect(evaluate({ field: 'assignedToId', op: 'is_empty' }, ctx)).toBe(true);
    expect(evaluate({ field: 'category', op: 'not_empty' }, ctx)).toBe(true);
    expect(evaluate({ field: 'missing', op: 'is_empty' }, ctx)).toBe(true);
  });

  it('detects field changes in update events', () => {
    expect(evaluate({ field: 'state', op: 'changed' }, ctx)).toBe(true);
    expect(evaluate({ field: 'category', op: 'changed' }, ctx)).toBe(false);
    expect(evaluate({ field: 'state', op: 'changed_to', value: 'In Progress' }, ctx)).toBe(true);
    expect(evaluate({ field: 'state', op: 'changed_to', value: 'Resolved' }, ctx)).toBe(false);
    expect(evaluate({ field: 'assignedToId', op: 'changed_from', value: null }, ctx)).toBe(true);
    expect(evaluate({ field: 'state', op: 'changed' }, { ...ctx, changes: null })).toBe(false);
  });

  it('combines with all / any / not', () => {
    expect(evaluate({ all: [{ field: 'priority', op: 'eq', value: 1 }, { field: 'category', op: 'eq', value: 'Network' }] }, ctx)).toBe(true);
    expect(evaluate({ all: [{ field: 'priority', op: 'eq', value: 1 }, { field: 'category', op: 'eq', value: 'Email' }] }, ctx)).toBe(false);
    expect(evaluate({ any: [{ field: 'category', op: 'eq', value: 'Email' }, { field: 'priority', op: 'eq', value: 1 }] }, ctx)).toBe(true);
    expect(evaluate({ not: { field: 'category', op: 'eq', value: 'Email' } }, ctx)).toBe(true);
    expect(evaluate({ all: [{ any: [{ field: 'priority', op: 'eq', value: 9 }, { not: { field: 'state', op: 'eq', value: 'New' } }] }] }, ctx)).toBe(true);
  });

  it('reads event context', () => {
    expect(evaluate({ field: 'event.to', op: 'eq', value: 'In Progress' }, ctx)).toBe(true);
  });

  it('rejects unknown operators at evaluation time', () => {
    expect(() => evaluate({ field: 'priority', op: 'bogus' as any }, ctx)).toThrow(/Unknown operator/);
  });
});

describe('validateCondition', () => {
  it('accepts valid trees', () => {
    expect(() => validateCondition({})).not.toThrow();
    expect(() => validateCondition({ all: [{ field: 'priority', op: 'in', value: [1, 2] }, { not: { field: 'x', op: 'is_empty' } }] })).not.toThrow();
  });
  it('rejects malformed trees with a path', () => {
    expect(() => validateCondition(null)).toThrow(/must be an object/);
    expect(() => validateCondition({ all: 'x' })).toThrow(/array/);
    expect(() => validateCondition({ all: [{ field: 'a', op: 'nope' }] })).toThrow(/conditions\[0\].*unknown operator/);
    expect(() => validateCondition({ field: 'a', op: 'in', value: 'x' })).toThrow(/array value/);
    expect(() => validateCondition({ op: 'eq' })).toThrow(/"field" is required/);
  });
});
