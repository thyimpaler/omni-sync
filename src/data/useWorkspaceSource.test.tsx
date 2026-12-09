import React from 'react';
import type { ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { AuthContext } from '../contexts/auth-context';
import type { AuthValue } from '../contexts/auth-context';
import type { MembershipState } from '../hooks/useMembership';
import type { Membership } from '../types';
import { useWorkspaceSource } from './useWorkspaceSource';

const membershipState = vi.hoisted(() => ({
    current: { memberships: [], current: null, loading: false, error: null } as MembershipState,
}));

vi.mock('../hooks/useMembership', () => ({
    useMembership: () => membershipState.current,
}));

const membership = (displayName: string | null): Membership => ({
    id: 'membership-1',
    workspaceId: 'workspace-1',
    workspaceName: 'Northfield Supply Co.',
    workspaceSlug: 'northfield',
    role: 'agent',
    displayName,
});

const auth = (value: Partial<AuthValue> | null): AuthValue | null =>
    value === null
        ? null
        : ({
              user: null,
              loading: false,
              configured: true,
              error: null,
              signUp: vi.fn(),
              signIn: vi.fn(),
              signOut: vi.fn(),
              ...value,
          } as AuthValue);

const render = (options: { sandbox?: boolean }, authValue: AuthValue | null) => {
    const wrapper = ({ children }: { children: ReactNode }) => (
        <AuthContext.Provider value={authValue}>{children}</AuthContext.Provider>
    );
    return renderHook(() => useWorkspaceSource(options), { wrapper });
};

const signedIn = { id: 'user-1', email: 'alex@northfield.example' } as AuthValue['user'];

describe('the sandbox behind /example', () => {
    it('needs no session at all', () => {
        const { result } = render({ sandbox: true }, null);

        expect(result.current.loading).toBe(false);
        expect(result.current.source?.key).toBe('sandbox');
        expect(result.current.source?.readOnly).toBe(true);
    });

    it('stays the sandbox even for someone signed in to a real workspace', () => {
        // The demo is the demo: a signed-in visitor looking at /example must
        // not be shown, or allowed to write to, their own workspace's data.
        membershipState.current = {
            memberships: [membership('Alex A.')],
            current: membership('Alex A.'),
            loading: false,
            error: null,
        };

        const { result } = render({ sandbox: true }, auth({ user: signedIn }));
        expect(result.current.source?.key).toBe('sandbox');
    });

    it('is the same source across re-renders, so the demo keeps its state', () => {
        const { result, rerender } = render({ sandbox: true }, null);
        const first = result.current.source;
        rerender();
        expect(result.current.source).toBe(first);
    });
});

describe('a real workspace', () => {
    it('waits while the session is being restored', () => {
        membershipState.current = { memberships: [], current: null, loading: false, error: null };
        const { result } = render({}, auth({ loading: true }));

        expect(result.current).toEqual({ source: null, loading: true });
    });

    it('waits while the membership is being read', () => {
        membershipState.current = { memberships: [], current: null, loading: true, error: null };
        const { result } = render({}, auth({ user: signedIn }));

        expect(result.current).toEqual({ source: null, loading: true });
    });

    it('has no source for a signed-out visitor, and does not pretend otherwise', () => {
        membershipState.current = { memberships: [], current: null, loading: false, error: null };
        const { result } = render({}, auth({ user: null }));

        expect(result.current).toEqual({ source: null, loading: false });
    });

    it('reads as the signed-in user, in the workspace they belong to', () => {
        membershipState.current = {
            memberships: [membership('Alex A.')],
            current: membership('Alex A.'),
            loading: false,
            error: null,
        };

        const { result } = render({}, auth({ user: signedIn }));

        expect(result.current.loading).toBe(false);
        expect(result.current.source?.key).toBe('workspace:workspace-1');
        expect(result.current.source?.readOnly).toBe(false);
        expect(result.current.source?.currentAgent).toBe('Alex A.');
    });

    it('falls back to the email when the workspace has no name for them yet', () => {
        membershipState.current = {
            memberships: [membership(null)],
            current: membership(null),
            loading: false,
            error: null,
        };

        const { result } = render({}, auth({ user: signedIn }));
        expect(result.current.source?.currentAgent).toBe('alex@northfield.example');
    });
});
