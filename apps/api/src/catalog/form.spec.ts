import { FormField, validateFormSchema, validateSubmission, visibleFields } from './form';

const schema: FormField[] = [
  { key: 'model', label: 'Model', type: 'select', required: true, options: ['Standard', 'Developer'] },
  { key: 'qty', label: 'Quantity', type: 'number', required: true, min: 1, max: 5, default: 1 },
  { key: 'needsDock', label: 'Docking station', type: 'checkbox' },
  { key: 'dockType', label: 'Dock type', type: 'select', options: ['USB-C', 'Thunderbolt'], required: true, visibleWhen: { field: 'needsDock', op: 'eq', value: true } },
  { key: 'needBy', label: 'Needed by', type: 'date' },
  { key: 'why', label: 'Justification', type: 'textarea', required: true, maxLength: 20 },
  { key: 'apps', label: 'Apps', type: 'multiselect', options: ['Office', 'Figma', 'Docker'] },
  { key: 'ref', label: 'Cost centre', type: 'text', pattern: '^CC-\\d{4}$' },
  { key: 'cc', label: 'Notify', type: 'email' },
];

describe('validateSubmission', () => {
  const ok = { model: 'Standard', why: 'New hire' };

  it('accepts a valid submission, applies defaults and normalises types', () => {
    const r = validateSubmission(schema, { ...ok, qty: '2', needBy: '2026-12-01', apps: ['Office'], cc: 'a@b.co', ref: 'CC-1234' });
    expect(r.errors).toEqual({});
    expect(r.values).toMatchObject({ model: 'Standard', qty: 2, needsDock: false, needBy: '2026-12-01', apps: ['Office'] });
    expect(validateSubmission(schema, ok).values.qty).toBe(1); // default
  });

  it('reports missing required fields', () => {
    expect(validateSubmission(schema, {}).errors).toEqual({ model: 'Required', why: 'Required' });
  });

  it('only requires conditional fields when they are visible, and drops hidden answers', () => {
    expect(validateSubmission(schema, { ...ok, needsDock: true }).errors).toEqual({ dockType: 'Required' });
    const hidden = validateSubmission(schema, { ...ok, needsDock: false, dockType: 'USB-C' });
    expect(hidden.errors).toEqual({});
    expect(hidden.values).not.toHaveProperty('dockType');
    expect(validateSubmission(schema, { ...ok, needsDock: true, dockType: 'Thunderbolt' }).values.dockType).toBe('Thunderbolt');
  });

  it('checks types, ranges, options, formats and lengths', () => {
    const e = validateSubmission(schema, {
      model: 'Gaming', qty: 9, why: 'x'.repeat(21), needBy: '12/01/2026', apps: ['Excel'], ref: 'nope', cc: 'bad',
    }).errors;
    expect(e).toMatchObject({
      model: expect.stringContaining('options'), qty: 'Must be at most 5', why: 'At most 20 characters',
      needBy: expect.stringContaining('date'), apps: expect.stringContaining('options'), ref: expect.stringContaining('format'), cc: expect.stringContaining('email'),
    });
    expect(validateSubmission(schema, { ...ok, qty: 'abc' }).errors.qty).toBe('Must be a number');
    expect(validateSubmission(schema, { ...ok, qty: 0 }).errors.qty).toBe('Must be at least 1');
  });

  it('rejects unknown fields and invalid calendar dates', () => {
    expect(validateSubmission(schema, { ...ok, hack: 1 }).errors.hack).toBe('Unknown field');
    expect(validateSubmission(schema, { ...ok, needBy: '2026-13-45' }).errors.needBy).toBeDefined();
  });

  it('required checkbox must be ticked', () => {
    const s: FormField[] = [{ key: 'agree', label: 'Agree', type: 'checkbox', required: true }];
    expect(validateSubmission(s, {}).errors.agree).toBe('Must be ticked');
    expect(validateSubmission(s, { agree: true }).errors).toEqual({});
  });
});

describe('visibleFields', () => {
  it('follows the answers', () => {
    expect(visibleFields(schema, { needsDock: true }).map((f) => f.key)).toContain('dockType');
    expect(visibleFields(schema, {}).map((f) => f.key)).not.toContain('dockType');
  });
});

describe('validateFormSchema', () => {
  it('accepts a good schema', () => expect(validateFormSchema(schema)).toEqual([]));
  it('finds authoring mistakes', () => {
    const errs = validateFormSchema([
      { key: 'a', label: 'A', type: 'text' },
      { key: 'a', label: 'dup', type: 'text' },
      { key: 'Bad Key', label: 'x', type: 'text' },
      { key: 'sel', label: 'S', type: 'select', options: [] },
      { key: 'zzz', label: 'Z', type: 'wizard' },
      { key: 'p', label: 'P', type: 'text', pattern: '(' },
      { key: 'later', label: 'L', type: 'text', visibleWhen: { field: 'nope', op: 'eq', value: 1 } },
      { key: 'fwd', label: 'F', type: 'text', visibleWhen: { field: 'after', op: 'eq', value: 1 } },
      { key: 'after', label: 'A2', type: 'text' },
    ]).join(' | ');
    for (const part of ['duplicate key', 'lowercase', 'non-empty list of options', 'unknown type', 'invalid pattern', 'unknown field "nope"', 'placed above']) expect(errs).toContain(part);
  });
  it('requires an array', () => expect(validateFormSchema({})).toEqual(['formSchema must be an array']));
});
