import React, { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { User } from '@supabase/supabase-js';
import { env } from '../lib/env';
import { getSupabase } from '../lib/supabase';
import { AuthContext } from './auth-context';
import type { AuthValue } from './auth-context';

const NO_BACKEND = 'This deployment has no Supabase project connected, so accounts are unavailable.';

export const AuthProvider = ({ children }: { children: ReactNode }) => {
    const [user, setUser] = useState<User | null>(null);
    // Nothing to restore when there is no backend, so this starts settled
    // rather than waiting for a round trip that will never be made.
    const [loading, setLoading] = useState(env.supabaseReady);
    const [error, setError] = useState<Error | null>(null);

    useEffect(() => {
        if (!env.supabaseReady) return;

        let unsubscribe = () => {};
        let cancelled = false;

        // Restore an existing session, then follow any auth change from there.
        getSupabase()
            .then(async (supabase) => {
                const {
                    data: { session },
                } = await supabase.auth.getSession();
                if (cancelled) return;
                setUser(session?.user ?? null);
                setLoading(false);

                const {
                    data: { subscription },
                } = supabase.auth.onAuthStateChange((_event, next) => {
                    setUser(next?.user ?? null);
                });
                unsubscribe = () => subscription.unsubscribe();
            })
            .catch((reason: unknown) => {
                // Whatever went wrong here, it is the deployment's problem and
                // not the reader's. Settle signed-out and keep the reason, so a
                // screen can say what happened — the alternative is an
                // unhandled rejection in a console nobody opens and a `loading`
                // flag that stays true for the life of the page.
                if (cancelled) return;
                setError(reason instanceof Error ? reason : new Error(String(reason)));
                setLoading(false);
            });

        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, []);

    const backend = async () => {
        if (!env.supabaseReady) throw new Error(NO_BACKEND);
        return getSupabase();
    };

    const value: AuthValue = {
        user,
        loading,
        configured: env.supabaseReady && error === null,
        error,
        signUp: async (data) => (await backend()).auth.signUp(data),
        signIn: async (data) => (await backend()).auth.signInWithPassword(data),
        signOut: async () => (await backend()).auth.signOut(),
    };

    // The site must never wait on an auth round-trip to paint — consumers that
    // care read `loading` from context instead.
    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
