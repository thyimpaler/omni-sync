/**
 * The sandbox workspace's SLA policies and escalation switches, as drawn in
 * artboard 1f. Seed data: a real workspace reads its own from the `policies`
 * table, which the Settings screen writes back to.
 */
import type { MissedAction, Policy } from '../../types';

export const policies: Policy[] = [
    {
        n: '01',
        name: 'VIP customers',
        condition: 'Tagged VIP, or lifetime spend over £1,000',
        target: '5 min',
        resolution: '4 hours',
        escalates: 'Support lead',
        applies: 'both channels',
    },
    {
        n: '02',
        name: 'Delivery problems',
        condition: 'Message contains "late", "not arrived", "where is", "tracking"',
        target: '10 min',
        resolution: '8 hours',
        escalates: 'Alex A.',
        applies: 'both channels',
    },
    {
        n: '03',
        name: 'Everything else',
        condition: 'Default policy, cannot be deleted',
        target: '15 min',
        resolution: null,
        escalates: null,
        applies: null,
    },
];

export const missedActions: MissedAction[] = [
    {
        title: 'Move to the top of the queue',
        note: 'Every agent sees it first, regardless of assignment',
        on: true,
    },
    {
        title: 'Notify the escalation contact',
        note: 'Email and in-app, once per conversation',
        on: true,
    },
    {
        title: 'Send a holding message to the customer',
        note: 'Off — customers on this workspace prefer silence to autoreplies',
        on: false,
    },
];
