/**
 * The seam between the screens and wherever the data actually lives.
 *
 * Phase 2 put a real schema and a real service behind this app. The screens
 * were built in phase 1 against fixtures, and the point of this interface is
 * that they never find out which one they are talking to: both sides return
 * the same view model, so `WorkspaceProvider` is the only file that knows the
 * difference.
 *
 * Two implementations:
 *   - `sandboxSource` — in-memory, seeded per visitor, behind `/example`. The
 *     public demo has to keep working with no account and no backend.
 *   - `supabaseSource` — a real workspace: RLS-scoped reads straight from
 *     Postgres, writes through the service, replies through the one endpoint
 *     allowed to reach a customer.
 *
 * Everything is async even where the sandbox could answer instantly, so the
 * provider cannot accidentally depend on synchronous data and then break when
 * the real source arrives.
 */
import type { Conversation, MissedAction, Policy } from '../types';

export interface WorkspaceSource {
    /** Scopes the react-query cache; switching workspaces must not reuse rows. */
    readonly key: string;
    /** Who "assign to me" means on this source. */
    readonly currentAgent: string;
    /**
     * True for the sandbox. Mutations still work — the demo has to feel alive —
     * but nothing leaves the browser, and the screens say so before a send.
     */
    readonly readOnly: boolean;

    listConversations(): Promise<Conversation[]>;
    listPolicies(): Promise<Policy[]>;
    listMissedActions(): Promise<MissedAction[]>;

    assign(id: string, agent: string | null): Promise<void>;
    /** "Assign all" is one action to the user, so it is one call here. */
    assignMany(ids: string[], agent: string | null): Promise<void>;
    setStatus(id: string, status: Conversation['status']): Promise<void>;
    sendReply(id: string, text: string): Promise<void>;
    savePolicies(next: Policy[]): Promise<void>;
    toggleMissedAction(title: string): Promise<void>;

    /**
     * Realtime, where the source has it. Returns its own unsubscribe, so the
     * provider can treat "no realtime" as a no-op rather than a special case.
     */
    subscribe?(onChange: () => void): () => void;
}

/** What the view model needs of an agent's reply before the server answers. */
export const agentMessageTime = (at: Date = new Date()): string =>
    at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
