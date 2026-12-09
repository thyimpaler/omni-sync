/**
 * Database rows to the view model the screens were built against.
 *
 * This file is the whole reason the screens did not change when the data
 * became real. Everything the inbox renders — the wait time, the SLA pill, the
 * policy line — is derived here from columns the server owns, and nowhere does
 * the browser decide a target or a breach: it reads `sla_state.due_at` and
 * reports what it says.
 */
import type {
    Conversation,
    ConversationStatus,
    Message,
    Policy,
    RecentConversation,
    SlaState,
} from '../types';

export interface ConversationRow {
    id: string;
    subject: string | null;
    status: ConversationStatus;
    /** When the customer started waiting, or null if they are not. */
    awaiting_since: Date | null;
    assignee_name: string | null;
    channel_type: string;
    customer_name: string | null;
    customer_handle: string;
    customer_tags: string[];
    customer_orders: number;
    customer_lifetime_minor: number;
    customer_since: Date;
    policy_name: string | null;
    policy_first_response_seconds: number | null;
    policy_resolution_seconds: number | null;
    first_response_due_at: Date | null;
    first_response_satisfied_at: Date | null;
    first_response_breached_at: Date | null;
    last_message_body: string | null;
    previous_conversations: number;
}

export interface MessageRow {
    id: string;
    direction: 'inbound' | 'outbound' | 'system';
    body: string;
    sent_at: Date;
}

/** A policy firing is not a participant in the thread, it is an event in it. */
export interface RuleEventRow {
    id: string;
    rule: string;
    effect: string;
    created_at: Date;
}

export interface PolicyRow {
    id: string;
    position: number;
    name: string;
    conditions: { tags?: string[]; keywords?: string[]; channels?: string[] } | null;
    first_response_target_seconds: number | null;
    resolution_target_seconds: number | null;
    escalates_to_name: string | null;
    applies_to: string | null;
}

const CHANNEL_NAMES: Record<string, Conversation['channel']> = {
    whatsapp: 'WhatsApp',
    instagram: 'Instagram',
};

