import { Condition, evaluate } from '../rules/rules.evaluate';

export interface PolicyStep {
  name: string;
  type: 'requester_manager' | 'group' | 'user';
  group?: string; // group name (type group)
  user?: string; // user email (type user)
  fallbackGroup?: string; // used when the requester has no manager (or is their own manager)
  when?: Condition; // step applies only if this holds for the submitted answers
}
export interface ApprovalPolicy { steps: PolicyStep[] }
export interface FulfillmentTask { name: string; description?: string; group: string; stage: number }
export interface FulfillmentTemplate { tasks: FulfillmentTask[] }

export const APPROVAL_PENDING = 'requested';
export const TASK_DONE = ['Closed Complete', 'Cancelled'];

/** Steps that apply to this submission, keeping each step's original index (approvals are keyed by it). */
export function activeSteps(policy: ApprovalPolicy | null | undefined, answers: Record<string, unknown>) {
  return (policy?.steps ?? []).map((step, index) => ({ index, step })).filter(({ step }) => !step.when || evaluate(step.when, answers));
}

export type ApprovalPlan =
  | { status: 'start'; step: number } // create the approval(s) for this step
  | { status: 'waiting'; step: number } // current step has open approvals
  | { status: 'rejected'; step: number }
  | { status: 'approved' }; // every applicable step approved (or none needed)

/** Sequential approvals: decide what to do next given the approvals that exist so far. */
export function planApprovals(active: { index: number }[], approvals: { step: number; state: string }[]): ApprovalPlan {
  for (const { index } of active) {
    const rows = approvals.filter((a) => a.step === index && a.state !== 'cancelled');
    if (!rows.length) return { status: 'start', step: index };
    if (rows.some((r) => r.state === 'rejected')) return { status: 'rejected', step: index };
    if (!rows.some((r) => r.state === 'approved')) return { status: 'waiting', step: index };
  }
  return { status: 'approved' };
}

export type StagePlan =
  | { action: 'open'; ids: string[] } // start these tasks (their stage is now current)
  | { action: 'wait' } // current stage still has work in flight
  | { action: 'incomplete' } // a task was closed as incomplete
  | { action: 'done' }; // nothing left

/**
 * Fulfillment runs in stages: every task of stage N must be closed before stage N+1 opens.
 * Tasks within a stage run in parallel.
 */
export function planStages(tasks: { id: string; stage: number; state: string }[]): StagePlan {
  if (tasks.some((t) => t.state === 'Closed Incomplete')) return { action: 'incomplete' };
  const pending = tasks.filter((t) => !TASK_DONE.includes(t.state));
  if (!pending.length) return { action: 'done' };
  const current = Math.min(...pending.map((t) => t.stage));
  const inStage = pending.filter((t) => t.stage === current);
  const notStarted = inStage.filter((t) => t.state === 'Pending');
  return notStarted.length ? { action: 'open', ids: notStarted.map((t) => t.id) } : { action: 'wait' };
}

/** Author-time validation of approval policy + fulfillment template shapes. */
export function validatePolicy(p: unknown): string[] {
  const errs: string[] = [];
  const steps = (p as ApprovalPolicy)?.steps;
  if (!Array.isArray(steps)) return ['approvalPolicy.steps must be an array'];
  steps.forEach((s, i) => {
    const at = `approval step ${i + 1}`;
    if (!s?.name) errs.push(`${at}: name is required`);
    if (!['requester_manager', 'group', 'user'].includes(s?.type)) errs.push(`${at}: type must be requester_manager, group or user`);
    if (s?.type === 'group' && !s.group) errs.push(`${at}: choose a group`);
    if (s?.type === 'user' && !s.user) errs.push(`${at}: enter the approver's email`);
  });
  return errs;
}
export function validateTemplate(t: unknown): string[] {
  const errs: string[] = [];
  const tasks = (t as FulfillmentTemplate)?.tasks;
  if (!Array.isArray(tasks)) return ['fulfillmentTemplate.tasks must be an array'];
  tasks.forEach((x, i) => {
    const at = `fulfillment task ${i + 1}`;
    if (!x?.name) errs.push(`${at}: name is required`);
    if (!x?.group) errs.push(`${at}: choose an assignment group`);
    if (!Number.isInteger(x?.stage) || x.stage < 1) errs.push(`${at}: stage must be a whole number from 1`);
  });
  return errs;
}
