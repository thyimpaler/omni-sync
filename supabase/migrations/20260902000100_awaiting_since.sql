-- The queue's own clock.
--
-- "Sorted by who has waited longest" is the product, and until now the only
-- timestamps that could answer it were first_inbound_at (which stops being the
-- truth the moment a thread is answered and the customer writes again) and
-- last_message_at (which moves when *we* write). Neither says how long the
-- customer has been waiting for a reply right now.
--
-- awaiting_since does: set by the oldest inbound message with no reply after
-- it, cleared the moment an agent replies. Maintained by the same trigger that
-- keeps the other timestamps, so every writer gets it for free.

alter table public.conversations add column awaiting_since timestamptz;

comment on column public.conversations.awaiting_since is
    'When the customer started waiting for a reply, or null if they are not waiting. Maintained by app.apply_message_to_conversation().';

-- The queue reads this: open threads, longest wait first.
create index conversations_awaiting_idx
    on public.conversations (workspace_id, awaiting_since)
    where awaiting_since is not null;

create or replace function app.apply_message_to_conversation() returns trigger
    language plpgsql
    security definer
    set search_path = ''
as $$
declare
    conversation public.conversations%rowtype;
begin
    select * into conversation
    from public.conversations c
    where c.id = new.conversation_id
    for update;

    update public.conversations c
    set last_message_at = greatest(coalesce(c.last_message_at, new.sent_at), new.sent_at),
        first_inbound_at = case
            when new.direction = 'inbound' then least(coalesce(c.first_inbound_at, new.sent_at), new.sent_at)
            else c.first_inbound_at
        end,
        first_response_at = case
            when new.direction = 'outbound'
                and c.first_response_at is null
                and c.first_inbound_at is not null
            then new.sent_at
            else c.first_response_at
        end,
        awaiting_since = case
            -- A customer message starts the wait, and an earlier one that is
            -- still unanswered keeps its place in the queue.
            when new.direction = 'inbound' then least(coalesce(c.awaiting_since, new.sent_at), new.sent_at)
            -- An agent reply ends it. A system event leaves it alone.
            when new.direction = 'outbound' then null
            else c.awaiting_since
        end
    where c.id = new.conversation_id;

    -- The first agent reply stops the first-response clock the moment it lands,
    -- without waiting for the worker's next sweep.
    if new.direction = 'outbound'
        and conversation.first_response_at is null
        and conversation.first_inbound_at is not null
    then
        update public.sla_state s
        set satisfied_at = coalesce(s.satisfied_at, new.sent_at),
            updated_at = now()
        where s.conversation_id = new.conversation_id
          and s.kind = 'first_response'
          and s.satisfied_at is null;
    end if;

    return new;
end;
$$;

-- Existing rows: anything never answered is still waiting from its first
-- inbound message.
update public.conversations
set awaiting_since = first_inbound_at
where first_response_at is null
  and first_inbound_at is not null
  and status <> 'resolved';
