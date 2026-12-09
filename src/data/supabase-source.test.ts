import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fakeSupabase } from '../test/fake-supabase';
import type { FakeSupabase, RecordedCall } from '../test/fake-supabase';
import { createSupabaseSource } from './supabase-source';

const supabase = vi.hoisted(() => ({ current: null as FakeSupabase | null }));

vi.mock('../lib/supabase', () => ({
    getSupabase: () => Promise.resolve(supabase.current!.client),
}));

const WORKSPACE = 'workspace-1';
const USER = 'user-1';

const source = (overrides?: Parameters<typeof createSupabaseSource>[0]) =>
    createSupabaseSource({
        workspaceId: WORKSPACE,
        userId: USER,
        agentName: 'Alex A.',
        ...overrides,
    });

const use = (answers: Parameters<typeof fakeSupabase>[0], options?: Parameters<typeof fakeSupabase>[1]) => {
    supabase.current = fakeSupabase(answers, options);
    return supabase.current;
};

const call = (fake: FakeSupabase, table: string, verb: RecordedCall['verb']) =>
    fake.calls.find((entry) => entry.table === table && entry.verb === verb);

const overviewRow = {
    id: 'c1',
    subject: 'Package not delivered',
    status: 'open',
    awaiting_since: '2026-09-01T11:55:48.000Z',
    assignee_name: null,
    channel_type: 'whatsapp',
    customer_name: 'Amanda Smith',
    customer_handle: '+44 7700 900412',
    customer_tags: ['VIP'],
    customer_orders: 11,
    customer_lifetime_minor: 184_200,
    customer_since: '2023-03-14T09:00:00.000Z',
    policy_name: 'VIP customers',
    policy_first_response_seconds: 300,
    policy_resolution_seconds: 14_400,
    first_response_due_at: '2026-09-01T12:04:00.000Z',
    first_response_satisfied_at: null,
    first_response_breached_at: null,
    last_message_body: 'Where is my package??',
    previous_conversations: 4,
};

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('loading an inbox', () => {
    it('reads the overview, the thread and the business hours, and shapes a conversation', async () => {
        const fake = use({
            conversation_overview: { data: [overviewRow] },
            memberships: { data: [{ user_id: 'user-2', display_name: 'Priya O.' }] },
            business_hours: { data: [{ weekday: 1, opens_at: '08:00:00', closes_at: '20:00:00' }] },
            messages: {
                data: [
                    {
                        id: 'm1',
                        conversation_id: 'c1',
                        direction: 'inbound',
                        body: 'Where is my package??',
                        sent_at: '2026-09-01T10:59:00.000Z',
                    },
                ],
            },
            rule_events: {
                data: [
                    {
                        id: 'r1',
                        conversation_id: 'c1',
                        rule: 'VIP + delivery keyword',
                        effect: 'Priority raised to High.',
                        created_at: '2026-09-01T11:02:00.000Z',
                    },
                ],
            },
        });

        const [conversation] = await source().listConversations();

        expect(conversation).toMatchObject({
            id: 'c1',
            name: 'Amanda Smith',
            channel: 'WhatsApp',
            policy: 'VIP customers · 5 min',
            status: 'open',
        });
        expect(conversation!.messages.map((m) => m.sender)).toEqual(['customer', 'rule']);
        expect(conversation!.sla.hours).toBe('08:00–20:00');

        // Sorted by the wait, longest first, by the database rather than here.
        const order = call(fake, 'conversation_overview', 'select')?.chain.find(
            (step) => step.method === 'order'
        );
        expect(order?.args[0]).toBe('awaiting_since');

        // Threads are fetched for the conversations on screen, not the lot.
        const messages = call(fake, 'messages', 'select');
        expect(messages?.chain.find((step) => step.method === 'in')?.args[1]).toEqual(['c1']);
    });

    it('asks for nothing else when the inbox is empty', async () => {
        const fake = use({ conversation_overview: { data: [] } });

        expect(await source().listConversations()).toEqual([]);
        expect(call(fake, 'messages', 'select')).toBeUndefined();
    });

    it('reports what the database said when a read fails', async () => {
        use({ conversation_overview: { error: { message: 'JWT expired' } } });

        await expect(source().listConversations()).rejects.toThrow(/Could not load the inbox: JWT expired/);
    });
});

