-- KOMKED OS Core Relational Migration (100% backwards-compatible, non-destructive)
-- Preserves all existing ops_hub tables and backfills new workflow status columns safely.
begin;

set local search_path = ops_hub, pg_catalog;

-- 1. Projects (central hub linking tasks, calendar events, receipts, messages, and links)
create table if not exists ops_hub.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  lead_id uuid references ops_hub.members(id) on delete set null,
  member_ids uuid[] not null default '{}',
  status text not null default 'active' check (status in ('planning', 'active', 'on_hold', 'completed', 'archived')),
  start_date text not null default '' check (start_date = '' or start_date ~ '^\d{4}-\d{2}-\d{2}$'),
  end_date text not null default '' check (end_date = '' or end_date ~ '^\d{4}-\d{2}-\d{2}$'),
  goal text not null default '' check (char_length(goal) <= 1000),
  budget bigint not null default 0 check (budget >= 0),
  links jsonb not null default '[]'::jsonb,
  participants jsonb not null default '[]'::jsonb,
  created_by uuid references ops_hub.members(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists projects_by_status on ops_hub.projects (status, updated_at desc);
alter table ops_hub.projects enable row level security;
revoke all on ops_hub.projects from public, anon, authenticated;

-- 2. Upgrade personal_tasks -> full team-connected task workflow (preserving all existing rows)
alter table ops_hub.personal_tasks add column if not exists project_id uuid references ops_hub.projects(id) on delete set null;
alter table ops_hub.personal_tasks add column if not exists status text not null default 'todo';
alter table ops_hub.personal_tasks add column if not exists priority text not null default 'normal';
alter table ops_hub.personal_tasks add column if not exists requester_id uuid references ops_hub.members(id) on delete set null;
alter table ops_hub.personal_tasks add column if not exists completed_at timestamptz;
alter table ops_hub.personal_tasks add column if not exists deleted_at timestamptz;
alter table ops_hub.personal_tasks add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'personal_tasks_status_check') then
    alter table ops_hub.personal_tasks add constraint personal_tasks_status_check
      check (status in ('todo', 'in_progress', 'review', 'hold', 'done'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'personal_tasks_priority_check') then
    alter table ops_hub.personal_tasks add constraint personal_tasks_priority_check
      check (priority in ('urgent', 'high', 'normal', 'low'));
  end if;
end $$;

update ops_hub.personal_tasks
  set status = 'done', completed_at = coalesce(completed_at, now())
  where done = true and status = 'todo';

create index if not exists personal_tasks_by_project on ops_hub.personal_tasks (project_id) where project_id is not null;
create index if not exists personal_tasks_by_status on ops_hub.personal_tasks (status) where deleted_at is null;

-- 3. Task comments
create table if not exists ops_hub.task_comments (
  id uuid primary key default gen_random_uuid(),
  task_owner_id uuid not null,
  task_id text not null,
  author_id uuid not null references ops_hub.members(id) on delete cascade,
  author_name text not null check (char_length(author_name) between 1 and 80),
  body text not null check (char_length(trim(body)) between 1 and 1500),
  created_at timestamptz not null default now(),
  foreign key (task_owner_id, task_id) references ops_hub.personal_tasks(owner_id, id) on delete cascade
);
create index if not exists task_comments_by_task on ops_hub.task_comments (task_owner_id, task_id, created_at);
alter table ops_hub.task_comments enable row level security;
revoke all on ops_hub.task_comments from public, anon, authenticated;

-- 4. Native team calendar events (merged with Google Sheets calendar_snapshot)
create table if not exists ops_hub.calendar_events (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(trim(title)) between 1 and 160),
  description text not null default '' check (char_length(description) <= 2000),
  start_date text not null check (start_date ~ '^\d{4}-\d{2}-\d{2}$'),
  end_date text not null check (end_date ~ '^\d{4}-\d{2}-\d{2}$'),
  start_time text not null default '' check (start_time = '' or start_time ~ '^\d{2}:\d{2}$'),
  end_time text not null default '' check (end_time = '' or end_time ~ '^\d{2}:\d{2}$'),
  all_day boolean not null default true,
  location text not null default '' check (char_length(location) <= 160),
  event_type text not null default 'team' check (event_type in ('team', 'meeting', 'ministry', 'deadline', 'personal')),
  color text not null default 'cobalt' check (color in ('cobalt', 'teal', 'amber', 'coral', 'violet', 'slate')),
  assignee_ids uuid[] not null default '{}',
  project_id uuid references ops_hub.projects(id) on delete set null,
  task_id text not null default '',
  recurrence text not null default 'none' check (recurrence in ('none', 'daily', 'weekly', 'monthly')),
  reminder_minutes integer not null default 0 check (reminder_minutes between 0 and 10080),
  created_by uuid references ops_hub.members(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date >= start_date)
);
create index if not exists calendar_events_by_dates on ops_hub.calendar_events (start_date, end_date);
create index if not exists calendar_events_by_project on ops_hub.calendar_events (project_id) where project_id is not null;
alter table ops_hub.calendar_events enable row level security;
revoke all on ops_hub.calendar_events from public, anon, authenticated;

