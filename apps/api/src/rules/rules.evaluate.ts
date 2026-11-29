/**
 * Pure rule-condition evaluation.
 *
 * A condition is a small JSON tree:
 *   { all: [cond, …] } | { any: [cond, …] } | { not: cond } | { field, op, value? }
 * `field` is a dot path into the evaluation context (task fields, `event.*`, `changes.*`).
 * An empty object `{}` always matches.
 */
export type Op =
  | 'eq' | 'neq' | 'in' | 'nin' | 'gt' | 'gte' | 'lt' | 'lte'
  | 'contains' | 'is_empty' | 'not_empty' | 'changed' | 'changed_to' | 'changed_from';

export type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { field: string; op: Op; value?: unknown }
  | Record<string, never>;

export const OPS: Op[] = ['eq', 'neq', 'in', 'nin', 'gt', 'gte', 'lt', 'lte', 'contains', 'is_empty', 'not_empty', 'changed', 'changed_to', 'changed_from'];

export interface EvalContext {
  [k: string]: any;
  /** field -> {from,to} for update events */
  changes?: Record<string, { from: unknown; to: unknown }> | null;
}

export function getPath(obj: any, path: string): unknown {
  return path.split('.').reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);
}

const empty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
const same = (a: unknown, b: unknown) => a === b || (a !== null && a !== undefined && b !== null && b !== undefined && String(a) === String(b));

export function evaluate(cond: Condition | null | undefined, ctx: EvalContext): boolean {
  if (!cond || !Object.keys(cond).length) return true;
  if ('all' in cond) return cond.all.every((c) => evaluate(c, ctx));
  if ('any' in cond) return cond.any.length === 0 ? true : cond.any.some((c) => evaluate(c, ctx));
  if ('not' in cond) return !evaluate(cond.not, ctx);

  const { field, op, value } = cond as { field: string; op: Op; value?: unknown };
  const v = getPath(ctx, field);
  switch (op) {
    case 'eq': return same(v, value);
    case 'neq': return !same(v, value);
    case 'in': return Array.isArray(value) && value.some((x) => same(x, v));
    case 'nin': return Array.isArray(value) && !value.some((x) => same(x, v));
    case 'gt': return Number(v) > Number(value);
    case 'gte': return Number(v) >= Number(value);
    case 'lt': return Number(v) < Number(value);
    case 'lte': return Number(v) <= Number(value);
    case 'contains': return typeof v === 'string' && typeof value === 'string' && v.toLowerCase().includes(value.toLowerCase());
    case 'is_empty': return empty(v);
    case 'not_empty': return !empty(v);
    case 'changed': return !!ctx.changes && field in ctx.changes;
    case 'changed_to': return !!ctx.changes && field in ctx.changes && same(ctx.changes[field].to, value);
    case 'changed_from': return !!ctx.changes && field in ctx.changes && same(ctx.changes[field].from, value);
    default: throw new Error(`Unknown operator "${op}"`);
  }
}

/** Throws a readable message if a stored/submitted condition is malformed. */
export function validateCondition(cond: any, path = 'conditions'): void {
  if (cond === null || typeof cond !== 'object' || Array.isArray(cond)) throw new Error(`${path} must be an object`);
  const keys = Object.keys(cond);
  if (!keys.length) return;
  if ('all' in cond || 'any' in cond) {
    const list = cond.all ?? cond.any;
    if (!Array.isArray(list)) throw new Error(`${path}: all/any must be an array`);
    list.forEach((c: any, i: number) => validateCondition(c, `${path}[${i}]`));
    return;
  }
  if ('not' in cond) return validateCondition(cond.not, `${path}.not`);
  if (typeof cond.field !== 'string' || !cond.field) throw new Error(`${path}: "field" is required`);
  if (!OPS.includes(cond.op)) throw new Error(`${path}: unknown operator "${cond.op}"`);
  if (['in', 'nin'].includes(cond.op) && !Array.isArray(cond.value)) throw new Error(`${path}: "${cond.op}" needs an array value`);
}
