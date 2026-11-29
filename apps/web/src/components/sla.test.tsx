import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SlaView } from '../types';
import { fmtDuration, SlaBadge, SlaPanel, worstSla } from './sla';

const H = 3_600_000;
const sla = (over: Partial<SlaView>): SlaView => ({
  id: Math.random().toString(), name: 'P2 Resolution (8h)', type: 'RESOLUTION', state: 'RUNNING', targetMinutes: 480, businessHours: false,
  health: 'on_track', consumedMs: 2 * H, remainingMs: 6 * H, percent: 25, breachAt: null, stoppedAt: null, ...over,
});

describe('fmtDuration', () => {
  it('formats minutes, hours and days compactly and without a sign', () => {
    expect(fmtDuration(0)).toBe('0m');
    expect(fmtDuration(45 * 60_000)).toBe('45m');
    expect(fmtDuration(2 * H)).toBe('2h');
    expect(fmtDuration(2.5 * H)).toBe('2h 30m');
    expect(fmtDuration(26 * H)).toBe('1d 2h');
    expect(fmtDuration(-90 * 60_000)).toBe('1h 30m');
  });
});

describe('SlaBadge', () => {
  it('says the state in words, not only colour, with time left or over', () => {
    const { rerender } = render(<SlaBadge sla={sla({})} />);
    expect(screen.getByText(/On track · 6h left/)).toBeInTheDocument();
    rerender(<SlaBadge sla={sla({ health: 'breached', remainingMs: -H })} />);
    expect(screen.getByText(/Breached · 1h over/)).toBeInTheDocument();
    rerender(<SlaBadge sla={sla({ health: 'paused' })} />);
    expect(screen.getByText('Paused')).toBeInTheDocument();
    rerender(<SlaBadge sla={undefined} />);
    expect(screen.getByText('—')).toBeInTheDocument();
  });
});

describe('worstSla', () => {
  it('picks the most urgent timer: breached, then at risk, then on track', () => {
    const a = sla({ id: 'a', health: 'on_track', remainingMs: H });
    const b = sla({ id: 'b', health: 'breached', remainingMs: -H });
    const c = sla({ id: 'c', health: 'warning', remainingMs: 2 * H });
    expect(worstSla([a, c, b])?.id).toBe('b');
    expect(worstSla([a, c])?.id).toBe('c');
  });
  it('prefers the sooner deadline among equals and ignores cancelled timers', () => {
    expect(worstSla([sla({ id: 'late', remainingMs: 5 * H }), sla({ id: 'soon', remainingMs: H })])?.id).toBe('soon');
    expect(worstSla([sla({ id: 'x', health: 'cancelled' })])).toBeUndefined();
    expect(worstSla(undefined)).toBeUndefined();
  });
});

describe('SlaPanel', () => {
  it('shows progress for each timer and explains a paused clock', () => {
    render(<SlaPanel slas={[sla({ state: 'PAUSED', health: 'paused', percent: 40 })]} />);
    expect(screen.getByRole('progressbar', { name: /P2 Resolution \(8h\) elapsed/ })).toHaveAttribute('aria-valuenow', '40');
    expect(screen.getByText(/clock stopped while on hold/)).toBeInTheDocument();
  });
  it('renders nothing without timers', () => {
    const { container } = render(<SlaPanel slas={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
