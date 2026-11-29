export interface Person { id: string; name: string; email: string }
export interface Incident {
  id: string;
  number: string;
  shortDescription: string;
  description: string | null;
  state: string;
  priority: number;
  impact: number;
  urgency: number;
  category: string | null;
  caller: Person;
  assignedTo: Person | null;
  assignmentGroup: { id: string; name: string } | null;
  assignedToId: string | null;
  assignmentGroupId: string | null;
  onHoldReason: string | null;
  resolutionCode: string | null;
  resolutionNotes: string | null;
  contactType: string;
  openedAt: string;
  resolvedAt: string | null;
  closedAt: string | null;
  updatedAt: string;
  version: number;
  slas?: SlaView[];
}
export interface Paged<T> { items: T[]; total: number; page: number; pageSize: number; pages: number }
export interface Meta {
  states: string[];
  categories: string[];
  resolutionCodes: string[];
  contactTypes: string[];
  transitions: { fromState: string; toState: string; minRole: string; requiredFields: string[] }[];
  matrix: { impact: number; urgency: number; priority: number }[];
}
export interface ActivityItem {
  type: 'comment' | 'work_note' | 'change';
  id: string;
  at: string;
  actor: { id: string; name: string } | null;
  body?: string;
  action?: string;
  changes?: Record<string, { from: unknown; to: unknown }> | null;
}
export interface SavedView { id: string; name: string; scope: string; filters: Record<string, string>; sort: string | null; ownerId: string }

export const PRIORITY_LABEL: Record<number, string> = { 1: 'Critical', 2: 'High', 3: 'Moderate', 4: 'Low', 5: 'Planning' };
export const IMPACT_LABEL: Record<number, string> = { 1: 'High', 2: 'Medium', 3: 'Low' };
export const FIELD_LABEL: Record<string, string> = {
  shortDescription: 'Short description', description: 'Description', state: 'State', priority: 'Priority', impact: 'Impact',
  urgency: 'Urgency', category: 'Category', assignedToId: 'Assigned to', assignmentGroupId: 'Assignment group',
  onHoldReason: 'On hold reason', resolutionCode: 'Resolution code', resolutionNotes: 'Resolution notes', callerId: 'Caller',
  number: 'Number', resolvedAt: 'Resolved at', closedAt: 'Closed at', contactType: 'Contact type',
};

export type SlaHealth = 'on_track' | 'warning' | 'breached' | 'paused' | 'met' | 'cancelled';
export interface SlaView {
  id: string; name: string; type: 'RESPONSE' | 'RESOLUTION'; state: string; targetMinutes: number; businessHours: boolean;
  health: SlaHealth; consumedMs: number; remainingMs: number; percent: number;
  breachAt: string | null; stoppedAt: string | null;
}
export interface AppNotification {
  id: string; subject: string; body: string; taskNumber: string | null; templateKey: string; readAt: string | null; createdAt: string;
}
export interface Rule {
  id: string; name: string; description: string | null; triggerEvent: string; kind: string | null;
  conditions: any; actions: any[]; order: number; active: boolean; _count?: { executions: number };
}

// ───────── catalog ─────────
export interface FormFieldDef {
  key: string; label: string; type: 'text' | 'textarea' | 'number' | 'select' | 'multiselect' | 'checkbox' | 'date' | 'email';
  required?: boolean; options?: string[]; default?: unknown; help?: string; placeholder?: string;
  min?: number; max?: number; maxLength?: number; pattern?: string; visibleWhen?: any;
}
export interface CatalogItemSummary { id: string; name: string; shortDescription: string; icon: string | null; categoryId: string }
export interface CatalogCategory { id: string; name: string; description: string | null; icon: string | null; items: CatalogItemSummary[] }
export interface CatalogItemDetail extends CatalogItemSummary {
  description: string | null; formSchema: FormFieldDef[]; category: { id: string; name: string };
  approvalSteps: { name: string; conditional: boolean }[]; fulfillmentSteps: number;
}
export interface RequestRow {
  id: string; number: string; shortDescription: string; state: string; openedAt: string; updatedAt: string;
  caller: Person; itemNumber?: string; item?: string; approvalState?: string;
}
export interface RequestDetailData {
  id: string; number: string; state: string; shortDescription: string; openedAt: string; closedAt: string | null;
  requester: Person; openedBy: Person; canCancel: boolean;
  item: { id: string; name: string; icon: string | null; number: string; approvalState: string; answers: { key: string; label: string; value: string }[] };
  approvals: { id: string; step: number; stepName: string; state: string; comments: string | null; decidedAt: string | null; approver: { name: string } | null; decidedBy: { name: string } | null }[];
  tasks: { id: string; number: string; shortDescription: string; state: string; stage: number; group?: string; assignedTo?: Person | null }[];
}
export interface ApprovalRow {
  id: string; state: string; stepName: string; comments: string | null; createdAt: string; decidedAt: string | null; viaGroup: string | null;
  request: { number: string; itemNumber: string; item: string; requester: Person; details: { key: string; label: string; value: string }[] };
}
export interface CatalogTaskRow {
  id: string; number: string; shortDescription: string; state: string; stage?: number; openedAt: string; updatedAt: string;
  requester: Person; assignedTo: Person | null; assignmentGroup: { id: string; name: string } | null; itemNumber?: string; requestNumber?: string;
}
export const REQUEST_OPEN = (s: string) => !['Fulfilled', 'Closed Incomplete', 'Rejected', 'Cancelled'].includes(s);
