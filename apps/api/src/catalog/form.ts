import { evaluate, validateCondition, Condition } from '../rules/rules.evaluate';

export const FIELD_TYPES = ['text', 'textarea', 'number', 'select', 'multiselect', 'checkbox', 'date', 'email'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FormField {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: string[];
  default?: unknown;
  help?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  maxLength?: number;
  pattern?: string;
  /** Show this field only when the condition holds against the other answers (same syntax as rules). */
  visibleWhen?: Condition;
}

const KEY = /^[a-z][a-zA-Z0-9_]*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

/** Author-time validation of a form definition. Returns a list of problems (empty = valid). */
export function validateFormSchema(schema: unknown): string[] {
  const errs: string[] = [];
  if (!Array.isArray(schema)) return ['formSchema must be an array'];
  const keys = new Set<string>();
  schema.forEach((f: any, i) => {
    const at = `field ${i + 1}${f?.key ? ` (${f.key})` : ''}`;
    if (!f || typeof f !== 'object') return errs.push(`${at}: must be an object`);
    if (!KEY.test(f.key ?? '')) errs.push(`${at}: key must start with a lowercase letter and contain only letters, digits or _`);
    if (keys.has(f.key)) errs.push(`${at}: duplicate key`);
    keys.add(f.key);
    if (!f.label || typeof f.label !== 'string') errs.push(`${at}: label is required`);
    if (!FIELD_TYPES.includes(f.type)) errs.push(`${at}: unknown type "${f.type}"`);
    if (['select', 'multiselect'].includes(f.type) && (!Array.isArray(f.options) || !f.options.length || f.options.some((o: unknown) => typeof o !== 'string' || !o))) {
      errs.push(`${at}: needs a non-empty list of options`);
    }
    if (f.pattern) { try { new RegExp(f.pattern); } catch { errs.push(`${at}: invalid pattern`); } }
    if (f.visibleWhen) {
      try { validateCondition(f.visibleWhen); } catch (e: any) { errs.push(`${at}: visibleWhen: ${e.message}`); }
    }
  });
  // visibleWhen may only reference other (earlier) fields
  schema.forEach((f: any, i) => {
    const refs: string[] = [];
    const walk = (c: any) => { if (!c) return; if (c.field) refs.push(String(c.field)); (c.all ?? c.any ?? []).forEach(walk); if (c.not) walk(c.not); };
    walk(f?.visibleWhen);
    for (const r of refs) {
      const idx = schema.findIndex((x: any) => x?.key === r);
      if (idx === -1) errs.push(`field ${f.key}: visibleWhen refers to unknown field "${r}"`);
      else if (idx >= i) errs.push(`field ${f.key}: visibleWhen must refer to a field placed above it ("${r}")`);
    }
  });
  return errs;
}

/** Which fields are visible given the current answers. */
export function visibleFields(schema: FormField[], answers: Record<string, unknown>): FormField[] {
  return schema.filter((f) => !f.visibleWhen || evaluate(f.visibleWhen, answers));
}

/**
 * Validate and normalise a submission.
 * Hidden fields are dropped (and never required); unknown keys are rejected.
 */
export function validateSubmission(schema: FormField[], input: Record<string, unknown>): { values: Record<string, unknown>; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  const known = new Set(schema.map((f) => f.key));
  for (const k of Object.keys(input ?? {})) if (!known.has(k)) errors[k] = 'Unknown field';

  // Evaluate visibility progressively so a field can depend on earlier answers.
  const answers: Record<string, unknown> = { ...(input ?? {}) };
  for (const f of schema) {
    if (f.visibleWhen && !evaluate(f.visibleWhen, answers)) { delete answers[f.key]; continue; }
    let v = answers[f.key];
    if (isEmpty(v) && f.default !== undefined && f.type !== 'checkbox') v = f.default;
    if (typeof v === 'string') v = v.trim();

    if (f.type === 'checkbox') {
      v = v === true || v === 'true';
      if (f.required && !v) errors[f.key] = 'Must be ticked';
      values[f.key] = v;
      continue;
    }
    if (isEmpty(v)) {
      if (f.required) errors[f.key] = 'Required';
      continue;
    }
    switch (f.type) {
      case 'number': {
        const n = typeof v === 'number' ? v : Number(v);
        if (!Number.isFinite(n)) { errors[f.key] = 'Must be a number'; break; }
        if (f.min !== undefined && n < f.min) { errors[f.key] = `Must be at least ${f.min}`; break; }
        if (f.max !== undefined && n > f.max) { errors[f.key] = `Must be at most ${f.max}`; break; }
        values[f.key] = n;
        break;
      }
      case 'select':
        if (typeof v !== 'string' || !f.options?.includes(v)) errors[f.key] = 'Choose one of the listed options'; else values[f.key] = v;
        break;
      case 'multiselect':
        if (!Array.isArray(v) || v.some((x) => !f.options?.includes(x))) errors[f.key] = 'Choose from the listed options'; else values[f.key] = v;
        break;
      case 'date':
        if (typeof v !== 'string' || !DATE.test(v) || isNaN(Date.parse(v))) errors[f.key] = 'Use a valid date (YYYY-MM-DD)'; else values[f.key] = v;
        break;
      case 'email':
        if (typeof v !== 'string' || !EMAIL.test(v)) errors[f.key] = 'Enter a valid email address'; else values[f.key] = v;
        break;
      default: { // text, textarea
        if (typeof v !== 'string') { errors[f.key] = 'Must be text'; break; }
        if (f.maxLength && v.length > f.maxLength) { errors[f.key] = `At most ${f.maxLength} characters`; break; }
        if (f.pattern && !new RegExp(f.pattern).test(v)) { errors[f.key] = 'Does not match the expected format'; break; }
        values[f.key] = v;
      }
    }
  }
  return { values, errors };
}
