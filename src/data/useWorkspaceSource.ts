import { useMemo } from 'react';

import { useAuth } from '../contexts/auth-context';
import { useMembership } from '../hooks/useMembership';
import { createSandboxSource } from './sandbox-source';
import { createSupabaseSource } from './supabase-source';
import type { WorkspaceSource } from './source';

export interface SourceState {
    source: WorkspaceSource | null;
    /** True while we still do not know which workspace this is. */
    loading: boolean;
}

/**
 * Which workspace the screens are looking at.
 *
 * `/example` is the sandbox: no session, no network, a fresh copy of the seed
 * per visitor. Everything else is a real workspace, read as the signed-in user
 * so row-level security does the scoping.
 */
export const useWorkspaceSource = ({ sandbox = false }: { sandbox?: boolean } = {}): SourceState => {
    const auth = useAuth();
    const membership = useMembership();

    // One per mount: a visitor's demo is theirs to change.
    const demo = useMemo(() => createSandboxSource(), []);

    const user = auth?.user ?? null;
    const current = membership.current;
    const workspaceId = current?.workspaceId ?? null;
    const userId = user?.id ?? null;
    const agentName = current?.displayName ?? user?.email ?? 'You';

    const real = useMemo(
        () => (workspaceId && userId ? createSupabaseSource({ workspaceId, userId, agentName }) : null),
        [workspaceId, userId, agentName]
    );

    if (sandbox) return { source: demo, loading: false };
    if (auth?.loading || membership.loading) return { source: null, loading: true };
    return { source: real, loading: false };
};
