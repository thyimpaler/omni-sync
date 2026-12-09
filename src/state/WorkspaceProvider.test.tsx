import React from 'react';
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceProvider } from './WorkspaceProvider';
import { useWorkspace } from './workspace-context';
import { createSandboxSource } from '../data/sandbox-source';
import type { WorkspaceSource } from '../data/source';
import type { Conversation } from '../types';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('react-hot-toast', () => ({
    default: { error: toastError, success: vi.fn(), custom: vi.fn() },
}));

/** A source whose writes can be held open or refused, which is the point. */
const stubSource = (overrides: Partial<WorkspaceSource> = {}): WorkspaceSource => {
    const sandbox = createSandboxSource();
    return { ...sandbox, readOnly: false, ...overrides };
};

const mount = (source: WorkspaceSource) => {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
            <WorkspaceProvider source={source}>{children}</WorkspaceProvider>
        </QueryClientProvider>
    );
    return renderHook(() => useWorkspace(), { wrapper });
};

const loaded = async (source: WorkspaceSource) => {
    const view = mount(source);
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    return view;
};

beforeEach(() => {
    toastError.mockClear();
});

describe('loading the workspace', () => {
    it('reports loading before the data arrives, and the data after', async () => {
        const view = mount(stubSource());

        expect(view.result.current.loading).toBe(true);
        expect(view.result.current.conversations).toEqual([]);

        await waitFor(() => expect(view.result.current.loading).toBe(false));
        expect(view.result.current.conversations.length).toBeGreaterThan(0);
        expect(view.result.current.policies.length).toBeGreaterThan(0);
    });

    it('opens the first conversation without being asked', async () => {
        const view = await loaded(stubSource());
        expect(view.result.current.activeId).toBe(view.result.current.conversations[0]!.id);
    });

    it('reports a failed load rather than rendering an empty inbox', async () => {
        const view = mount(
            stubSource({
                listConversations: () => Promise.reject(new Error('Could not load the inbox: no network')),
            })
        );

        await waitFor(() => expect(view.result.current.error).not.toBeNull());
        expect(view.result.current.error?.message).toMatch(/no network/);
        expect(view.result.current.conversations).toEqual([]);
    });
});

describe('an action the source accepts', () => {
    it('shows the change before the write comes back', async () => {
        let release = () => {};
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });

        const source = stubSource({ assign: () => held });
        const view = await loaded(source);
        const id = view.result.current.conversations[0]!.id;

        act(() => view.result.current.assign(id, 'Priya O.'));

        // The write has not finished, and the screen has already moved.
        const assignee = (list: Conversation[]) => list.find((c) => c.id === id)?.assignee;
        await waitFor(() => expect(assignee(view.result.current.conversations)).toBe('Priya O.'));

        await act(async () => {
            release();
            await held;
        });
        expect(assignee(view.result.current.conversations)).toBe('Priya O.');
        expect(toastError).not.toHaveBeenCalled();
    });

    it('resolves a conversation and stops its clock', async () => {
        const view = await loaded(stubSource());
        const id = view.result.current.conversations[0]!.id;

        await act(async () => {
            view.result.current.resolve(id);
        });

        await waitFor(() => {
            const resolved = view.result.current.conversations.find((c) => c.id === id);
            expect(resolved?.status).toBe('resolved');
            expect(resolved?.waiting).toBe('—');
            expect(resolved?.state).toBe('closed');
        });
    });

    it('claims the longest wait with "take next"', async () => {
        const view = await loaded(stubSource());
        const next = view.result.current.nextUnassigned;

        expect(next).not.toBeNull();
        let claimed: Conversation | null = null;
        act(() => {
            claimed = view.result.current.takeNext();
        });

        expect(claimed).toEqual(next);
        await waitFor(() => {
            expect(view.result.current.activeId).toBe(next!.id);
            expect(view.result.current.conversations.find((c) => c.id === next!.id)?.assignee).toBe(
                view.result.current.currentAgent
            );
        });
    });

    it('adds a reply to the thread it was sent to', async () => {
        const view = await loaded(stubSource());
        const id = view.result.current.conversations[0]!.id;
        const before = view.result.current.conversations[0]!.messages.length;

        await act(async () => {
            view.result.current.sendReply(id, 'Replacement dispatched today.');
        });

        await waitFor(() => {
            const thread = view.result.current.conversations.find((c) => c.id === id)!;
            expect(thread.messages).toHaveLength(before + 1);
            expect(thread.messages.at(-1)).toMatchObject({
                sender: 'agent',
                text: 'Replacement dispatched today.',
            });
        });
    });
});

