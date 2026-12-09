import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import type { ReactNode } from 'react';
import type { Conversation, Policy } from '../types';
import { WorkspaceContext, waitingSeconds } from './workspace-context';
import { createSandboxSource } from '../data/sandbox-source';
import { agentMessageTime } from '../data/source';
import type { WorkspaceSource } from '../data/source';
import type { MissedAction } from '../types';

/* Stable empties: `data ?? []` would hand every memo below a new array on each
   render, which is the difference between a derived value and a recomputed one. */
const NO_CONVERSATIONS: Conversation[] = [];
const NO_POLICIES: Policy[] = [];
const NO_ACTIONS: MissedAction[] = [];

/**
 * Holds the workspace the screens share — and, since phase 3, holds it over a
 * `WorkspaceSource` rather than in `useState`.
 *
 * The exported surface is deliberately the same one the screens were built
 * against in phase 1: `assign`, `snooze`, `resolve`, `sendReply` and the rest
 * still look like local function calls and still take effect immediately. What
 * changed is underneath. Every action now writes through the source and is
 * applied to the cache first, so the inbox still feels instant against a
 * database on the other side of a network, and rolls back with a message if
 * the write is refused — which is exactly what happens when row-level security
 * says a viewer may not assign.
 *
 * The provider is also the only place that knows which source is in play: the
 * sandbox behind `/example`, or a real workspace.
 */
