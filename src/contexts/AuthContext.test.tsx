import React from 'react';
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from './AuthContext';
import { useAuth } from './auth-context';

const backend = vi.hoisted(() => ({
    ready: true,
    getSupabase: vi.fn(),
}));

vi.mock('../lib/env', () => ({
    env: {
        get supabaseReady() {
            return backend.ready;
        },
    },
}));

vi.mock('../lib/supabase', () => ({
    getSupabase: (...args: unknown[]) => backend.getSupabase(...args),
}));

const client = (session: { user: { id: string } } | null) => ({
    auth: {
        getSession: () => Promise.resolve({ data: { session } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
});

const mount = () => {
    const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>;
    return renderHook(() => useAuth(), { wrapper });
};

/** Catches anything that escapes a promise, which is the bug under test. */
let unhandled: unknown[] = [];
const collect = (event: PromiseRejectionEvent) => {
    event.preventDefault();
    unhandled.push(event.reason);
};

beforeEach(() => {
    unhandled = [];
    backend.ready = true;
    backend.getSupabase.mockReset();
    window.addEventListener('unhandledrejection', collect);
});

afterEach(() => {
    window.removeEventListener('unhandledrejection', collect);
});

describe('a deployment with no backend', () => {
    beforeEach(() => {
        backend.ready = false;
    });

    it('settles signed out instead of waiting for a session forever', async () => {
        // The live site spent every page load with loading stuck true, because
        // the only thing that cleared it sat inside a promise that threw.
        const { result } = mount();

        expect(result.current?.loading).toBe(false);
        expect(result.current?.user).toBeNull();
        expect(result.current?.configured).toBe(false);
    });

    it('does not reach for a client it knows is not there', () => {
        mount();
        expect(backend.getSupabase).not.toHaveBeenCalled();
    });

    it('says why signing in is unavailable, rather than throwing an env error', async () => {
        const { result } = mount();

        await expect(
            result.current!.signIn({ email: 'alex@northfield.example', password: 'a passphrase' })
        ).rejects.toThrow(/no Supabase project connected/i);
    });
});

describe('a deployment with a backend', () => {
    it('restores an existing session', async () => {
        backend.getSupabase.mockResolvedValue(client({ user: { id: 'user-1' } }));
        const { result } = mount();

        await waitFor(() => expect(result.current?.loading).toBe(false));
        expect(result.current?.user).toEqual({ id: 'user-1' });
        expect(result.current?.configured).toBe(true);
    });

    it('settles signed out when there is no session to restore', async () => {
        backend.getSupabase.mockResolvedValue(client(null));
        const { result } = mount();

        await waitFor(() => expect(result.current?.loading).toBe(false));
        expect(result.current?.user).toBeNull();
    });

    it('settles, and keeps the reason, when the client cannot be built', async () => {
        backend.getSupabase.mockRejectedValue(new Error('Missing required environment variable'));
        const { result } = mount();

        await waitFor(() => expect(result.current?.loading).toBe(false));
        expect(result.current?.error?.message).toMatch(/Missing required environment variable/);
        expect(result.current?.configured).toBe(false);
        expect(result.current?.user).toBeNull();
    });

    it('lets nothing escape into an unhandled rejection', async () => {
        backend.getSupabase.mockRejectedValue(new Error('Missing required environment variable'));
        const { result } = mount();

        await waitFor(() => expect(result.current?.loading).toBe(false));
        await act(async () => {
            await Promise.resolve();
        });

        expect(unhandled).toEqual([]);
    });
});