/**
 * The half that matters. A screen that keeps showing an action the database
 * refused is lying to the person using it — worse here than elsewhere, because
 * the action in question is a message to a customer.
 */
describe('an action the source refuses', () => {
    it('puts the assignment back and says why', async () => {
        const source = stubSource({
            assign: () => Promise.reject(new Error('new row violates row-level security policy')),
        });
        const view = await loaded(source);
        const id = view.result.current.conversations[0]!.id;
        const before = view.result.current.conversations.find((c) => c.id === id)?.assignee ?? null;

        await act(async () => {
            view.result.current.assign(id, 'Priya O.');
        });

        await waitFor(() => {
            expect(view.result.current.conversations.find((c) => c.id === id)?.assignee).toBe(before);
        });
        expect(toastError).toHaveBeenCalledWith(expect.stringContaining('row-level security'));
    });

    it('takes a reply back out of the thread when it was not sent', async () => {
        const source = stubSource({
            sendReply: () => Promise.reject(new Error('The reply was not sent (502).')),
        });
        const view = await loaded(source);
        const id = view.result.current.conversations[0]!.id;
        const before = view.result.current.conversations[0]!.messages.length;

        await act(async () => {
            view.result.current.sendReply(id, 'This one does not make it.');
        });

        await waitFor(() => {
            const thread = view.result.current.conversations.find((c) => c.id === id)!;
            expect(thread.messages).toHaveLength(before);
            expect(thread.messages.map((m) => m.text)).not.toContain('This one does not make it.');
        });
        expect(toastError).toHaveBeenCalledWith('The reply was not sent (502).');
    });

    it('rolls a refused policy save back to what is stored', async () => {
        const source = stubSource({
            savePolicies: () => Promise.reject(new Error('Only an admin can change the targets.')),
        });
        const view = await loaded(source);
        const before = view.result.current.policies;

        await act(async () => {
            view.result.current.savePolicies([{ ...before[0]!, target: '1 min' }]);
        });

        await waitFor(() => expect(view.result.current.policies).toEqual(before));
        expect(toastError).toHaveBeenCalledWith('Only an admin can change the targets.');
    });
});

describe('realtime', () => {
    it('refetches when the source says something changed', async () => {
        let notify = () => {};
        const listConversations = vi.fn(() => createSandboxSource().listConversations());

        const view = await loaded(
            stubSource({
                listConversations,
                subscribe: (onChange) => {
                    notify = onChange;
                    return () => {};
                },
            })
        );

        const callsBefore = listConversations.mock.calls.length;
        await act(async () => {
            notify();
        });

        await waitFor(() => expect(listConversations.mock.calls.length).toBeGreaterThan(callsBefore));
        expect(view.result.current.error).toBeNull();
    });

    it('unsubscribes when the workspace goes away', async () => {
        const unsubscribe = vi.fn();
        const view = await loaded(stubSource({ subscribe: () => unsubscribe }));

        view.unmount();
        expect(unsubscribe).toHaveBeenCalled();
    });
});

describe('the sandbox', () => {
    it('says it is read-only, and gives every visitor their own copy', async () => {
        const first = await loaded(createSandboxSource());
        expect(first.result.current.readOnly).toBe(true);

        const id = first.result.current.conversations[0]!.id;
        await act(async () => {
            first.result.current.resolve(id);
        });
        await waitFor(() =>
            expect(first.result.current.conversations.find((c) => c.id === id)?.status).toBe('resolved')
        );

        // A second visitor arrives: the demo they get is the seeded one.
        const second = await loaded(createSandboxSource());
        expect(second.result.current.conversations.find((c) => c.id === id)?.status).toBe('open');
    });
});
