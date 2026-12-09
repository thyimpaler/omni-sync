/**
 * A real workspace: Postgres for reads, the service for anything that leaves
 * the building.
 *
 * Reads go straight to Supabase as the signed-in user, so row-level security
 * is what scopes them — there is no workspace filter here that, if forgotten,
 * would hand over someone else's inbox. Writes that only move a row (assign,
 * snooze, resolve) go the same way, and the database refuses them if the user's
 * role does not allow it.
 *
 * Replies are the exception and go through the service's one reply endpoint.
 * The browser cannot reach a customer: `messages_insert` requires the sender to
 * be the signed-in user, the provider credentials are not in Postgres, and the
 * endpoint is the only thing holding them.
 */
import { env } from '../lib/env';
import { getSupabase } from '../lib/supabase';
import { escalationActions } from '../content/escalation';
import { parseTarget, toConversation, toPolicy } from './map';
import type { ConversationRow, MessageRow, PolicyRow, RuleEventRow } from './map';
import type { WorkspaceSource } from './source';
import type { Conversation, MissedAction, Policy } from '../types';

export interface SupabaseSourceOptions {
    workspaceId: string;
    userId: string;
    /** The signed-in user's display name: who "assign to me" means here. */
    agentName: string;
    /** How long a snooze lasts until the screens offer a choice of duration. */
    snoozeSeconds?: number;
}

/** REST hands back ISO strings; the mapper works in Dates. */
const date = (value: string | null): Date | null => (value === null ? null : new Date(value));

interface OverviewJson {
    id: string;
    subject: string | null;
    status: Conversation['status'];
    awaiting_since: string | null;
    assignee_name: string | null;
    channel_type: string;
    customer_name: string | null;
    customer_handle: string;
    customer_tags: string[] | null;
    customer_orders: number;
    customer_lifetime_minor: number;
    customer_since: string;
    policy_name: string | null;
    policy_first_response_seconds: number | null;
    policy_resolution_seconds: number | null;
    first_response_due_at: string | null;
    first_response_satisfied_at: string | null;
    first_response_breached_at: string | null;
    last_message_body: string | null;
    previous_conversations: number;
}

const conversationRow = (json: OverviewJson): ConversationRow => ({
    id: json.id,
    subject: json.subject,
    status: json.status,
    awaiting_since: date(json.awaiting_since),
    assignee_name: json.assignee_name,
    channel_type: json.channel_type,
    customer_name: json.customer_name,
    customer_handle: json.customer_handle,
    customer_tags: json.customer_tags ?? [],
    customer_orders: json.customer_orders,
    customer_lifetime_minor: json.customer_lifetime_minor,
    customer_since: new Date(json.customer_since),
    policy_name: json.policy_name,
    policy_first_response_seconds: json.policy_first_response_seconds,
    policy_resolution_seconds: json.policy_resolution_seconds,
    first_response_due_at: date(json.first_response_due_at),
    first_response_satisfied_at: date(json.first_response_satisfied_at),
    first_response_breached_at: date(json.first_response_breached_at),
    last_message_body: json.last_message_body,
    previous_conversations: Number(json.previous_conversations),
});

const groupBy = <T>(rows: T[], key: (row: T) => string): Map<string, T[]> => {
    const grouped = new Map<string, T[]>();
    for (const row of rows) {
        const existing = grouped.get(key(row));
        if (existing) existing.push(row);
        else grouped.set(key(row), [row]);
    }
    return grouped;
};

/**
 * How many messages the inbox pulls in one go. The thread of the open
 * conversation is what a reader actually looks at; this is enough to render
 * every thread in a working inbox without a second query per row, and the
 * point at which it stops being enough is the point at which the thread wants
 * its own query.
 */
const MESSAGE_LIMIT = 500;

