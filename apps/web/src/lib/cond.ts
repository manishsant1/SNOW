/** Client-side twin of the server's condition evaluator (used for conditional form fields). */
const same = (a: unknown, b: unknown) => a === b || (a != null && b != null && String(a) === String(b));
const empty = (v: unknown) => v == null || v === '' || (Array.isArray(v) && !v.length);

export function evalCond(c: any, ctx: Record<string, unknown>): boolean {
  if (!c || !Object.keys(c).length) return true;
  if (c.all) return c.all.every((x: any) => evalCond(x, ctx));
  if (c.any) return c.any.length === 0 || c.any.some((x: any) => evalCond(x, ctx));
  if (c.not) return !evalCond(c.not, ctx);
  const v = ctx[c.field];
  switch (c.op) {
    case 'eq': return same(v, c.value);
    case 'neq': return !same(v, c.value);
    case 'in': return Array.isArray(c.value) && c.value.some((x: unknown) => same(x, v));
    case 'nin': return Array.isArray(c.value) && !c.value.some((x: unknown) => same(x, v));
    case 'gt': return Number(v) > Number(c.value);
    case 'gte': return Number(v) >= Number(c.value);
    case 'lt': return Number(v) < Number(c.value);
    case 'lte': return Number(v) <= Number(c.value);
    case 'contains': return typeof v === 'string' && typeof c.value === 'string' && v.toLowerCase().includes(c.value.toLowerCase());
    case 'is_empty': return empty(v);
    case 'not_empty': return !empty(v);
    default: return true;
  }
}
