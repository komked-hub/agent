begin;

alter table ops_hub.members add column display_name text;
alter table ops_hub.members add constraint members_display_name_length
  check (display_name is null or char_length(display_name) between 1 and 60);
create index members_active_display_name on ops_hub.members (display_name) where approved;

alter table ops_hub.personal_tasks add column assignee_id uuid;
create index personal_tasks_by_assignee on ops_hub.personal_tasks (assignee_id) where assignee_id is not null;
create index personal_tasks_by_legacy_assignee on ops_hub.personal_tasks ((details->>'assignee')) where assignee_id is null;

create table ops_hub.donor_contacts (
  id uuid primary key,
  created_by uuid not null references ops_hub.members(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  email text not null default '' check (char_length(email) <= 254),
  phone text not null default '' check (char_length(phone) <= 40),
  created_at timestamptz not null default now(),
  check (email <> '' or phone <> '')
);
create index donor_contacts_by_creator on ops_hub.donor_contacts (created_by, created_at desc);
alter table ops_hub.donor_contacts enable row level security;
revoke all on ops_hub.donor_contacts from public, anon, authenticated;

alter table ops_hub.receipts add column sync_state text not null default 'unknown'
  check (sync_state in ('unknown', 'pending', 'syncing', 'synced', 'retry'));
alter table ops_hub.receipts add column sync_started_at bigint;

commit;
