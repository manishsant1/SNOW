import { ApprovalPolicy, activeSteps, planApprovals, planStages, validatePolicy, validateTemplate } from './workflow';

describe('activeSteps', () => {
  const policy: ApprovalPolicy = {
    steps: [
      { name: 'Manager', type: 'requester_manager' },
      { name: 'Security', type: 'group', group: 'Sec', when: { field: 'model', op: 'eq', value: 'Developer' } },
      { name: 'Finance', type: 'group', group: 'Fin', when: { field: 'cost', op: 'gt', value: 1000 } },
    ],
  };
  it('keeps only applicable steps, preserving original indexes', () => {
    expect(activeSteps(policy, { model: 'Developer', cost: 50 }).map((s) => s.index)).toEqual([0, 1]);
    expect(activeSteps(policy, { model: 'Standard', cost: 5000 }).map((s) => s.index)).toEqual([0, 2]);
    expect(activeSteps(policy, {}).map((s) => s.index)).toEqual([0]);
    expect(activeSteps(null, {})).toEqual([]);
  });
});

describe('planApprovals', () => {
  const two = [{ index: 0 }, { index: 2 }];
  it('is approved immediately when no steps apply', () => expect(planApprovals([], [])).toEqual({ status: 'approved' }));
  it('starts the first step', () => expect(planApprovals(two, [])).toEqual({ status: 'start', step: 0 }));
  it('waits while the step is open', () => expect(planApprovals(two, [{ step: 0, state: 'requested' }])).toEqual({ status: 'waiting', step: 0 }));
  it('moves to the next step once approved', () => expect(planApprovals(two, [{ step: 0, state: 'approved' }])).toEqual({ status: 'start', step: 2 }));
  it('completes after the last approval', () =>
    expect(planApprovals(two, [{ step: 0, state: 'approved' }, { step: 2, state: 'approved' }])).toEqual({ status: 'approved' }));
  it('stops at a rejection', () =>
    expect(planApprovals(two, [{ step: 0, state: 'approved' }, { step: 2, state: 'rejected' }])).toEqual({ status: 'rejected', step: 2 }));
  it('ignores cancelled rows when deciding whether a step has started', () =>
    expect(planApprovals(two, [{ step: 0, state: 'cancelled' }])).toEqual({ status: 'start', step: 0 }));
  it('a group step is satisfied by one approval even if others were cancelled', () =>
    expect(planApprovals([{ index: 0 }], [{ step: 0, state: 'approved' }, { step: 0, state: 'cancelled' }])).toEqual({ status: 'approved' }));
});

describe('planStages', () => {
  const t = (id: string, stage: number, state: string) => ({ id, stage, state });
  it('is done with no tasks', () => expect(planStages([])).toEqual({ action: 'done' }));
  it('opens the first stage', () => expect(planStages([t('a', 1, 'Pending'), t('b', 1, 'Pending'), t('c', 2, 'Pending')])).toEqual({ action: 'open', ids: ['a', 'b'] }));
  it('waits while the current stage is in flight', () => expect(planStages([t('a', 1, 'Open'), t('b', 1, 'Closed Complete'), t('c', 2, 'Pending')])).toEqual({ action: 'wait' }));
  it('opens the next stage when the current one is finished', () => expect(planStages([t('a', 1, 'Closed Complete'), t('b', 2, 'Pending'), t('c', 3, 'Pending')])).toEqual({ action: 'open', ids: ['b'] }));
  it('is done when everything is closed or cancelled', () => expect(planStages([t('a', 1, 'Closed Complete'), t('b', 2, 'Cancelled')])).toEqual({ action: 'done' }));
  it('flags an incomplete task', () => expect(planStages([t('a', 1, 'Closed Incomplete'), t('b', 2, 'Pending')])).toEqual({ action: 'incomplete' }));
  it('does not skip a stage with a task still in progress', () => expect(planStages([t('a', 1, 'In Progress'), t('b', 2, 'Pending')])).toEqual({ action: 'wait' }));
});

describe('definition validation', () => {
  it('validates approval steps', () => {
    expect(validatePolicy({ steps: [{ name: 'M', type: 'requester_manager' }, { name: 'G', type: 'group', group: 'X' }] })).toEqual([]);
    expect(validatePolicy({ steps: [{ type: 'group' }, { name: 'U', type: 'user' }, { name: 'Z', type: 'ghost' }] }).length).toBe(4);
    expect(validatePolicy({})).toEqual(['approvalPolicy.steps must be an array']);
  });
  it('validates fulfillment tasks', () => {
    expect(validateTemplate({ tasks: [{ name: 'a', group: 'g', stage: 1 }] })).toEqual([]);
    expect(validateTemplate({ tasks: [{ name: '', group: '', stage: 0 }] }).length).toBe(3);
  });
});
