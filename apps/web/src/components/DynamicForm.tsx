import { evalCond } from '../lib/cond';
import { FormFieldDef } from '../types';
import { inputCls } from './ui';

export type Answers = Record<string, unknown>;

export const visible = (schema: FormFieldDef[], a: Answers) => schema.filter((f) => !f.visibleWhen || evalCond(f.visibleWhen, a));

/** Initial answers from field defaults. */
export const initialAnswers = (schema: FormFieldDef[]): Answers =>
  Object.fromEntries(schema.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]));

/** Drop answers for fields that are currently hidden (so stale values are never submitted). */
export const submittable = (schema: FormFieldDef[], a: Answers): Answers =>
  Object.fromEntries(visible(schema, a).map((f) => [f.key, a[f.key]]).filter(([, v]) => v !== undefined && v !== ''));

/** Renders a catalog item's form from its JSON definition. */
export function DynamicForm({ schema, values, onChange, errors = {}, disabled }: {
  schema: FormFieldDef[]; values: Answers; onChange: (v: Answers) => void; errors?: Record<string, string>; disabled?: boolean;
}) {
  const set = (k: string, v: unknown) => onChange({ ...values, [k]: v });
  return (
    <div className="space-y-4">
      {visible(schema, values).map((f) => {
        const id = `f-${f.key}`;
        const err = errors[f.key];
        const common = { id, disabled, 'aria-invalid': !!err || undefined, 'aria-describedby': err ? `${id}-err` : f.help ? `${id}-help` : undefined };
        const val = values[f.key];
        let control;
        switch (f.type) {
          case 'textarea':
            control = <textarea {...common} className={inputCls} rows={4} maxLength={f.maxLength} placeholder={f.placeholder} value={(val as string) ?? ''} onChange={(e) => set(f.key, e.target.value)} />;
            break;
          case 'number':
            control = <input {...common} type="number" className={inputCls} min={f.min} max={f.max} value={(val as string | number) ?? ''} onChange={(e) => set(f.key, e.target.value)} />;
            break;
          case 'date':
            control = <input {...common} type="date" className={inputCls} value={(val as string) ?? ''} onChange={(e) => set(f.key, e.target.value)} />;
            break;
          case 'select':
            control = (
              <select {...common} className={inputCls} value={(val as string) ?? ''} onChange={(e) => set(f.key, e.target.value)}>
                <option value="">Select…</option>{f.options?.map((o) => <option key={o}>{o}</option>)}
              </select>
            );
            break;
          case 'multiselect':
            control = (
              <fieldset className="flex flex-wrap gap-x-4 gap-y-1" aria-describedby={common['aria-describedby']}>
                <legend className="sr-only">{f.label}</legend>
                {f.options?.map((o) => {
                  const cur = (val as string[]) ?? [];
                  return (
                    <label key={o} className="flex items-center gap-1.5 text-sm">
                      <input type="checkbox" disabled={disabled} checked={cur.includes(o)} onChange={() => set(f.key, cur.includes(o) ? cur.filter((x) => x !== o) : [...cur, o])} />{o}
                    </label>
                  );
                })}
              </fieldset>
            );
            break;
          case 'checkbox':
            control = (
              <label className="flex items-center gap-2 text-sm">
                <input {...common} type="checkbox" checked={!!val} onChange={(e) => set(f.key, e.target.checked)} />{f.label}{f.required && <span aria-hidden className="text-danger"> *</span>}
              </label>
            );
            break;
          default:
            control = <input {...common} type={f.type === 'email' ? 'email' : 'text'} className={inputCls} maxLength={f.maxLength} placeholder={f.placeholder} value={(val as string) ?? ''} onChange={(e) => set(f.key, e.target.value)} />;
        }
        return (
          <div key={f.key} className="text-sm">
            {f.type !== 'checkbox' && f.type !== 'multiselect' && (
              <label htmlFor={id} className="mb-1 block text-muted">{f.label}{f.required && <span aria-hidden className="text-danger"> *</span>}</label>
            )}
            {f.type === 'multiselect' && <span className="mb-1 block text-muted">{f.label}{f.required && <span aria-hidden className="text-danger"> *</span>}</span>}
            {control}
            {f.help && !err && <p id={`${id}-help`} className="mt-1 text-xs text-muted">{f.help}</p>}
            {err && <p id={`${id}-err`} role="alert" className="mt-1 text-xs text-danger">{err}</p>}
          </div>
        );
      })}
    </div>
  );
}
