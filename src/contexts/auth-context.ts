import { createContext, useContext } from 'react';
import type { Session, User } from '@supabase/supabase-js';

export interface AuthValue {
    user: User | null;
    loading: boolean;
    /**
     * Whether there is a backend to sign in to at all. False on a deployment
     * with no Supabase project configured, which is a deployment problem and
     * not something the person reading the screen can fix.
     */
    configured: boolean;
    /** Why auth is unavailable, when it is. */
    error: Error | null;
    signUp: (data: { email: string; password: string }) => Promise<unknown>;
    signIn: (data: { email: string; password: string }) => Promise<unknown>;
    signOut: () => Promise<unknown>;
}

export type { Session };

export const AuthContext = createContext<AuthValue | null>(null);

export const useAuth = (): AuthValue | null => useContext(AuthContext);
