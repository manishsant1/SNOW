import { render } from './render';

describe('template render', () => {
  const ctx = { task: { number: 'INC0000001', shortDescription: 'VPN <down>' }, actor: { name: 'Dana' }, n: 0 };
  it('substitutes dotted paths', () => {
    expect(render('{{task.number}}: {{ task.shortDescription }} by {{actor.name}}', ctx)).toBe('INC0000001: VPN <down> by Dana');
  });
  it('renders unknown paths as empty and keeps falsy values', () => {
    expect(render('[{{nope.deep}}] [{{n}}]', ctx)).toBe('[] [0]');
  });
  it('can HTML-escape values', () => {
    expect(render('{{task.shortDescription}}', ctx, { escape: true })).toBe('VPN &lt;down&gt;');
  });
});
