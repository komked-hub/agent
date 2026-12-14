begin;

create table if not exists ops_hub.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references ops_hub.members(id) on delete cascade,
  endpoint text not null unique check (char_length(endpoint) between 20 and 2048),
  p256dh text not null check (char_length(p256dh) between 20 and 256),
  auth text not null check (char_length(auth) between 10 and 128),
  user_agent text not null default '' check (char_length(user_agent) <= 240),
  notify_messages boolean not null default true,
  notify_tasks boolean not null default true,
  notify_receipts boolean not null default true,
  notify_announcements boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists push_subscriptions_by_user on ops_hub.push_subscriptions (user_id);
alter table ops_hub.push_subscriptions enable row level security;
revoke all on ops_hub.push_subscriptions from public, anon, authenticated;

commit;
