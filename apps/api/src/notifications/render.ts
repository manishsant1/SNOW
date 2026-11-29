import { getPath } from '../rules/rules.evaluate';

/**
 * Minimal Mustache-style renderer: {{ dotted.path }}.
 * Unknown paths render as an empty string. Optional HTML escaping for HTML emails.
 */
export function render(template: string, ctx: object, opts: { escape?: boolean } = {}): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, path: string) => {
    const v = getPath(ctx, path);
    const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
    return opts.escape ? s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!) : s;
  });
}
