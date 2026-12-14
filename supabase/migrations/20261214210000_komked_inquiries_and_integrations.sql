-- KOMKED Integrated Operations: Unified Inquiry Management, Official FAQ/Knowledge Base,
-- Role Expansion (leader), and Inquiry Audit Logs.
-- Non-destructive, idempotent migration (safe to apply on live production DB).

-- 1. Allow 'leader' role alongside 'admin' and 'member' for role-based project leadership
do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'members_role_check'
      and connamespace = 'ops_hub'::regnamespace
  ) then
    alter table ops_hub.members drop constraint members_role_check;
  end if;
exception when undefined_table then
  null;
end $$;

alter table ops_hub.members
  add constraint members_role_check
  check (role in ('admin', 'leader', 'member'));

-- 2. Customizable Inquiry Categories (managed by admin/leader)
create table if not exists ops_hub.inquiry_categories (
  id text primary key,
  label text not null,
  group_key text not null default 'general',
  default_assignee_id uuid references ops_hub.members(id) on delete set null,
  sort_order integer not null default 100,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into ops_hub.inquiry_categories (id, label, group_key, sort_order) values
  ('house_movein',  '하우스 입주 문의',       'house',   10),
  ('house_usage',   '하우스 이용 관련 문의',   'house',   20),
  ('education',     '교육 관련 문의',         'ministry', 30),
  ('mentoring',     '멘토링 문의',            'ministry', 40),
  ('program_event', '프로그램 및 행사 문의',   'ministry', 50),
  ('donation',      '후원 문의',              'donor',   60),
  ('organization',  '기관 관련 문의',         'general', 70),
  ('other',         '기타 문의',              'general', 80)
on conflict (id) do nothing;

-- 3. Official FAQ / Guidance Knowledge Base (grounded source for AI drafts)
create table if not exists ops_hub.inquiry_knowledge (
  id uuid primary key default gen_random_uuid(),
  category_id text references ops_hub.inquiry_categories(id) on delete set null,
  title text not null,
  keywords text[] not null default '{}',
  answer_body text not null,
  source_ref text not null default '',
  active boolean not null default true,
  updated_by uuid references ops_hub.members(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 4. Unified Inquiries Table (Gmail, House Email, Kakao Channel, General Kakao, Manual)
create table if not exists ops_hub.inquiries (
  id uuid primary key default gen_random_uuid(),
  external_key text unique,
  channel text not null default 'manual'
    check (channel in ('komked_gmail', 'house_email', 'kakao_channel', 'kakao_general', 'manual', 'other')),
  channel_account text not null default '',
  thread_id text not null default '',
  sender_name text not null default '',
  sender_contact text not null default '',
  subject text not null default '',
  body text not null default '',
  summary text not null default '',
  category_id text references ops_hub.inquiry_categories(id) on delete set null,
  status text not null default 'new'
    check (status in ('new', 'unanswered', 'in_progress', 'ai_drafted', 'pending_approval', 'sent', 'followup_needed', 'closed')),
  priority text not null default 'normal'
    check (priority in ('urgent', 'high', 'normal', 'low')),
  assignee_id uuid references ops_hub.members(id) on delete set null,
  recommended_assignee_id uuid references ops_hub.members(id) on delete set null,
  ai_draft text not null default '',
  ai_sources jsonb not null default '[]'::jsonb,
  ai_confidence text not null default '',
  ai_generated_at timestamptz,
  approved_by uuid references ops_hub.members(id) on delete set null,
  approved_at timestamptz,
  received_at timestamptz not null default now(),
  last_inbound_at timestamptz not null default now(),
  last_reply_at timestamptz,
  created_by uuid references ops_hub.members(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_inquiries_status_received on ops_hub.inquiries (status, received_at desc);
create index if not exists idx_inquiries_channel on ops_hub.inquiries (channel, received_at desc);
create index if not exists idx_inquiries_category on ops_hub.inquiries (category_id, status);
create index if not exists idx_inquiries_assignee on ops_hub.inquiries (assignee_id, status);

-- 5. Inquiry Thread Messages (Inbound follow-ups & Outbound approved replies; deduplicated via external_message_id)
create table if not exists ops_hub.inquiry_messages (
  id uuid primary key default gen_random_uuid(),
  inquiry_id uuid not null references ops_hub.inquiries(id) on delete cascade,
  external_message_id text unique,
  direction text not null check (direction in ('inbound', 'outbound', 'internal_note')),
  sender_name text not null default '',
  sender_contact text not null default '',
  body text not null default '',
  delivery_status text not null default 'recorded'
    check (delivery_status in ('recorded', 'pending_send', 'sent', 'failed', 'manual_sent')),
  delivery_error text not null default '',
  sent_by uuid references ops_hub.members(id) on delete set null,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_inquiry_messages_inquiry on ops_hub.inquiry_messages (inquiry_id, occurred_at asc);

-- 6. Enable RLS (all access flows through authenticated ops-hub Edge Function with server-side RBAC)
alter table ops_hub.inquiry_categories enable row level security;
alter table ops_hub.inquiry_knowledge enable row level security;
alter table ops_hub.inquiries enable row level security;
alter table ops_hub.inquiry_messages enable row level security;

-- 7. Expand receipt storage metadata for PDF uploads and registrant vs payer distinction
alter table ops_hub.receipts
  add column if not exists merchant text not null default '',
  add column if not exists drive_file_id text not null default '',
  add column if not exists drive_file_url text not null default '',
  add column if not exists submitted_by_name text not null default '';