/** Seconds to the clock the queue reads: "04:12". Minutes are not capped. */
export const formatClock = (seconds: number): string => {
    const whole = Math.max(0, Math.floor(seconds));
    const minutes = Math.floor(whole / 60);
    return `${String(minutes).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
};

/** How long the customer has been waiting, or "—" when nobody is. */
export const formatWait = (awaitingSince: Date | null, now: Date): string =>
    awaitingSince === null ? '—' : formatClock((now.getTime() - awaitingSince.getTime()) / 1000);

/** "5 min", "4 hours", "45 sec" — the way the policy screen writes targets. */
export const formatTarget = (seconds: number | null): string | null => {
    if (seconds === null) return null;
    if (seconds < 60) return `${seconds} sec`;
    if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
    const hours = seconds / 3600;
    const rounded = Number.isInteger(hours) ? hours : Math.round(hours * 10) / 10;
    return `${rounded} ${rounded === 1 ? 'hour' : 'hours'}`;
};

/** "3 min" back to 180. What the Settings screen hands back to the database. */
export const parseTarget = (target: string | null): number | null => {
    if (!target) return null;
    const match =
        /^\s*(\d+(?:\.\d+)?)\s*(sec|secs|second|seconds|min|mins|minute|minutes|hour|hours|hr|hrs)\s*$/i.exec(
            target
        );
    if (!match) return null;
    const amount = Number(match[1]);
    const unit = match[2]!.toLowerCase();
    if (unit.startsWith('sec')) return Math.round(amount);
    if (unit.startsWith('min')) return Math.round(amount * 60);
    return Math.round(amount * 3600);
};

export const formatMoney = (minorUnits: number): string =>
    `£${Math.round(minorUnits / 100).toLocaleString('en-GB')}`;

export const formatMonth = (at: Date): string =>
    at.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });

const formatTime = (at: Date): string =>
    at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/**
 * The pill next to a wait time. The server decides when a clock is late; this
 * only reads `due_at`. "Warning" is the last quarter of the target, and never
 * less than the final minute, so a five minute target warns at 1:15 left and a
 * thirty second target still warns.
 */
export const slaStateOf = (row: ConversationRow, now: Date): SlaState => {
    if (row.status !== 'open') return 'closed';
    if (row.first_response_breached_at !== null) return 'breached';

    const due = row.first_response_due_at;
    if (due === null || row.first_response_satisfied_at !== null) return 'ontime';

    const remaining = (due.getTime() - now.getTime()) / 1000;
    if (remaining <= 0) return 'breached';

    const target = row.policy_first_response_seconds;
    const window = Math.max(60, target === null ? 60 : target * 0.25);
    return remaining <= window ? 'warning' : 'ontime';
};

/** The SLA line in the customer record: where the first-response clock stands. */
const firstResponseLine = (row: ConversationRow, now: Date): string => {
    const due = row.first_response_due_at;
    if (due === null) return 'No target';

    const satisfied = row.first_response_satisfied_at;
    if (satisfied !== null) {
        const spare = (due.getTime() - satisfied.getTime()) / 1000;
        return spare >= 0
            ? `Answered with ${formatClock(spare)} to spare`
            : `Answered ${formatClock(-spare)} late`;
    }

    const remaining = (due.getTime() - now.getTime()) / 1000;
    return remaining >= 0 ? `Due in ${formatClock(remaining)}` : `Missed by ${formatClock(-remaining)}`;
};

const noteOf = (row: ConversationRow): string | null => {
    const parts: string[] = [];
    if (row.customer_tags[0]) parts.push(row.customer_tags[0]);
    if (row.customer_orders > 0) parts.push(`${row.customer_orders} orders`);
    return parts.length > 0 ? parts.join(' · ') : null;
};

const policyLine = (row: ConversationRow): string => {
    if (row.policy_name === null) return 'No policy';
    const target = formatTarget(row.policy_first_response_seconds);
    return target === null ? row.policy_name : `${row.policy_name} · ${target}`;
};

/** Messages and rule events are one list to the reader, ordered by time. */
export const toThread = (messages: MessageRow[], ruleEvents: RuleEventRow[]): Message[] => {
    const fromMessages = messages.map((row) => ({
        at: row.sent_at,
        message: {
            id: row.id,
            sender: row.direction === 'inbound' ? ('customer' as const) : ('agent' as const),
            time: formatTime(row.sent_at),
            text: row.body,
        },
    }));

    const fromRules = ruleEvents.map((row) => ({
        at: row.created_at,
        message: {
            id: row.id,
            sender: 'rule' as const,
            time: formatTime(row.created_at),
            rule: row.rule,
            text: row.effect,
        },
    }));

    return [...fromMessages, ...fromRules]
        .sort((left, right) => left.at.getTime() - right.at.getTime())
        .map((entry) => entry.message);
};

export interface ConversationParts {
    messages?: MessageRow[];
    ruleEvents?: RuleEventRow[];
    recent?: RecentConversation[];
    /** "08:00–20:00 GMT", built from the workspace's business hours. */
    hours?: string;
}

export const toConversation = (
    row: ConversationRow,
    parts: ConversationParts = {},
    now: Date = new Date()
): Conversation => ({
    id: row.id,
    name: row.customer_name ?? row.customer_handle,
    note: noteOf(row),
    channel: CHANNEL_NAMES[row.channel_type] ?? 'WhatsApp',
    subject: row.subject ?? 'No subject',
    preview: row.last_message_body ?? '',
    policy: policyLine(row),
    waiting: row.status === 'open' ? formatWait(row.awaiting_since, now) : '—',
    state: slaStateOf(row, now),
    status: row.status,
    assignee: row.assignee_name,
    filters: row.customer_tags.map((tag) => tag.toLowerCase()),
    phone: row.customer_handle,
    previousConversations: row.previous_conversations,
    messages: toThread(parts.messages ?? [], parts.ruleEvents ?? []),
    customer: {
        since: formatMonth(row.customer_since),
        orders: row.customer_orders,
        lifetime: formatMoney(row.customer_lifetime_minor),
        tags: row.customer_tags,
    },
    // There is no orders table: order detail belongs to whatever commerce
    // system the workspace runs, and no phase has connected one yet. The
    // customer record renders without it.
    order: null,
    sla: {
        policy: policyLine(row),
        firstResponse: firstResponseLine(row, now),
        resolution: formatTarget(row.policy_resolution_seconds) ?? 'No target',
        hours: parts.hours ?? 'Business hours',
    },
    recent: parts.recent ?? [],
});

const conditionLine = (conditions: PolicyRow['conditions']): string => {
    if (!conditions) return 'Default policy';
    const parts: string[] = [];
    if (conditions.tags?.length) parts.push(`Tagged ${conditions.tags.join(' or ')}`);
    if (conditions.keywords?.length) {
        parts.push(`Message contains ${conditions.keywords.map((word) => `"${word}"`).join(', ')}`);
    }
    if (conditions.channels?.length) parts.push(`On ${conditions.channels.join(' or ')}`);
    return parts.length > 0 ? parts.join('; ') : 'Default policy';
};

export const toPolicy = (row: PolicyRow): Policy => ({
    n: String(row.position).padStart(2, '0'),
    name: row.name,
    condition: conditionLine(row.conditions),
    target: formatTarget(row.first_response_target_seconds) ?? '—',
    resolution: formatTarget(row.resolution_target_seconds),
    escalates: row.escalates_to_name,
    applies: row.applies_to,
});
