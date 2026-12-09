import { describe, expect, it } from 'vitest';

import {
    formatClock,
    formatMoney,
    formatTarget,
    formatWait,
    parseTarget,
    slaStateOf,
    toConversation,
    toPolicy,
    toThread,
} from './map';
import type { ConversationRow, PolicyRow } from './map';

const NOW = new Date('2026-09-01T12:00:00Z');

const row = (patch: Partial<ConversationRow> = {}): ConversationRow => ({
    id: 'c1',
    subject: 'Package not delivered',
    status: 'open',
    awaiting_since: new Date('2026-09-01T11:55:48Z'),
    assignee_name: null,
    channel_type: 'whatsapp',
    customer_name: 'Amanda Smith',
    customer_handle: '+44 7700 900412',
    customer_tags: ['VIP', 'Delivery'],
    customer_orders: 11,
    customer_lifetime_minor: 184_200,
    customer_since: new Date('2023-03-14T09:00:00Z'),
    policy_name: 'VIP customers',
    policy_first_response_seconds: 300,
    policy_resolution_seconds: 14_400,
    first_response_due_at: new Date('2026-09-01T12:04:00Z'),
    first_response_satisfied_at: null,
    first_response_breached_at: null,
    last_message_body: 'Where is my package??',
    previous_conversations: 4,
    ...patch,
});

describe('the clock the queue reads', () => {
    it('counts from when the customer started waiting', () => {
        expect(formatWait(new Date('2026-09-01T11:55:48Z'), NOW)).toBe('04:12');
    });

    it('shows a dash when nobody is waiting', () => {
        expect(formatWait(null, NOW)).toBe('—');
    });

    it('does not cap the minutes, because a bad day is worth seeing', () => {
        expect(formatWait(new Date('2026-09-01T10:28:55Z'), NOW)).toBe('91:05');
    });

    it('never shows a negative wait for a clock a second in the future', () => {
        expect(formatClock(-30)).toBe('00:00');
    });
});

describe('the SLA pill', () => {
    it("reads the server's breach, not its own arithmetic", () => {
        const state = slaStateOf(row({ first_response_breached_at: new Date('2026-09-01T11:00:00Z') }), NOW);
        expect(state).toBe('breached');
    });

    it('breaches when due_at has passed even before the sweep has run', () => {
        // The worker writes breached_at once a minute; a reader should not have
        // to wait for it to see that a target has gone.
        expect(slaStateOf(row({ first_response_due_at: new Date('2026-09-01T11:59:00Z') }), NOW)).toBe(
            'breached'
        );
    });

    it('warns in the last quarter of the target', () => {
        // 5 minute target, 60 seconds left.
        expect(slaStateOf(row({ first_response_due_at: new Date('2026-09-01T12:01:00Z') }), NOW)).toBe(
            'warning'
        );
    });

    it('still warns on a target too short for a quarter to mean anything', () => {
        expect(
            slaStateOf(
                row({
                    policy_first_response_seconds: 30,
                    first_response_due_at: new Date('2026-09-01T12:00:20Z'),
                }),
                NOW
            )
        ).toBe('warning');
    });

    it('is on time with the target comfortably ahead', () => {
        expect(slaStateOf(row({ first_response_due_at: new Date('2026-09-01T12:30:00Z') }), NOW)).toBe(
            'ontime'
        );
    });

    it('is on time once the clock has been answered, however close it was', () => {
        expect(
            slaStateOf(
                row({
                    first_response_due_at: new Date('2026-09-01T12:00:01Z'),
                    first_response_satisfied_at: new Date('2026-09-01T12:00:00Z'),
                }),
                NOW
            )
        ).toBe('ontime');
    });

    it('closes with the conversation, whatever the clock said', () => {
        expect(
            slaStateOf(
                row({ status: 'resolved', first_response_breached_at: new Date('2026-09-01T11:00:00Z') }),
                NOW
            )
        ).toBe('closed');
    });
});

describe('targets', () => {
    it.each([
        [45, '45 sec'],
        [300, '5 min'],
        [900, '15 min'],
        [3600, '1 hour'],
        [14_400, '4 hours'],
        [16_200, '4.5 hours'],
    ])('reads %i seconds as "%s"', (seconds, expected) => {
        expect(formatTarget(seconds)).toBe(expected);
    });

    it('has nothing to say about a policy with no target', () => {
        expect(formatTarget(null)).toBeNull();
    });

    it.each([
        ['3 min', 180],
        ['45 sec', 45],
        ['4 hours', 14_400],
        ['1 hr', 3600],
        ['  10  minutes ', 600],
    ])('takes "%s" back to %i seconds', (text, expected) => {
        expect(parseTarget(text)).toBe(expected);
    });

    it('refuses to guess at something it cannot read', () => {
        // Better that the field is rejected than that a target is invented.
        expect(parseTarget('as fast as possible')).toBeNull();
        expect(parseTarget('5')).toBeNull();
        expect(parseTarget(null)).toBeNull();
    });

    it('survives the round trip the Settings screen makes', () => {
        for (const seconds of [45, 300, 900, 3600, 14_400]) {
            expect(parseTarget(formatTarget(seconds))).toBe(seconds);
        }
    });
});

