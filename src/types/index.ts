/**
 * The workspace domain, derived from the shapes the screens already use.
 * These are the models the Supabase schema in plan.md phase 2 has to match.
 */

export type ChannelName = 'WhatsApp' | 'Instagram';

/**
 * A user's standing in a workspace. Ordered: a viewer reads, an agent works the
 * inbox, an admin changes settings and people, an owner owns the workspace.
 * The same ladder is enforced in `supabase/migrations` and in `server/`.
 */
export type MembershipRole = 'owner' | 'admin' | 'agent' | 'viewer';

export interface Membership {
    id: string;
    workspaceId: string;
    workspaceName: string;
    workspaceSlug: string;
    role: MembershipRole;
    /**
     * What this workspace calls the user. Conversations are assigned to a
     * name, and this is the one the database stores, so the inbox and the
     * assignment agree.
     */
    displayName: string | null;
}

/** How a conversation's wait time reads: value, never colour. */
export type SlaState = 'breached' | 'warning' | 'ontime' | 'closed';

export type ConversationStatus = 'open' | 'snoozed' | 'resolved';

/** `rule` is a product event written into the thread, not a participant. */
export type MessageSender = 'customer' | 'agent' | 'rule';

export interface Message {
    id: string;
    sender: MessageSender;
    /** Wall-clock time as shown in the thread gutter, e.g. "11:05". */
    time: string;
    text: string;
    /** Present only on rule events: which rule fired. */
    rule?: string;
}

export interface CustomerRecord {
    since: string;
    orders: number;
    lifetime: string;
    tags: string[];
}

export interface OrderRecord {
    ref: string;
    placed: string;
    items: string;
    courier: string;
    status: string;
}

export interface SlaSummary {
    policy: string;
    firstResponse: string;
    resolution: string;
    hours: string;
}

export interface RecentConversation {
    subject: string;
    meta: string;
}

export interface Conversation {
    /** The database's uuid; a seeded string in the sandbox workspace. */
    id: string;
    name: string;
    /** Secondary line in the queue, e.g. "VIP · 11 orders". */
    note: string | null;
    channel: ChannelName;
    subject: string;
    preview: string;
    policy: string;
    /** "mm:ss", or "—" once the clock has stopped. */
    waiting: string;
    state: SlaState;
    status: ConversationStatus;
    assignee: string | null;
    /** Queue filter chips this conversation answers to. */
    filters: string[];
    phone: string;
    previousConversations: number;
    messages: Message[];
    customer: CustomerRecord;
    order: OrderRecord | null;
    sla: SlaSummary;
    recent: RecentConversation[];
}

export interface Policy {
    /** Display order, zero-padded — policies match top to bottom. */
    n: string;
    name: string;
    condition: string;
    target: string;
    resolution: string | null;
    escalates: string | null;
    applies: string | null;
}

export interface MissedAction {
    title: string;
    note: string;
    on: boolean;
}

export interface CannedReply {
    command: string;
    label: string;
}

/** What `WorkspaceProvider` exposes. Phase 3 swaps the implementation, not this. */
export interface WorkspaceValue {
    conversations: Conversation[];
    /** '' before the first conversation loads, or when there are none. */
    activeId: string;
    setActiveId: (id: string) => void;
    assign: (id: string, agent: string | null) => void;
    snooze: (id: string) => void;
    resolve: (id: string) => void;
    reopen: (id: string) => void;
    takeNext: () => Conversation | null;
    nextUnassigned: Conversation | null;
    assignAllUnassigned: () => void;
    sendReply: (id: string, text: string) => void;
    policies: Policy[];
    savePolicies: (next: Policy[]) => void;
    missedActions: MissedAction[];
    toggleMissedAction: (title: string) => void;

    /** Who "assign to me" means: the session user, or the sandbox's own agent. */
    currentAgent: string;
    /** The sandbox refuses to send to a real customer, and says so. */
    readOnly: boolean;
    /** Every list needs all three, so the provider reports all three. */
    loading: boolean;
    error: Error | null;
    /** Mutations in flight, so a screen can disable an action mid-write. */
    saving: boolean;
}

/** Reports: how a given hour's bar reads against its target. */
export type HourState = 'past' | 'near' | 'comfortable';

export interface HourBar {
    hour: string;
    /** Share of the tallest hour, as a percentage. */
    height: number;
    state: HourState;
}

export interface OnboardingStep {
    n: string;
    title: string;
    note?: string;
    done?: boolean;
    current?: boolean;
}

export interface OnboardingChannel {
    name: string;
    note: string;
    status: string | null;
    action: string;
    primary?: boolean;
    muted?: boolean;
}