describe('assigning', () => {
    it('writes the user id behind a display name', async () => {
        const fake = use({
            conversation_overview: { data: [overviewRow] },
            memberships: { data: [{ user_id: 'user-2', display_name: 'Priya O.' }] },
        });

        const workspace = source();
        await workspace.listConversations();
        await workspace.assign('c1', 'Priya O.');

        expect(call(fake, 'conversations', 'update')?.payload).toEqual({ assignee_id: 'user-2' });
    });

    it('clears the assignment with null, not with a name', async () => {
        const fake = use({});
        await source().assign('c1', null);
        expect(call(fake, 'conversations', 'update')?.payload).toEqual({ assignee_id: null });
    });

    it('refuses a name this workspace does not know, without writing', async () => {
        const fake = use({});

        await expect(source().assign('c1', 'Someone Else')).rejects.toThrow(/Someone Else is not a member/);
        expect(call(fake, 'conversations', 'update')).toBeUndefined();
    });

    it('knows the signed-in user before the member list has loaded', async () => {
        const fake = use({});
        await source().assign('c1', 'Alex A.');
        expect(call(fake, 'conversations', 'update')?.payload).toEqual({ assignee_id: USER });
    });

    it('assigns a batch in one statement', async () => {
        const fake = use({});
        await source().assignMany(['c1', 'c2'], 'Alex A.');

        const update = call(fake, 'conversations', 'update');
        expect(update?.payload).toEqual({ assignee_id: USER });
        expect(update?.chain.find((step) => step.method === 'in')?.args[1]).toEqual(['c1', 'c2']);
    });

    it('does not send an empty batch', async () => {
        const fake = use({});
        await source().assignMany([], 'Alex A.');
        expect(fake.calls).toHaveLength(0);
    });
});

describe('changing a status', () => {
    it('gives a snooze the wake-up time the schema insists on', async () => {
        const fake = use({});
        await source({
            workspaceId: WORKSPACE,
            userId: USER,
            agentName: 'Alex A.',
            snoozeSeconds: 1800,
        }).setStatus('c1', 'snoozed');

        const patch = call(fake, 'conversations', 'update')?.payload as {
            status: string;
            snoozed_until: string;
            resolved_at: null;
        };
        expect(patch.status).toBe('snoozed');
        expect(patch.resolved_at).toBeNull();
        const waking = new Date(patch.snoozed_until).getTime() - Date.now();
        expect(waking).toBeGreaterThan(1700 * 1000);
        expect(waking).toBeLessThanOrEqual(1800 * 1000);
    });

    it('stamps a resolution and clears any snooze', async () => {
        const fake = use({});
        await source().setStatus('c1', 'resolved');

        const patch = call(fake, 'conversations', 'update')?.payload as Record<string, unknown>;
        expect(patch.status).toBe('resolved');
        expect(patch.resolved_at).toEqual(expect.any(String));
        expect(patch.snoozed_until).toBeNull();
    });

    it('clears both timestamps when a conversation is reopened', async () => {
        const fake = use({});
        await source().setStatus('c1', 'open');

        expect(call(fake, 'conversations', 'update')?.payload).toEqual({
            status: 'open',
            snoozed_until: null,
            resolved_at: null,
        });
    });
});

