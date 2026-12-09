/**
 * The sandbox workspace behind `/example`.
 *
 * The public demo has to work with no account, no backend and no network, and
 * it has to keep showing the figures the design specified — so this source
 * serves the seed in the view model's own shape and mutates it in memory.
 * Every visitor gets their own copy, built fresh on load: one visitor
 * resolving a conversation cannot change what the next one sees.
 *
 * It is a real implementation of `WorkspaceSource`, not a stub. The screens
 * exercise the same provider, the same query keys and the same optimistic
 * updates they will use against Postgres.
 */
import type { Conversation, MissedAction, Policy } from '../types';
import { conversations as seedConversations } from './seed/conversations';
import { missedActions as seedMissedActions, policies as seedPolicies } from './seed/policies';
import { agentMessageTime } from './source';
import type { WorkspaceSource } from './source';

/** The demo's own agent. A real workspace uses the signed-in user's name. */
export const SANDBOX_AGENT = 'Alex A.';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export const createSandboxSource = (): WorkspaceSource => {
    let conversations = clone(seedConversations);
    let policies = clone(seedPolicies);
    let missedActions = clone(seedMissedActions);

    const patch = (id: string, change: (c: Conversation) => Conversation) => {
        conversations = conversations.map((c) => (c.id === id ? change(c) : c));
    };

    return {
        key: 'sandbox',
        currentAgent: SANDBOX_AGENT,
        readOnly: true,

        listConversations: () => Promise.resolve(clone(conversations)),
        listPolicies: () => Promise.resolve(clone(policies)),
        listMissedActions: () => Promise.resolve(clone(missedActions)),

        assign: (id, agent) => {
            patch(id, (c) => ({ ...c, assignee: agent }));
            return Promise.resolve();
        },

        assignMany: (ids, agent) => {
            const wanted = new Set(ids);
            conversations = conversations.map((c) => (wanted.has(c.id) ? { ...c, assignee: agent } : c));
            return Promise.resolve();
        },

        setStatus: (id, status) => {
            patch(id, (c) =>
                status === 'open'
                    ? { ...c, status, state: 'ontime', waiting: '00:00' }
                    : { ...c, status, state: 'closed', waiting: '—' }
            );
            return Promise.resolve();
        },

        sendReply: (id, text) => {
            patch(id, (c) => ({
                ...c,
                preview: text,
                status: 'open',
                state: 'ontime',
                waiting: '00:00',
                assignee: c.assignee ?? SANDBOX_AGENT,
                messages: [
                    ...c.messages,
                    {
                        id: `${c.id}-${c.messages.length + 1}`,
                        sender: 'agent',
                        time: agentMessageTime(),
                        text,
                    },
                ],
            }));
            return Promise.resolve();
        },

        savePolicies: (next) => {
            policies = clone(next);
            return Promise.resolve();
        },

        toggleMissedAction: (title) => {
            missedActions = missedActions.map((a: MissedAction) =>
                a.title === title ? { ...a, on: !a.on } : a
            );
            return Promise.resolve();
        },
    };
};
