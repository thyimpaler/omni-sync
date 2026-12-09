-- What a screen asks for in one question.
--
-- The inbox needs a conversation, its customer, its channel, its policy, where
-- its first-response clock stands and the last thing anyone said — and it needs
-- them per row, sorted by who has waited longest. Assembling that from six
-- separate REST reads in the browser would be both slow and a place for the
-- tenancy rules to be got wrong, so it is one view here.
--
-- security_invoker is the whole point: without it a view runs with its owner's
-- rights and quietly bypasses every policy underneath it, which would hand a
-- member of one workspace the lot. With it, the base tables' RLS applies as the
-- user asking, so the view can see exactly what they can. There is a test that
-- fails if this is ever dropped.

-- The escalation switches on the Settings screen. The labels are product copy
-- and live in the client; only their state belongs to the workspace.
alter table public.workspaces
    add column escalation jsonb not null default '{}'::jsonb;

comment on column public.workspaces.escalation is
    'Which escalation actions are on, keyed by the action titles in src/content/escalation.ts.';

create view public.conversation_overview with (security_invoker = true) as
select
    c.id,
    c.workspace_id,
    c.subject,
    c.status,
    c.awaiting_since,
    c.assignee_id,
    assignee.display_name as assignee_name,
    ch.type::text as channel_type,
    cu.id as customer_id,
    cu.name as customer_name,
    cu.external_handle as customer_handle,
    cu.tags as customer_tags,
    cu.orders_count as customer_orders,
    cu.lifetime_value_minor as customer_lifetime_minor,
    cu.first_seen_at as customer_since,
    p.name as policy_name,
    p.first_response_target_seconds as policy_first_response_seconds,
    p.resolution_target_seconds as policy_resolution_seconds,
    first_response.due_at as first_response_due_at,
    first_response.satisfied_at as first_response_satisfied_at,
    first_response.breached_at as first_response_breached_at,
    last_message.body as last_message_body,
    c.last_message_at,
    (
        select count(*)
        from public.conversations other
        where other.workspace_id = c.workspace_id
          and other.customer_id = c.customer_id
          and other.id <> c.id
    ) as previous_conversations
from public.conversations c
    join public.channels ch
        on ch.workspace_id = c.workspace_id and ch.id = c.channel_id
    join public.customers cu
        on cu.workspace_id = c.workspace_id and cu.id = c.customer_id
    left join public.policies p
        on p.workspace_id = c.workspace_id and p.id = c.policy_id
    left join public.memberships assignee
        on assignee.workspace_id = c.workspace_id and assignee.user_id = c.assignee_id
    left join public.sla_state first_response
        on first_response.conversation_id = c.id and first_response.kind = 'first_response'
    left join lateral (
        select m.body
        from public.messages m
        where m.conversation_id = c.id
        order by m.sent_at desc, m.created_at desc
        limit 1
    ) last_message on true;

-- Same idea for the policy list: the escalation contact is a person, and the
-- screen shows their name rather than their uuid.
create view public.policy_overview with (security_invoker = true) as
select
    p.id,
    p.workspace_id,
    p.position,
    p.name,
    p.conditions,
    p.first_response_target_seconds,
    p.resolution_target_seconds,
    p.applies_to,
    p.business_hours_only,
    p.active,
    contact.display_name as escalates_to_name
from public.policies p
    left join public.memberships contact
        on contact.workspace_id = p.workspace_id and contact.user_id = p.escalates_to;

revoke all on public.conversation_overview from anon;
revoke all on public.policy_overview from anon;
grant select on public.conversation_overview to authenticated;
grant select on public.policy_overview to authenticated;
grant select on public.conversation_overview to service_role;
grant select on public.policy_overview to service_role;