describe('replying', () => {
    it('goes through the service, with the session as the bearer', async () => {
        use({});
        const fetchMock = vi.fn(() => Promise.resolve({ ok: true, status: 202, json: () => ({}) }));
        vi.stubGlobal('fetch', fetchMock);

        await source().sendReply('c1', 'Replacement dispatched today.');

        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toMatch(/\/conversations\/c1\/reply$/);
        expect(init.method).toBe('POST');
        expect((init.headers as Record<string, string>).authorization).toBe('Bearer test-token');
        expect(JSON.parse(init.body as string)).toEqual({ text: 'Replacement dispatched today.' });
    });

    it('never posts without a session', async () => {
        use({}, { accessToken: null });
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        await expect(source().sendReply('c1', 'Hello?')).rejects.toThrow(/session has expired/i);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("passes the service's own refusal on, rather than inventing one", async () => {
        use({});
        vi.stubGlobal(
            'fetch',
            vi.fn(() =>
                Promise.resolve({
                    ok: false,
                    status: 403,
                    json: () => Promise.resolve({ error: 'This workspace is a demo.' }),
                })
            )
        );

        await expect(source().sendReply('c1', 'Hello?')).rejects.toThrow('This workspace is a demo.');
    });

    it('still says something useful when the failure has no body', async () => {
        use({});
        vi.stubGlobal(
            'fetch',
            vi.fn(() =>
                Promise.resolve({ ok: false, status: 502, json: () => Promise.reject(new Error('no body')) })
            )
        );

        await expect(source().sendReply('c1', 'Hello?')).rejects.toThrow(/not sent \(502\)/);
    });
});

describe('saving the policies', () => {
    it('updates what is there, inserts what is new and removes what went', async () => {
        const fake = use({
            policies: ({ verb }) =>
                verb === 'select'
                    ? {
                          data: [
                              { id: 'p1', position: 1 },
                              { id: 'p3', position: 3 },
                          ],
                      }
                    : {},
        });

        await source().savePolicies([
            {
                n: '01',
                name: 'VIP customers',
                condition: 'Tagged VIP',
                target: '3 min',
                resolution: '4 hours',
                escalates: 'Support lead',
                applies: 'both channels',
            },
            {
                n: '02',
                name: 'New policy',
                condition: 'Everything else',
                target: '15 min',
                resolution: null,
                escalates: null,
                applies: null,
            },
        ]);

        const updates = fake.calls.filter((c) => c.table === 'policies' && c.verb === 'update');
        expect(updates).toHaveLength(1);
        expect(updates[0]!.payload).toEqual({
            name: 'VIP customers',
            first_response_target_seconds: 180,
            resolution_target_seconds: 14_400,
            applies_to: 'both channels',
        });

        const inserts = fake.calls.filter((c) => c.table === 'policies' && c.verb === 'insert');
        expect(inserts).toHaveLength(1);
        expect(inserts[0]!.payload).toMatchObject({
            name: 'New policy',
            position: 2,
            workspace_id: WORKSPACE,
            first_response_target_seconds: 900,
            resolution_target_seconds: null,
        });

        // Position 3 is gone from the screen, so it goes from the table too.
        const deletes = fake.calls.filter((c) => c.table === 'policies' && c.verb === 'delete');
        expect(deletes).toHaveLength(1);
        expect(deletes[0]!.chain.find((step) => step.method === 'eq')?.args).toEqual(['id', 'p3']);
    });

    it('says which policy failed to save', async () => {
        use({
            policies: ({ verb }) =>
                verb === 'select'
                    ? { data: [{ id: 'p1', position: 1 }] }
                    : { error: { message: 'new row violates row-level security policy' } },
        });

        await expect(
            source().savePolicies([
                {
                    n: '01',
                    name: 'VIP customers',
                    condition: 'Tagged VIP',
                    target: '5 min',
                    resolution: null,
                    escalates: null,
                    applies: null,
                },
            ])
        ).rejects.toThrow(/Could not save "VIP customers": new row violates/);
    });
});

describe('the escalation switches', () => {
    it('reads the stored state over the product defaults', async () => {
        use({
            workspaces: { data: { escalation: { 'Notify the escalation contact': false } } },
        });

        const actions = await source().listMissedActions();

        expect(actions.find((a) => a.title === 'Notify the escalation contact')?.on).toBe(false);
        expect(actions.find((a) => a.title === 'Move to the top of the queue')?.on).toBe(true);
        expect(actions.every((a) => a.note.length > 0)).toBe(true);
    });

    it('flips a switch against its default when nothing is stored yet', async () => {
        const fake = use({
            workspaces: ({ verb }) => (verb === 'select' ? { data: { escalation: {} } } : {}),
        });

        await source().toggleMissedAction('Move to the top of the queue');

        expect(call(fake, 'workspaces', 'update')?.payload).toEqual({
            escalation: { 'Move to the top of the queue': false },
        });
    });

    it('keeps the other switches as they were', async () => {
        const fake = use({
            workspaces: ({ verb }) =>
                verb === 'select' ? { data: { escalation: { 'Move to the top of the queue': false } } } : {},
        });

        await source().toggleMissedAction('Send a holding message to the customer');

        expect(call(fake, 'workspaces', 'update')?.payload).toEqual({
            escalation: {
                'Move to the top of the queue': false,
                'Send a holding message to the customer': true,
            },
        });
    });
});

describe('realtime', () => {
    let fake: FakeSupabase;

    beforeEach(() => {
        fake = use({});
    });

    it('subscribes to this workspace only, and unsubscribes when told', async () => {
        const onChange = vi.fn();
        const stop = source().subscribe!(onChange);

        // The subscription is set up asynchronously, with the client.
        await vi.waitFor(() => expect(fake.channels).toHaveLength(1));

        const channel = fake.channels[0]!;
        expect(channel.name).toBe(`workspace:${WORKSPACE}`);
        expect(
            channel.handlers.every(
                (handler) => (handler.config.filter as string) === `workspace_id=eq.${WORKSPACE}`
            )
        ).toBe(true);

        channel.fire();
        expect(onChange).toHaveBeenCalled();

        stop();
        expect(fake.removed).toContain(channel);
    });

    it('watches the conversations, their messages and their clocks', async () => {
        source().subscribe!(() => {});
        await vi.waitFor(() => expect(fake.channels).toHaveLength(1));

        expect(fake.channels[0]!.handlers.map((handler) => handler.config.table)).toEqual([
            'conversations',
            'messages',
            'sla_state',
        ]);
    });
});
