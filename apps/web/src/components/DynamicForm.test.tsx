import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { FormFieldDef } from '../types';
import { Answers, DynamicForm, initialAnswers, submittable } from './DynamicForm';

const schema: FormFieldDef[] = [
  { key: 'model', label: 'Model', type: 'select', required: true, options: ['Standard', 'Developer'] },
  { key: 'qty', label: 'Quantity', type: 'number', default: 1 },
  { key: 'dock', label: 'Needs a dock', type: 'checkbox' },
  { key: 'dockType', label: 'Dock type', type: 'select', options: ['USB-C', 'Thunderbolt'], visibleWhen: { field: 'dock', op: 'eq', value: true } },
  { key: 'apps', label: 'Apps', type: 'multiselect', options: ['Office', 'Figma'] },
  { key: 'why', label: 'Reason', type: 'textarea', help: 'Say why' },
];

function Harness({ errors = {}, onChange }: { errors?: Record<string, string>; onChange?: (a: Answers) => void }) {
  const [v, setV] = useState<Answers>(initialAnswers(schema));
  return (
    <DynamicForm
      schema={schema}
      values={v}
      errors={errors}
      onChange={(a) => {
        setV(a);
        onChange?.(a);
      }}
    />
  );
}

describe('DynamicForm', () => {
  it('renders each field type with its label, default and help text', () => {
    render(<Harness />);
    expect(screen.getByLabelText(/Model/)).toBeInTheDocument();
    expect(screen.getByLabelText('Quantity')).toHaveValue(1); // default applied
    expect(screen.getByLabelText('Needs a dock')).not.toBeChecked();
    expect(screen.getByRole('group', { name: 'Apps' })).toBeInTheDocument();
    expect(screen.getByText('Say why')).toBeInTheDocument();
  });

  it('shows a conditional field only while its condition holds', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.queryByLabelText('Dock type')).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('Needs a dock'));
    expect(screen.getByLabelText('Dock type')).toBeInTheDocument();
    await user.click(screen.getByLabelText('Needs a dock'));
    expect(screen.queryByLabelText('Dock type')).not.toBeInTheDocument();
  });

  it('collects answers, including a multi-select that can be unticked', async () => {
    const user = userEvent.setup();
    let last: Answers = {};
    render(<Harness onChange={(a) => (last = a)} />);
    await user.selectOptions(screen.getByLabelText(/Model/), 'Developer');
    await user.click(screen.getByLabelText('Office'));
    await user.click(screen.getByLabelText('Figma'));
    await user.click(screen.getByLabelText('Office'));
    expect(last).toMatchObject({ model: 'Developer', apps: ['Figma'] });
  });

  it('shows server errors beside the field and marks it invalid for assistive technology', () => {
    render(<Harness errors={{ model: 'Required' }} />);
    const select = screen.getByLabelText(/Model/);
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Required');
    expect(select).toHaveAccessibleDescription('Required');
  });

  it('never submits answers for hidden fields', () => {
    const answers: Answers = { model: 'Standard', dock: false, dockType: 'USB-C', why: '' };
    const out = submittable(schema, answers);
    expect(out).toEqual({ model: 'Standard', dock: false });
    expect(out).not.toHaveProperty('dockType');
    expect(submittable(schema, { ...answers, dock: true })).toHaveProperty('dockType', 'USB-C');
  });
});
