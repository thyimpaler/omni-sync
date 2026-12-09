/**
 * Just enough of supabase-js to hold the data layer to account.
 *
 * The real client builds a query by chaining and sends it when awaited, so this
 * records the chain and resolves to whatever the test says that table returns.
 * Tests can then assert on the query that would have been sent — the table, the
 * columns, the filters, the patch — which is where the mistakes in this layer
 * actually live.
 */

export interface FakeResult {
    data?: unknown;
    error?: { message: string } | null;
}

export interface RecordedCall {
    table: string;
    verb: 'select' | 'insert' | 'update' | 'delete';
    payload?: unknown;
    chain: Array<{ method: string; args: unknown[] }>;
}

type Answer = FakeResult | ((call: RecordedCall) => FakeResult);

class Builder implements PromiseLike<FakeResult> {
    constructor(
        private readonly call: RecordedCall,
        private readonly answer: (call: RecordedCall) => FakeResult
    ) {}

    private record(method: string, args: unknown[]) {
        this.call.chain.push({ method, args });
        return this;
    }

    select(...args: unknown[]) {
        return this.record('select', args);
    }
    eq(...args: unknown[]) {
        return this.record('eq', args);
    }
    in(...args: unknown[]) {
        return this.record('in', args);
    }
    order(...args: unknown[]) {
        return this.record('order', args);
    }
    limit(...args: unknown[]) {
        return this.record('limit', args);
    }
    single(...args: unknown[]) {
        return this.record('single', args);
    }

    then<TResult1 = FakeResult, TResult2 = never>(
        onfulfilled?: ((value: FakeResult) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
    ): PromiseLike<TResult1 | TResult2> {
        const result = this.answer(this.call);
        return Promise.resolve({ data: result.data ?? null, error: result.error ?? null }).then(
            onfulfilled,
            onrejected
        );
    }
}

export interface FakeSupabase {
    client: {
        from: (table: string) => {
            select: (...args: unknown[]) => Builder;
            insert: (payload: unknown) => Builder;
            update: (payload: unknown) => Builder;
            delete: () => Builder;
        };
        auth: { getSession: () => Promise<{ data: { session: { access_token: string } | null } }> };
        channel: (name: string) => FakeChannel;
        removeChannel: (channel: unknown) => Promise<void>;
    };
    /** Every query the code under test built, in order. */
    calls: RecordedCall[];
    /** The subscriptions it opened, so a test can fire one. */
    channels: FakeChannel[];
    removed: unknown[];
}

export interface FakeChannel {
    name: string;
    handlers: Array<{ config: Record<string, unknown>; handler: () => void }>;
    on: (event: string, config: Record<string, unknown>, handler: () => void) => FakeChannel;
    subscribe: () => FakeChannel;
    /** Pretend Postgres told us something changed. */
    fire: () => void;
}

export const fakeSupabase = (
    answers: Record<string, Answer> = {},
    { accessToken = 'test-token' }: { accessToken?: string | null } = {}
): FakeSupabase => {
    const calls: RecordedCall[] = [];
    const channels: FakeChannel[] = [];
    const removed: unknown[] = [];

    const answer = (call: RecordedCall): FakeResult => {
        const configured = answers[`${call.table}.${call.verb}`] ?? answers[call.table];
        if (!configured) return { data: [], error: null };
        return typeof configured === 'function' ? configured(call) : configured;
    };

    const start = (table: string, verb: RecordedCall['verb'], payload?: unknown) => {
        const call: RecordedCall = { table, verb, payload, chain: [] };
        calls.push(call);
        return new Builder(call, answer);
    };

    return {
        calls,
        channels,
        removed,
        client: {
            from: (table: string) => ({
                select: (...args: unknown[]) => start(table, 'select').select(...args),
                insert: (payload: unknown) => start(table, 'insert', payload),
                update: (payload: unknown) => start(table, 'update', payload),
                delete: () => start(table, 'delete'),
            }),
            auth: {
                getSession: () =>
                    Promise.resolve({
                        data: { session: accessToken === null ? null : { access_token: accessToken } },
                    }),
            },
            channel: (name: string) => {
                const channel: FakeChannel = {
                    name,
                    handlers: [],
                    on: (_event, config, handler) => {
                        channel.handlers.push({ config, handler });
                        return channel;
                    },
                    subscribe: () => channel,
                    fire: () => channel.handlers.forEach(({ handler }) => handler()),
                };
                channels.push(channel);
                return channel;
            },
            removeChannel: (channel: unknown) => {
                removed.push(channel);
                return Promise.resolve();
            },
        },
    };
};