export const createSupabaseSource = (options: SupabaseSourceOptions): WorkspaceSource => {
    const { workspaceId, userId, agentName } = options;
    const snoozeSeconds = options.snoozeSeconds ?? 3600;

    /** Display name to user id, for assignment. Loaded with the member list. */
    let membersByName = new Map<string, string>();

    const client = () => getSupabase();

    const failOn = (what: string, error: { message: string } | null) => {
        if (error) throw new Error(`${what}: ${error.message}`);
    };

    const accessToken = async (): Promise<string> => {
        const supabase = await client();
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        if (!token) throw new Error('Your session has expired. Sign in again to reply.');
        return token;
    };

    return {
        key: `workspace:${workspaceId}`,
        currentAgent: agentName,
        readOnly: false,

        async listConversations(): Promise<Conversation[]> {
            const supabase = await client();

            const [overview, members, hours] = await Promise.all([
                supabase
                    .from('conversation_overview')
                    .select('*')
                    .order('awaiting_since', { ascending: true, nullsFirst: false }),
                supabase.from('memberships').select('user_id, display_name'),
                supabase.from('business_hours').select('weekday, opens_at, closes_at').order('weekday'),
            ]);

            failOn('Could not load the inbox', overview.error);
            failOn('Could not load the team', members.error);

            membersByName = new Map(
                ((members.data ?? []) as Array<{ user_id: string; display_name: string | null }>)
                    .filter((row) => row.display_name)
                    .map((row) => [row.display_name as string, row.user_id])
            );

            const rows = ((overview.data ?? []) as OverviewJson[]).map(conversationRow);
            if (rows.length === 0) return [];

            const open = (hours.data ?? []) as Array<{ opens_at: string; closes_at: string }>;
            const hoursLine =
                open.length > 0 && open[0]
                    ? `${open[0].opens_at.slice(0, 5)}–${open[0].closes_at.slice(0, 5)}`
                    : 'No business hours set';

            const ids = rows.map((row) => row.id);

            const [messages, ruleEvents] = await Promise.all([
                supabase
                    .from('messages')
                    .select('id, conversation_id, direction, body, sent_at')
                    .in('conversation_id', ids)
                    .order('sent_at', { ascending: true })
                    .limit(MESSAGE_LIMIT),
                supabase
                    .from('rule_events')
                    .select('id, conversation_id, rule, effect, created_at')
                    .in('conversation_id', ids)
                    .order('created_at', { ascending: true }),
            ]);

            failOn('Could not load the threads', messages.error);
            failOn('Could not load the rule history', ruleEvents.error);

            type MessageJson = Omit<MessageRow, 'sent_at'> & { conversation_id: string; sent_at: string };
            type RuleJson = Omit<RuleEventRow, 'created_at'> & {
                conversation_id: string;
                created_at: string;
            };

            const threads = groupBy(
                ((messages.data ?? []) as unknown as MessageJson[]).map((row) => ({
                    ...row,
                    sent_at: new Date(row.sent_at),
                })),
                (row) => row.conversation_id
            );

            const rules = groupBy(
                ((ruleEvents.data ?? []) as unknown as RuleJson[]).map((row) => ({
                    ...row,
                    created_at: new Date(row.created_at),
                })),
                (row) => row.conversation_id
            );

            const now = new Date();
            return rows.map((row) =>
                toConversation(
                    row,
                    {
                        messages: threads.get(row.id) ?? [],
                        ruleEvents: rules.get(row.id) ?? [],
                        hours: hoursLine,
                    },
                    now
                )
            );
        },

        async listPolicies(): Promise<Policy[]> {
            const supabase = await client();
            const { data, error } = await supabase
                .from('policy_overview')
                .select('*')
                .eq('active', true)
                .order('position');

            failOn('Could not load the policies', error);
            return ((data ?? []) as PolicyRow[]).map(toPolicy);
        },

        async listMissedActions(): Promise<MissedAction[]> {
            const supabase = await client();
            const { data, error } = await supabase
                .from('workspaces')
                .select('escalation')
                .eq('id', workspaceId)
                .single();

            failOn('Could not load the escalation settings', error);
            const saved = (data?.escalation ?? {}) as Record<string, boolean>;

            return escalationActions.map((action) => ({
                title: action.title,
                note: action.note,
                on: saved[action.title] ?? action.default,
            }));
        },

        async assign(id: string, agent: string | null): Promise<void> {
            const assigneeId =
                agent === null ? null : (membersByName.get(agent) ?? (agent === agentName ? userId : null));
            if (agent !== null && assigneeId === null) {
                throw new Error(`${agent} is not a member of this workspace.`);
            }

            const supabase = await client();
            const { error } = await supabase
                .from('conversations')
                .update({ assignee_id: assigneeId })
                .eq('id', id);

            failOn('Could not assign the conversation', error);
        },

        async assignMany(ids: string[], agent: string | null): Promise<void> {
            if (ids.length === 0) return;
            const assigneeId = agent === null ? null : (membersByName.get(agent) ?? userId);

            const supabase = await client();
            const { error } = await supabase
                .from('conversations')
                .update({ assignee_id: assigneeId })
                .in('id', ids);

            failOn('Could not assign the conversations', error);
        },

        async setStatus(id: string, status: Conversation['status']): Promise<void> {
            // The check constraints insist a snoozed conversation has a wake-up
            // time and a resolved one has a resolution time, which is what stops
            // a half-finished status change.
            const patch =
                status === 'snoozed'
                    ? {
                          status,
                          snoozed_until: new Date(Date.now() + snoozeSeconds * 1000).toISOString(),
                          resolved_at: null,
                      }
                    : status === 'resolved'
                      ? { status, resolved_at: new Date().toISOString(), snoozed_until: null }
                      : { status, snoozed_until: null, resolved_at: null };

            const supabase = await client();
            const { error } = await supabase.from('conversations').update(patch).eq('id', id);

            failOn('Could not change the conversation', error);
        },

        async sendReply(id: string, text: string): Promise<void> {
            const token = await accessToken();

            const response = await fetch(`${env.apiBase}/conversations/${id}/reply`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ text }),
                // A reply that hangs leaves an agent typing into nothing.
                signal: AbortSignal.timeout(15_000),
            });

            if (!response.ok) {
                const detail = await response.json().catch(() => null);
                const message =
                    detail && typeof detail === 'object' && 'error' in detail
                        ? String((detail as { error: unknown }).error)
                        : `The reply was not sent (${response.status}).`;
                throw new Error(message);
            }
        },

        async savePolicies(next: Policy[]): Promise<void> {
            const supabase = await client();

            // Positions are the identity the Settings screen edits by. Rows that
            // are still there get their targets updated; the conditions are left
            // alone, because the screen edits them as prose and nothing parses
            // prose back into the jsonb the server matches on.
            const existing = await supabase
                .from('policies')
                .select('id, position')
                .eq('workspace_id', workspaceId);

            failOn('Could not read the policies', existing.error);
            const byPosition = new Map(
                ((existing.data ?? []) as Array<{ id: string; position: number }>).map((row) => [
                    row.position,
                    row.id,
                ])
            );

            for (const [index, policy] of next.entries()) {
                const position = index + 1;
                const patch = {
                    name: policy.name,
                    first_response_target_seconds: parseTarget(policy.target),
                    resolution_target_seconds: parseTarget(policy.resolution),
                    applies_to: policy.applies,
                };

                const id = byPosition.get(position);
                const { error } = id
                    ? await supabase.from('policies').update(patch).eq('id', id)
                    : await supabase
                          .from('policies')
                          .insert({ ...patch, workspace_id: workspaceId, position });

                failOn(`Could not save "${policy.name}"`, error);
                byPosition.delete(position);
            }

            // Whatever is left was deleted on screen. Conversations keep their
            // history: policy_id is set to null, not cascaded.
            for (const id of byPosition.values()) {
                const { error } = await supabase.from('policies').delete().eq('id', id);
                failOn('Could not remove a policy', error);
            }
        },

        async toggleMissedAction(title: string): Promise<void> {
            const supabase = await client();
            const current = await supabase
                .from('workspaces')
                .select('escalation')
                .eq('id', workspaceId)
                .single();

            failOn('Could not read the escalation settings', current.error);

            const saved = (current.data?.escalation ?? {}) as Record<string, boolean>;
            const fallback = escalationActions.find((action) => action.title === title)?.default ?? false;

            const { error } = await supabase
                .from('workspaces')
                .update({ escalation: { ...saved, [title]: !(saved[title] ?? fallback) } })
                .eq('id', workspaceId);

            failOn('Could not save the escalation settings', error);
        },

        subscribe(onChange: () => void): () => void {
            let dispose = () => {};

            void client().then((supabase) => {
                const channel = supabase
                    .channel(`workspace:${workspaceId}`)
                    .on(
                        'postgres_changes',
                        {
                            event: '*',
                            schema: 'public',
                            table: 'conversations',
                            filter: `workspace_id=eq.${workspaceId}`,
                        },
                        onChange
                    )
                    .on(
                        'postgres_changes',
                        {
                            event: 'INSERT',
                            schema: 'public',
                            table: 'messages',
                            filter: `workspace_id=eq.${workspaceId}`,
                        },
                        onChange
                    )
                    .on(
                        'postgres_changes',
                        {
                            event: '*',
                            schema: 'public',
                            table: 'sla_state',
                            filter: `workspace_id=eq.${workspaceId}`,
                        },
                        onChange
                    )
                    .subscribe();

                dispose = () => {
                    void supabase.removeChannel(channel);
                };
            });

            return () => dispose();
        },
    };
};
