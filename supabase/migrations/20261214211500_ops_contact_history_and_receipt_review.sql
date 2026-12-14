begin;

create table ops_hub.donor_contact_notes (
  id uuid primary key,
  contact_id uuid not null references ops_hub.donor_contacts(id) on delete cascade,
  author_id uuid references ops_hub.members(id) on delete set null,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);

create index donor_contact_notes_by_contact on ops_hub.donor_contact_notes (contact_id, created_at desc, id desc);
alter table ops_hub.donor_contact_notes enable row level security;
revoke all on ops_hub.donor_contact_notes from public, anon, authenticated;

alter table ops_hub.receipts drop constraint if exists receipts_workflow_status_check;
alter table ops_hub.receipts add constraint receipts_workflow_status_check
  check (workflow_status in ('draft', 'submitted', 'pending', 'in_review', 'needs_info', 'approved', 'rejected', 'settled'));

commit;