export const WorkspaceProvider = ({
    children,
    source,
}: {
    children: ReactNode;
    source?: WorkspaceSource;
}) => {
    // One sandbox per mount, so a visitor's demo is their own.
    const sandbox = useMemo(() => createSandboxSource(), []);
    const active = source ?? sandbox;

    const queryClient = useQueryClient();
    const conversationsKey = useMemo(() => [active.key, 'conversations'], [active.key]);
    const policiesKey = useMemo(() => [active.key, 'policies'], [active.key]);
    const escalationKey = useMemo(() => [active.key, 'escalation'], [active.key]);

    const conversationsQuery = useQuery({
        queryKey: conversationsKey,
        queryFn: () => active.listConversations(),
    });
    const policiesQuery = useQuery({ queryKey: policiesKey, queryFn: () => active.listPolicies() });
    const escalationQuery = useQuery({
        queryKey: escalationKey,
        queryFn: () => active.listMissedActions(),
    });

    const conversations = conversationsQuery.data ?? NO_CONVERSATIONS;
    const policies = policiesQuery.data ?? NO_POLICIES;
    const missedActions = escalationQuery.data ?? NO_ACTIONS;

    // Realtime where the source has it: the inbox is a shared screen, and an
    // agent should not have to reload to see a colleague take a conversation.
    useEffect(() => {
        if (!active.subscribe) return;
        return active.subscribe(() => {
            void queryClient.invalidateQueries({ queryKey: conversationsKey });
        });
    }, [active, conversationsKey, queryClient]);

    /**
     * The optimistic half of every conversation action: change the cache now,
     * keep what was there, and put it back if the write fails.
     */
    const optimistic = useCallback(
        async (change: (conversations: Conversation[]) => Conversation[]) => {
            await queryClient.cancelQueries({ queryKey: conversationsKey });
            const previous = queryClient.getQueryData<Conversation[]>(conversationsKey);
            queryClient.setQueryData<Conversation[]>(conversationsKey, (current) => change(current ?? []));
            return previous;
        },
        [conversationsKey, queryClient]
    );

    const rollback = useCallback(
        (previous: Conversation[] | undefined, error: unknown) => {
            if (previous) queryClient.setQueryData(conversationsKey, previous);
            toast.error(error instanceof Error ? error.message : 'That did not go through.');
        },
        [conversationsKey, queryClient]
    );

    const settle = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: conversationsKey });
    }, [conversationsKey, queryClient]);

    const patch = (id: string, change: (c: Conversation) => Conversation) => (list: Conversation[]) =>
        list.map((c) => (c.id === id ? change(c) : c));

    const { mutate: assignNow } = useMutation({
        mutationFn: ({ id, agent }: { id: string; agent: string | null }) => active.assign(id, agent),
        onMutate: ({ id, agent }) => optimistic(patch(id, (c) => ({ ...c, assignee: agent }))),
        onError: (error, _variables, previous) => rollback(previous, error),
        onSettled: settle,
    });

    const { mutate: assignManyNow } = useMutation({
        mutationFn: ({ ids, agent }: { ids: string[]; agent: string | null }) =>
            active.assignMany(ids, agent),
        onMutate: ({ ids, agent }) => {
            const wanted = new Set(ids);
            return optimistic((list) => list.map((c) => (wanted.has(c.id) ? { ...c, assignee: agent } : c)));
        },
        onError: (error, _variables, previous) => rollback(previous, error),
        onSettled: settle,
    });

    const { mutate: setStatusNow } = useMutation({
        mutationFn: ({ id, status }: { id: string; status: Conversation['status'] }) =>
            active.setStatus(id, status),
        onMutate: ({ id, status }) =>
            optimistic(
                patch(id, (c) =>
                    status === 'open'
                        ? { ...c, status, state: 'ontime', waiting: '00:00' }
                        : { ...c, status, state: 'closed', waiting: '—' }
                )
            ),
        onError: (error, _variables, previous) => rollback(previous, error),
        onSettled: settle,
    });

    const { mutate: replyNow } = useMutation({
        mutationFn: ({ id, text }: { id: string; text: string }) => active.sendReply(id, text),
        onMutate: ({ id, text }) =>
            optimistic(
                patch(id, (c) => ({
                    ...c,
                    preview: text,
                    status: 'open',
                    state: 'ontime',
                    waiting: '—',
                    assignee: c.assignee ?? active.currentAgent,
                    messages: [
                        ...c.messages,
                        {
                            id: `pending-${c.messages.length + 1}`,
                            sender: 'agent',
                            time: agentMessageTime(),
                            text,
                        },
                    ],
                }))
            ),
        onError: (error, _variables, previous) => rollback(previous, error),
        onSettled: settle,
    });

    const { mutate: savePoliciesNow } = useMutation({
        mutationFn: (next: Policy[]) => active.savePolicies(next),
        onMutate: async (next) => {
            await queryClient.cancelQueries({ queryKey: policiesKey });
            const previous = queryClient.getQueryData<Policy[]>(policiesKey);
            queryClient.setQueryData<Policy[]>(policiesKey, next);
            return previous;
        },
        onError: (error, _next, previous) => {
            if (previous) queryClient.setQueryData(policiesKey, previous);
            toast.error(error instanceof Error ? error.message : 'The policies were not saved.');
        },
        onSettled: () => {
            void queryClient.invalidateQueries({ queryKey: policiesKey });
        },
    });

    const { mutate: toggleActionNow } = useMutation({
        mutationFn: (title: string) => active.toggleMissedAction(title),
        onMutate: async (title) => {
            await queryClient.cancelQueries({ queryKey: escalationKey });
            const previous = queryClient.getQueryData(escalationKey);
            queryClient.setQueryData(escalationKey, (current: typeof missedActions | undefined) =>
                (current ?? []).map((action) =>
                    action.title === title ? { ...action, on: !action.on } : action
                )
            );
            return previous;
        },
        onError: (error, _title, previous) => {
            if (previous) queryClient.setQueryData(escalationKey, previous);
            toast.error(error instanceof Error ? error.message : 'That switch did not save.');
        },
        onSettled: () => {
            void queryClient.invalidateQueries({ queryKey: escalationKey });
        },
    });

    const assign = useCallback((id: string, agent: string | null) => assignNow({ id, agent }), [assignNow]);
    const snooze = useCallback((id: string) => setStatusNow({ id, status: 'snoozed' }), [setStatusNow]);
    const resolve = useCallback((id: string) => setStatusNow({ id, status: 'resolved' }), [setStatusNow]);
    const reopen = useCallback((id: string) => setStatusNow({ id, status: 'open' }), [setStatusNow]);
    const sendReply = useCallback((id: string, text: string) => replyNow({ id, text }), [replyNow]);
    const savePolicies = useCallback((next: Policy[]) => savePoliciesNow(next), [savePoliciesNow]);
    const toggleMissedAction = useCallback((title: string) => toggleActionNow(title), [toggleActionNow]);

    // '' until the first conversation arrives; ChatWindow renders its own empty
    // state. Derived rather than stored, so a reload cannot leave a selection
    // pointing at a conversation this workspace does not have.
    const [chosenId, setChosenId] = useState<string | null>(null);
    const activeId = useMemo(() => {
        if (chosenId && conversations.some((c) => c.id === chosenId)) return chosenId;
        return conversations[0]?.id ?? '';
    }, [chosenId, conversations]);

    /** The longest-waiting unassigned conversation, which "Take next" claims. */
    const nextUnassigned = useMemo(() => {
        const open = conversations.filter((c) => c.status === 'open' && !c.assignee);
        return open.sort((a, b) => waitingSeconds(b.waiting) - waitingSeconds(a.waiting))[0] ?? null;
    }, [conversations]);

    const takeNext = useCallback(() => {
        if (!nextUnassigned) return null;
        assign(nextUnassigned.id, active.currentAgent);
        setChosenId(nextUnassigned.id);
        return nextUnassigned;
    }, [nextUnassigned, assign, active]);

    const assignAllUnassigned = useCallback(() => {
        const ids = conversations.filter((c) => c.status === 'open' && !c.assignee).map((c) => c.id);
        if (ids.length > 0) assignManyNow({ ids, agent: active.currentAgent });
    }, [conversations, assignManyNow, active]);

    const saving = useIsMutating({ mutationKey: undefined }) > 0;
    const error =
        (conversationsQuery.error as Error | null) ??
        (policiesQuery.error as Error | null) ??
        (escalationQuery.error as Error | null) ??
        null;

    const value = useMemo(
        () => ({
            conversations,
            activeId,
            setActiveId: setChosenId,
            assign,
            snooze,
            resolve,
            reopen,
            takeNext,
            nextUnassigned,
            assignAllUnassigned,
            sendReply,
            policies,
            savePolicies,
            missedActions,
            toggleMissedAction,
            currentAgent: active.currentAgent,
            readOnly: active.readOnly,
            loading: conversationsQuery.isPending || policiesQuery.isPending || escalationQuery.isPending,
            error,
            saving,
        }),
        [
            conversations,
            activeId,
            assign,
            snooze,
            resolve,
            reopen,
            takeNext,
            nextUnassigned,
            assignAllUnassigned,
            sendReply,
            policies,
            savePolicies,
            missedActions,
            toggleMissedAction,
            active,
            conversationsQuery.isPending,
            policiesQuery.isPending,
            escalationQuery.isPending,
            error,
            saving,
        ]
    );

    return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
};