describe('money', () => {
    it('reads minor units, never floats', () => {
        expect(formatMoney(184_200)).toBe('£1,842');
        expect(formatMoney(0)).toBe('£0');
    });
});

describe('a conversation the screens can render', () => {
    it('carries the customer, the policy and the wait', () => {
        const conversation = toConversation(row(), { hours: '08:00–20:00' }, NOW);

        expect(conversation).toMatchObject({
            id: 'c1',
            name: 'Amanda Smith',
            note: 'VIP · 11 orders',
            channel: 'WhatsApp',
            policy: 'VIP customers · 5 min',
            waiting: '04:12',
            state: 'ontime',
            assignee: null,
            filters: ['vip', 'delivery'],
            previousConversations: 4,
        });
        expect(conversation.customer).toEqual({
            since: 'Mar 2023',
            orders: 11,
            lifetime: '£1,842',
            tags: ['VIP', 'Delivery'],
        });
        expect(conversation.sla).toEqual({
            policy: 'VIP customers · 5 min',
            firstResponse: 'Due in 04:00',
            resolution: '4 hours',
            hours: '08:00–20:00',
        });
    });

    it('falls back to the handle when the customer has no name yet', () => {
        expect(toConversation(row({ customer_name: null }), {}, NOW).name).toBe('+44 7700 900412');
    });

    it('says how late a missed first response was', () => {
        const late = toConversation(
            row({ first_response_due_at: new Date('2026-09-01T11:58:00Z') }),
            {},
            NOW
        );
        expect(late.sla.firstResponse).toBe('Missed by 02:00');
    });

    it('says how much room an answered clock had', () => {
        const answered = toConversation(
            row({ first_response_satisfied_at: new Date('2026-09-01T12:01:00Z') }),
            {},
            NOW
        );
        expect(answered.sla.firstResponse).toBe('Answered with 03:00 to spare');
    });

    it('stops the queue clock for a resolved conversation', () => {
        const resolved = toConversation(row({ status: 'resolved' }), {}, NOW);
        expect(resolved.waiting).toBe('—');
        expect(resolved.state).toBe('closed');
    });

    it('has no order record, because no phase has connected a commerce system', () => {
        expect(toConversation(row(), {}, NOW).order).toBeNull();
    });

    it('does not invent a note for a first-time customer', () => {
        expect(toConversation(row({ customer_tags: [], customer_orders: 0 }), {}, NOW).note).toBeNull();
    });
});

describe('the thread', () => {
    it('merges messages and rule events in the order they happened', () => {
        const thread = toThread(
            [
                {
                    id: 'm1',
                    direction: 'inbound',
                    body: 'Where is my package?',
                    sent_at: new Date('2026-09-01T10:59:00Z'),
                },
                {
                    id: 'm2',
                    direction: 'outbound',
                    body: 'Dispatching a replacement.',
                    sent_at: new Date('2026-09-01T11:05:00Z'),
                },
            ],
            [
                {
                    id: 'r1',
                    rule: 'VIP + delivery keyword',
                    effect: 'Priority raised to High.',
                    created_at: new Date('2026-09-01T11:02:00Z'),
                },
            ]
        );

        expect(thread.map((m) => [m.sender, m.rule ?? m.text])).toEqual([
            ['customer', 'Where is my package?'],
            ['rule', 'VIP + delivery keyword'],
            ['agent', 'Dispatching a replacement.'],
        ]);
    });

    it('treats a system message as the agent side, not as the customer', () => {
        const [only] = toThread(
            [{ id: 'm1', direction: 'system', body: 'Channel reconnected.', sent_at: new Date() }],
            []
        );
        expect(only!.sender).toBe('agent');
    });
});

describe('a policy the Settings screen can edit', () => {
    const policyRow = (patch: Partial<PolicyRow> = {}): PolicyRow => ({
        id: 'p1',
        position: 1,
        name: 'VIP customers',
        conditions: { tags: ['VIP'], keywords: ['late', 'where is'] },
        first_response_target_seconds: 300,
        resolution_target_seconds: 14_400,
        escalates_to_name: 'Support lead',
        applies_to: 'both channels',
        ...patch,
    });

    it('reads its conditions out in words', () => {
        expect(toPolicy(policyRow())).toEqual({
            n: '01',
            name: 'VIP customers',
            condition: 'Tagged VIP; Message contains "late", "where is"',
            target: '5 min',
            resolution: '4 hours',
            escalates: 'Support lead',
            applies: 'both channels',
        });
    });

    it('calls a policy with no conditions what it is', () => {
        expect(toPolicy(policyRow({ conditions: {}, position: 3 })).condition).toBe('Default policy');
        expect(toPolicy(policyRow({ conditions: null })).condition).toBe('Default policy');
    });
});
