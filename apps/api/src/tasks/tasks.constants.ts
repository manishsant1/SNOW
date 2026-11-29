export const INCIDENT_STATES = ['New', 'In Progress', 'On Hold', 'Resolved', 'Closed', 'Cancelled'] as const;
export const TERMINAL_STATES = ['Resolved', 'Closed', 'Cancelled'];

export const CATEGORIES = ['Network', 'Hardware', 'Software', 'Access & Accounts', 'Email', 'Database', 'Other'];

export const RESOLUTION_CODES = [
  'Solved (Permanently)',
  'Solved (Work Around)',
  'Solved Remotely',
  'Resolved by Caller',
  'Duplicate',
  'Not Solved (Not Reproducible)',
  'Not Solved (Too Costly)',
];

export const CONTACT_TYPES = ['self-service', 'phone', 'email', 'walk-in'];
export const DEFAULT_GROUP_NAME = 'Service Desk';

/** Transitions a caller (end user) may perform on their own resolved ticket. */
export const CALLER_TRANSITIONS = [
  ['Resolved', 'Closed'],
  ['Resolved', 'In Progress'],
];

export const SORTABLE = ['number', 'priority', 'state', 'openedAt', 'updatedAt', 'shortDescription'];

export const EVENTS = {
  created: 'task.created',
  updated: 'task.updated',
  stateChanged: 'task.state_changed',
  commented: 'task.commented',
} as const;
