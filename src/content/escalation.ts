/**
 * What a missed SLA sets off, as drawn in artboard 1f.
 *
 * The labels are product copy and belong here. Which of them a workspace has
 * switched on is data, and lives in `workspaces.escalation`.
 */
export const escalationActions: Array<{ title: string; note: string; default: boolean }> = [
    {
        title: 'Move to the top of the queue',
        note: 'Every agent sees it first, regardless of assignment',
        default: true,
    },
    {
        title: 'Notify the escalation contact',
        note: 'Email and in-app, once per conversation',
        default: true,
    },
    {
        title: 'Send a holding message to the customer',
        note: 'Off by default — a holding message is still a message to a customer',
        default: false,
    },
];