-- 5. Unified in-app notification center
create table if not exists ops_hub.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references ops_hub.members(id) on delete cascade,
  type text not null check (type in ('task_assigned', 'task_status', 'comment_mention', 'announcement', 'calendar', 'receipt', 'project', 'system')),
  title text not null check (char_length(title) between 1 and 140),
  body text not null default '' check (char_length(body) <= 500),
  link text not null default '/' check (char_length(link) <= 240),
  dedupe_key text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_by_user on ops_hub.notifications (user_id, created_at desc);
create unique index if not exists notifications_dedupe_idx on ops_hub.notifications (user_id, dedupe_key) where dedupe_key is not null;
alter table ops_hub.notifications enable row level security;
revoke all on ops_hub.notifications from public, anon, authenticated;

-- 6. Member working status & personal preferences (separated from admin shared page settings)
create table if not exists ops_hub.member_profiles (
  user_id uuid primary key references ops_hub.members(id) on delete cascade,
  work_status text not null default 'available' check (work_status in ('available', 'meeting', 'focus', 'external', 'vacation', 'away', 'offline')),
  status_note text not null default '' check (char_length(status_note) <= 120),
  dashboard_prefs jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table ops_hub.member_profiles enable row level security;
revoke all on ops_hub.member_profiles from public, anon, authenticated;

-- 7. Upgrade messages (project scope, announcement pinning, edit tracking)
alter table ops_hub.messages add column if not exists project_id uuid references ops_hub.projects(id) on delete set null;
alter table ops_hub.messages add column if not exists pinned boolean not null default false;
alter table ops_hub.messages add column if not exists updated_at bigint;
create index if not exists messages_by_project on ops_hub.messages (project_id, created_at desc) where project_id is not null;

-- 8. Upgrade receipts (project link, amount, merchant, workflow review status & review note)
alter table ops_hub.receipts add column if not exists project_id uuid references ops_hub.projects(id) on delete set null;
alter table ops_hub.receipts add column if not exists amount bigint check (amount is null or amount >= 0);
alter table ops_hub.receipts add column if not exists merchant text not null default '';
alter table ops_hub.receipts add column if not exists workflow_status text not null default 'pending';
alter table ops_hub.receipts add column if not exists review_note text not null default '';
alter table ops_hub.receipts add column if not exists reviewed_by uuid references ops_hub.members(id) on delete set null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'receipts_workflow_status_check') then
    alter table ops_hub.receipts add constraint receipts_workflow_status_check
      check (workflow_status in ('draft', 'submitted', 'pending', 'needs_info', 'approved', 'rejected', 'settled'));
  end if;
end $$;

update ops_hub.receipts set workflow_status = 'approved' where reviewed_at is not null and workflow_status = 'pending';
create index if not exists receipts_by_project on ops_hub.receipts (project_id) where project_id is not null;

-- 9. Upgrade donor_contacts -> CRM fields
alter table ops_hub.donor_contacts add column if not exists donor_type text not null default 'individual';
alter table ops_hub.donor_contacts add column if not exists organization text not null default '';
alter table ops_hub.donor_contacts add column if not exists support_type text not null default '';
alter table ops_hub.donor_contacts add column if not exists tags text[] not null default '{}';
alter table ops_hub.donor_contacts add column if not exists consent boolean not null default true;
alter table ops_hub.donor_contacts add column if not exists last_contact_at text not null default '';
alter table ops_hub.donor_contacts add column if not exists next_contact_at text not null default '';
alter table ops_hub.donor_contacts add column if not exists notes text not null default '';
alter table ops_hub.donor_contacts add column if not exists updated_at timestamptz not null default now();

commit;
