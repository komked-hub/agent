begin;

create schema if not exists ops_hub;
revoke all on schema ops_hub from public, anon, authenticated;
set local search_path = ops_hub, pg_catalog;

CREATE TABLE IF NOT EXISTS receipts (
  owner_id TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  paid_date TEXT NOT NULL,
  payer TEXT NOT NULL,
  account_group TEXT NOT NULL,
  account_section TEXT NOT NULL,
  account_item TEXT NOT NULL,
  description TEXT NOT NULL,
  media_type TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  reviewed_at BIGINT,
  PRIMARY KEY (owner_id, id)
);
CREATE INDEX IF NOT EXISTS receipts_by_owner_date ON receipts (owner_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY NOT NULL,
  author_id TEXT NOT NULL,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_by_date ON messages (created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS message_comments (
  id TEXT PRIMARY KEY NOT NULL,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_by_message ON message_comments (message_id, created_at, id);

CREATE TABLE IF NOT EXISTS site_page_layouts (
  page TEXT PRIMARY KEY NOT NULL,
  settings TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at BIGINT NOT NULL,
  updated_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_channel_metrics (
  channel TEXT NOT NULL,
  day TEXT NOT NULL,
  values_json TEXT NOT NULL,
  period TEXT NOT NULL DEFAULT '',
  updated_at BIGINT NOT NULL,
  updated_by TEXT NOT NULL,
  PRIMARY KEY (channel, day)
);

create table if not exists members (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9][a-z0-9_-]{2,31}$'),
  role text not null default 'member' check (role in ('member', 'admin')),
  approved boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists sessions (
  token_hash text primary key,
  user_id uuid not null references members(id) on delete cascade,
  expires_at timestamptz not null
);
create index if not exists ops_sessions_user on sessions (user_id);
create index if not exists ops_sessions_expiry on sessions (expires_at);
create table if not exists configuration (
  key text primary key,
  value text not null
);
create table if not exists audit_events (
  id bigint generated always as identity primary key,
  actor_id uuid not null references members(id),
  action text not null,
  target text not null,
  created_at timestamptz not null default now()
);
create table if not exists personal_tasks (
  owner_id uuid not null references members(id) on delete cascade,
  id text not null,
  details jsonb,
  done boolean not null default false,
  primary key (owner_id, id)
);
create table if not exists auth_attempts (
  key text primary key,
  window_start timestamptz not null,
  attempts integer not null
);
alter table auth_attempts enable row level security;
create table if not exists calendar_snapshot (
  singleton boolean primary key default true check (singleton),
  fingerprint text not null,
  updated_at timestamptz not null,
  snapshot jsonb not null
);

alter table members enable row level security;
alter table sessions enable row level security;
alter table configuration enable row level security;
alter table audit_events enable row level security;
alter table personal_tasks enable row level security;
alter table calendar_snapshot enable row level security;
alter table receipts enable row level security;
alter table messages enable row level security;
alter table message_comments enable row level security;
alter table site_page_layouts enable row level security;
alter table site_channel_metrics enable row level security;
commit;
