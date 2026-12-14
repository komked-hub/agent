import postgres from 'npm:postgres@3.4.9';
import { createHash, timingSafeEqual } from 'node:crypto';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, {
  prepare: false, max: 2, connect_timeout: 8, idle_timeout: 15,
});
const project = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const publicKey = Deno.env.get('SUPABASE_ANON_KEY')!;
const bucket = 'ops-hub-receipts';
const json = (data: unknown, status = 200) => Response.json(data, {
  status, headers: { 'Cache-Control': 'no-store' },
});
const usernamePattern = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const hexPattern = /^[a-f0-9]{64}$/;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const mail = (name: string) => name + '@accounts.komked.invalid';
type Role = 'member' | 'leader' | 'admin';
type Member = { id: string; username: string; role: Role; approved: boolean; display_name: string | null };

function cleanName(value: unknown) {
  if (typeof value !== 'string') return null;
  const name = value.normalize('NFC').trim().replace(/\s+/g, ' ');
  return /^[\p{L}\p{M}\p{N} .·'’-]{1,60}$/u.test(name) && !['팀 공통', '팀 일정'].includes(name) ? name : null;
}

function validRole(role: unknown): role is Role {
  return role === 'member' || role === 'leader' || role === 'admin';
}

function validUsername(username: unknown): username is string {
  return typeof username === 'string' && usernamePattern.test(username);
}

function validPassword(password: unknown): password is string {
  return typeof password === 'string' && password.length >= 10 && new TextEncoder().encode(password).length <= 72;
}

async function digest(value: string) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

async function authorized(req: Request) {
  const value = req.headers.get('x-ops-gateway');
  if (!value || !hexPattern.test(value)) return false;
  const [row] = await sql`select value from ops_hub.configuration where key = 'gateway_hash'`;
  if (!row || !hexPattern.test(row.value)) return false;
  return timingSafeEqual(await digest(value), Uint8Array.from(row.value.match(/../g), (pair: string) => parseInt(pair, 16)));
}

function supabase(path: string, init: RequestInit = {}, key = serviceKey) {
  const headers = new Headers(init.headers);
  headers.set('apikey', key);
  if (!headers.has('Authorization')) headers.set('Authorization', 'Bearer ' + key);
  return fetch(project + path, { ...init, headers, signal: AbortSignal.timeout(12000) });
}

function post(body: unknown) {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

async function throttle(key: string, limit: number) {
  const [row] = await sql`
    insert into ops_hub.auth_attempts (key, window_start, attempts) values (${key}, now(), 1)
    on conflict (key) do update set
      attempts = case when auth_attempts.window_start < now() - interval '10 minutes' then 1 else auth_attempts.attempts + 1 end,
      window_start = case when auth_attempts.window_start < now() - interval '10 minutes' then now() else auth_attempts.window_start end
    returning attempts
  `;
  return row.attempts <= limit;
}

async function currentAdministrator(tx: postgres.TransactionSql, id: string) {
  const [actor] = await tx`select id from ops_hub.members where id = ${id} and approved and role = 'admin' for share`;
  return Boolean(actor);
}

async function createMember(username: string, password: string, role: Role, approved: boolean, displayName: string | null, actorId?: string) {
  const reply = await supabase('/auth/v1/admin/users', post({
    email: mail(username), password, email_confirm: true,
  }));
  if (!reply.ok) {
    const failure = await reply.json().catch(() => ({}));
    if (failure.error_code === 'weak_password' || failure.error_code === 'validation_failed') {
      return json({ error: 'invalid_request' }, 400);
    }
    if (reply.status === 409 || reply.status === 422 || ['email_exists', 'user_already_exists'].includes(failure.error_code)) {
      return json({ error: 'unavailable' }, 409);
    }
    return json({ error: 'service_unavailable' }, 503);
  }
  const user = await reply.json();
  let created;
  try {
    created = await sql.begin(async tx => {
      if (actorId && !await currentAdministrator(tx, actorId)) return false;
      await tx`insert into ops_hub.members (id, username, role, approved, display_name)
        values (${user.id}, ${username}, ${role}, ${approved}, ${displayName})`;
      if (actorId) await tx`insert into ops_hub.audit_events (actor_id, action, target)
        values (${actorId}, ${'member:create:' + role}, ${username})`;
      return true;
    });
  } catch (error) {
    await supabase('/auth/v1/admin/users/' + user.id, { method: 'DELETE' });
    throw error;
  }
  if (!created) {
    await supabase('/auth/v1/admin/users/' + user.id, { method: 'DELETE' });
    return json({ error: 'forbidden' }, 403);
  }
  return json({ created: true }, 201);
}

async function login(username: string, password: string, tokenHash: string) {
  if (!hexPattern.test(tokenHash)) return json({ error: 'invalid_request' }, 400);
  if (!await throttle('login:all', 80) || !await throttle('login:' + username, 8)) {
    return json({ error: 'rate_limited' }, 429);
  }
  const reply = await supabase('/auth/v1/token?grant_type=password', post({
    email: mail(username), password,
  }), publicKey);
  if (!reply.ok) return json({ error: reply.status === 429 ? 'rate_limited' : 'invalid_credentials' }, reply.status === 429 ? 429 : 401);
  const { user, access_token } = await reply.json();
  await supabase('/auth/v1/logout?scope=local', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + access_token },
  }, publicKey).catch(() => null);
  const member = await sql.begin(async tx => {
    const [account] = await tx<Member[]>`select id, username, role, approved, display_name from ops_hub.members
      where id = ${user.id} and username = ${username} for share`;
    if (!account?.approved) return null;
    await tx`delete from ops_hub.sessions where expires_at <= now()`;
    await tx`insert into ops_hub.sessions (token_hash, user_id, expires_at)
      values (${tokenHash}, ${account.id}, now() + interval '8 hours')`;
    await tx`delete from ops_hub.auth_attempts where window_start < now() - interval '1 day'`;
    await tx`delete from ops_hub.auth_attempts where key = ${'login:' + username}`;
    return account;
  });
  return member ? json({ member }) : json({ error: 'awaiting_approval' }, 403);
}

async function memberFor(hash: unknown) {
  if (typeof hash !== 'string' || !hexPattern.test(hash)) return null;
  const [member] = await sql<Omit<Member, 'approved'>[]>`select m.id, m.username, m.role, m.display_name from ops_hub.members m
    join ops_hub.sessions s on s.user_id = m.id
    where s.token_hash = ${hash} and s.expires_at > now() and m.approved`;
  return member ?? null;
}

const receiptColumns = 'id, owner_id, title, paid_date, payer, account_group, account_section, account_item, description, media_type, created_at, reviewed_at, sync_state, project_id, amount, merchant, workflow_status, review_note';
const statements = {
  'receipt:get': `select ${receiptColumns} from ops_hub.receipts where owner_id = $1 and id = $2`,
  'receipt:list': `select ${receiptColumns} from ops_hub.receipts where owner_id = $1 order by created_at desc, id desc`,
  'receipt:add': `insert into ops_hub.receipts (owner_id, id, title, payer, paid_date, account_group, account_section, account_item, description, media_type, created_at, sync_state)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending') on conflict (owner_id,id) do nothing`,
  'receipt:review': `update ops_hub.receipts set reviewed_at = $1, workflow_status = case when $1 is null then 'pending' else 'approved' end where owner_id = $2 and id = $3 and workflow_status in ('pending', 'approved')`,
  'receipt:sync:claim': `update ops_hub.receipts set sync_state = 'syncing', sync_started_at = $3::bigint
    where owner_id = $1 and id = $2 and (sync_state in ('pending','retry') or (sync_state = 'syncing' and sync_started_at < $3::bigint - 120000))`,
  'receipt:sync:finish': `update ops_hub.receipts set sync_state = $4, sync_started_at = null
    where owner_id = $1 and id = $2 and sync_started_at = $3 and sync_state = 'syncing'`,
  'message:list': 'select id, author_id, author, body, created_at, project_id, pinned, updated_at from ops_hub.messages order by pinned desc, created_at desc, id desc limit 41',
  'message:before': 'select id, author_id, author, body, created_at, project_id, pinned, updated_at from ops_hub.messages where (created_at,id) < ($1,$2) order by created_at desc, id desc limit 41',
  'message:exists': 'select 1 as present from ops_hub.messages where id = $1',
  'message:add': 'insert into ops_hub.messages (id, author_id, author, body, created_at) values ($1,$2,$3,$4,$5) on conflict (id) do nothing',
  'message:get': 'select id, author_id, author, body, created_at, project_id, pinned, updated_at from ops_hub.messages where id = $1 and author_id = $2',
  'message:count': 'select count(*)::integer as count from ops_hub.messages',
  'comment:list': 'select id, message_id, author, body, created_at from ops_hub.message_comments where message_id = any($1::text[]) order by created_at,id',
  'comment:add': 'insert into ops_hub.message_comments (id, message_id, author_id, author, body, created_at) values ($1,$2,$3,$4,$5,$6) on conflict (id) do nothing',
  'comment:get': 'select id, author, body, created_at from ops_hub.message_comments where id = $1 and author_id = $2 and message_id = $3',
  'layout:list': 'select page, settings, version from ops_hub.site_page_layouts',
  'layout:add': 'insert into ops_hub.site_page_layouts (page, settings, version, updated_at, updated_by) values ($1,$2,1,$3,$4) on conflict (page) do nothing',
  'layout:update': 'update ops_hub.site_page_layouts set settings=$1, version=version+1, updated_at=$2, updated_by=$3 where page=$4 and version=$5',
  'metric:list': `select channel, day, period, values_json from (
      select channel, day, period, values_json, row_number() over (partition by channel order by day desc) as position
      from ops_hub.site_channel_metrics
    ) as recent where position <= 365 order by day desc`,
  'metric:save': `insert into ops_hub.site_channel_metrics (channel, day, values_json, period, updated_at, updated_by)
      values ($1,$2,$3,$4,$5,$6) on conflict (channel, day) do update set
      values_json=excluded.values_json, period=excluded.period, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
};

async function query(member: { id: string; role: string; username: string }, operation: string, args: unknown[]) {
  if (!Object.hasOwn(statements, operation) || !Array.isArray(args) || args.length > 45) return json({ error: 'invalid_request' }, 400);
  const ownerArgument: Record<string, number> = {
    'receipt:get': 0, 'receipt:list': 0, 'receipt:add': 0, 'receipt:review': 1,
    'receipt:sync:claim': 0, 'receipt:sync:finish': 0,
    'message:add': 1, 'message:get': 1, 'comment:add': 2, 'comment:get': 1,
  };
  if (Object.hasOwn(ownerArgument, operation) && args[ownerArgument[operation]] !== member.id) return json({ error: 'forbidden' }, 403);
  if ((operation === 'message:add' && args[2] !== member.username) ||
      (operation === 'comment:add' && args[3] !== member.username)) return json({ error: 'forbidden' }, 403);
  const writeAdmin = ['layout:add', 'layout:update', 'metric:save'].includes(operation);
  if (writeAdmin && member.role !== 'admin') return json({ error: 'forbidden' }, 403);
  const parameters = operation === 'comment:list' ? [args] : args;
  const statement = statements[operation as keyof typeof statements];
  const result = await sql.begin(async tx => {
    const rows = await tx.unsafe(statement, parameters as never[]);
    if (writeAdmin && rows.count) await tx`insert into ops_hub.audit_events (actor_id, action, target)
      values (${member.id}, ${operation}, ${String(args[operation === 'layout:update' ? 3 : 0])})`;
    return { changes: rows.count, rows };
  });
  const results = result.rows.map(row => {
    for (const key of ['created_at', 'reviewed_at', 'updated_at']) {
      if (typeof row[key] === 'string') row[key] = Number(row[key]);
    }
    return row;
  });
  return json({ results, meta: { changes: result.changes } });
}

async function blob(req: Request, url: URL, member: { id: string }) {
  const key = url.searchParams.get('key') ?? '';
  const [prefix, owner, id, extra] = key.split('/');
  if (prefix !== 'receipts' || owner !== member.id || extra !== undefined || !/^[a-z0-9_-]{1,90}$/i.test(id ?? '')) {
    return json({ error: 'forbidden' }, 403);
  }
  const path = '/' + bucket + '/' + key;
  if (req.method === 'PUT') {
    const body = await req.arrayBuffer();
    const contentType = req.headers.get('content-type') ?? '';
    if (body.byteLength > 4 * 1024 * 1024 || !/^image\/(jpeg|png|webp|gif|avif|heic)$/.test(contentType)) {
      return json({ error: 'invalid_image' }, 400);
    }
    const saved = await supabase('/storage/v1/object' + path, {
      method: 'POST', headers: { 'Content-Type': contentType, 'x-upsert': 'false' }, body,
    });
    if (!saved.ok) {
      const failure = await saved.json().catch(() => ({}));
      if (saved.status !== 409 && !['Duplicate', 'ResourceAlreadyExists', 'KeyAlreadyExists'].includes(failure.error)) {
        return json({ error: 'storage_failed' }, 502);
      }
    }
    return json({ saved: true });
  }
  if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
  const stored = await supabase('/storage/v1/object/authenticated' + path);
  if (!stored.ok) return json({ error: stored.status === 404 || stored.status === 400 ? 'not_found' : 'storage_failed' },
    stored.status === 404 || stored.status === 400 ? 404 : 502);
  return new Response(stored.body, { headers: {
    'Content-Type': stored.headers.get('content-type') ?? 'application/octet-stream',
    'Cache-Control': 'no-store',
  } });
}

async function manage(member: { id: string; role: Role }, action: string, body: Record<string, unknown>) {
  if (member.role !== 'admin') return json({ error: 'forbidden' }, 403);
  if (action === 'members') {
    const rows = await sql`select id, username, approved, role, display_name from ops_hub.members order by approved, username`;
    return json({ members: rows });
  }
  if (action === 'member:create') {
    const { username, password, role } = body;
    if (!validUsername(username) || !validPassword(password) || !validRole(role)) {
      return json({ error: 'invalid_request' }, 400);
    }
    const name = cleanName(body.displayName);
    if (!name && body.displayName !== undefined) return json({ error: 'invalid_name' }, 400);
    return await createMember(username, password, role, true, name, member.id);
  }

  if (action === 'profile') {
    const name = cleanName(body.displayName);
    if (!name) return json({ error: 'invalid_name' }, 400);
    return await sql.begin(async tx => {
      const [changed] = await tx`update ops_hub.members set display_name = ${name}
        where id = ${member.id} and approved and role = 'admin' and display_name is distinct from ${name} returning username`;
      if (changed) await tx`insert into ops_hub.audit_events (actor_id, action, target)
        values (${member.id}, 'member:name', ${changed.username})`;
      return json({ changed: Boolean(changed) });
    });
  }

  const { id, role, approved } = body;
  if (typeof id !== 'string' || !uuidPattern.test(id) || typeof approved !== 'boolean' ||
      (action === 'member:update' && !validRole(role))) return json({ error: 'invalid_request' }, 400);
  const name = cleanName(body.displayName);
  if (!name && body.displayName) return json({ error: 'invalid_name' }, 400);
  if (id === member.id) return json({ error: 'own_account' }, 403);
  return await sql.begin(async tx => {
    // Serialize role and approval changes so concurrent administrators cannot remove each other's access.
    await tx`select pg_advisory_xact_lock(hashtext('ops_hub.members.manage'))`;
    if (!await currentAdministrator(tx, member.id)) return json({ error: 'forbidden' }, 403);
    const [target] = await tx<Member[]>`select id, username, approved, role, display_name from ops_hub.members where id = ${id} for update`;
    if (!target) return json({ error: 'account_not_found' }, 404);
    if (action === 'approval' && target.role !== 'member') return json({ error: 'forbidden' }, 403);

    const nextRole = validRole(role) && action === 'member:update' ? role : target.role;
    const nextName = action === 'member:update' ? name ?? target.display_name : target.display_name;
    const roleChanged = target.role !== nextRole;
    const approvalChanged = target.approved !== approved;
    const nameChanged = target.display_name !== nextName;
    if (!roleChanged && !approvalChanged && !nameChanged) return json({ changed: false });
    await tx`update ops_hub.members set role = ${nextRole}, approved = ${approved}, display_name = ${nextName} where id = ${id}`;
    if (!approved) await tx`delete from ops_hub.sessions where user_id = ${id}`;
    if (roleChanged) await tx`insert into ops_hub.audit_events (actor_id, action, target)
      values (${member.id}, ${'member:role:' + nextRole}, ${target.username})`;
    if (approvalChanged) await tx`insert into ops_hub.audit_events (actor_id, action, target)
      values (${member.id}, ${approved ? 'member:approve' : 'member:revoke'}, ${target.username})`;
    if (nameChanged) await tx`insert into ops_hub.audit_events (actor_id, action, target)
      values (${member.id}, 'member:name', ${target.username})`;
    return json({ changed: true });
  });
}

function accessibleTask(member: Omit<Member, 'approved'>) {
  return sql`(t.owner_id = ${member.id} or t.assignee_id = ${member.id} or (
    t.assignee_id is null and t.details->>'assignee' = ${member.display_name} and not exists (
      select 1 from ops_hub.members m where m.approved and m.display_name = ${member.display_name} and m.id <> ${member.id}
    )
  ))`;
}

const isoDatePattern = /^(19|20)\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const hmTimePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
const taskStatuses = new Set(['todo', 'in_progress', 'review', 'hold', 'done']);
const taskPriorities = new Set(['urgent', 'high', 'normal', 'low']);
const projectStatuses = new Set(['planning', 'active', 'on_hold', 'completed', 'archived']);
const workStatuses = new Set(['available', 'meeting', 'focus', 'external', 'vacation', 'away', 'offline']);
const eventTypes = new Set(['team', 'meeting', 'ministry', 'deadline', 'personal']);
const eventColors = new Set(['cobalt', 'teal', 'amber', 'coral', 'violet', 'slate']);
const recurrences = new Set(['none', 'daily', 'weekly', 'monthly']);
const receiptWorkflowStatuses = new Set(['draft', 'submitted', 'pending', 'in_review', 'needs_info', 'approved', 'rejected', 'settled']);

function validIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !isoDatePattern.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function cleanText(value: unknown, max: number) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function cleanUuidArray(value: unknown, limit = 30): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && uuidPattern.test(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item);
      if (out.length >= limit) break;
    }
  }
  return out;
}

async function notifyUsers(userIds: string[], type: string, title: string, body: string, link = '/', dedupeKey?: string) {
  const unique = [...new Set(userIds.filter(id => uuidPattern.test(id)))].slice(0, 100);
  if (!unique.length) return;
  for (const uid of unique) {
    await sql`
      insert into ops_hub.notifications (user_id, type, title, body, link, dedupe_key)
      values (${uid}, ${type}, ${title.slice(0, 140)}, ${body.slice(0, 500)}, ${link.slice(0, 240)}, ${dedupeKey ?? null})
      on conflict do nothing
    `.catch(() => {});
  }
}

function canUpdateTask(member: Omit<Member, 'approved'>, row: postgres.Row) {
  return member.role === 'admin' || row.owner_id === member.id || row.assignee_id === member.id ||
    (Array.isArray(row.details?.coAssignees) && row.details.coAssignees.includes(member.id));
}

async function scheduleNextTask(tx: postgres.TransactionSql, previous: postgres.Row, details: Record<string, unknown>, memberId: string) {
  const { dueDate, recurrence, startDate } = details;
  if (previous.status === 'done' || !validIsoDate(dueDate) ||
      typeof recurrence !== 'string' || recurrence === 'none' || !recurrences.has(recurrence)) return;
  const date = new Date(dueDate + 'T00:00:00Z');
  if (recurrence === 'monthly') {
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + 1);
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, last));
  } else date.setUTCDate(date.getUTCDate() + (recurrence === 'weekly' ? 7 : 1));
  const nextDate = date.toISOString().slice(0, 10);
  const signature = createHash('sha256').update(previous.owner_id + ':' + previous.id + ':next').digest('hex');
  const id = 'komked-personal-task:' + [signature.slice(0, 8), signature.slice(8, 12), '4' + signature.slice(13, 16),
    '8' + signature.slice(17, 20), signature.slice(20, 32)].join('-');
  const shift = date.getTime() - Date.parse(dueDate + 'T00:00:00Z');
  const updated = { ...details, id, dueDate: nextDate, status: 'todo', actualHours: null, createdAt: Date.now(),
    startDate: validIsoDate(startDate) ? new Date(Date.parse(startDate + 'T00:00:00Z') + shift).toISOString().slice(0, 10) : '',
    checklist: Array.isArray(details.checklist) ? details.checklist.map(item => ({ ...item, done: false })) : [],
    history: [{ at: Date.now(), action: '반복 업무 생성' }],
  };
  await tx`
    insert into ops_hub.personal_tasks (owner_id, id, details, done, assignee_id, project_id, status, priority, requester_id)
    values (${previous.owner_id}, ${id}, ${tx.json(updated)}, false, ${previous.assignee_id}, ${previous.project_id},
      'todo', ${previous.priority}, ${memberId})
    on conflict (owner_id, id) do nothing`;
}

async function saveTask(member: Omit<Member, 'approved'>, body: Record<string, unknown>) {
  const { id, done, task, ownerId = member.id } = body;
  if (typeof id !== 'string' || !/^komked-personal-task:[a-f0-9-]{36}$/.test(id) ||
      typeof ownerId !== 'string' || !uuidPattern.test(ownerId)) return json({ error: 'invalid_request' }, 400);

  // Soft delete or restore
  if (body.deleted !== undefined) {
    const isDeleted = Boolean(body.deleted);
    const result = await sql`
      update ops_hub.personal_tasks t
      set deleted_at = ${isDeleted ? sql`now()` : null}, updated_at = now()
      where t.owner_id = ${ownerId} and t.id = ${id}
        and (t.owner_id = ${member.id} or t.assignee_id = ${member.id} or ${member.role === 'admin'})
    `;
    return result.count ? json({ saved: true, deleted: isDeleted }) : json({ error: 'not_found' }, 404);
  }

  // Quick status / done update without full task object
  if (task === undefined) {
    const nextStatus = typeof body.status === 'string' && taskStatuses.has(body.status)
      ? body.status : (typeof done === 'boolean' ? (done ? 'done' : 'todo') : null);
    if (!nextStatus) return json({ error: 'invalid_request' }, 400);
    const nextDone = nextStatus === 'done';
    const change = await sql.begin(async tx => {
      const [existing] = await tx`
        select * from ops_hub.personal_tasks where owner_id = ${ownerId} and id = ${id} and deleted_at is null for update`;
      if (!existing) return { error: 'not_found' };
      if (!canUpdateTask(member, existing)) return { error: 'forbidden' };
      const prevDetails = (existing.details && typeof existing.details === 'object') ? existing.details : {};
      const history = Array.isArray(prevDetails.history) ? prevDetails.history.slice(-19) : [];
      const actor = member.display_name || member.username;
      const nextDetails = { ...prevDetails, status: nextStatus, history: [...history, { at: Date.now(), actor, action: '상태 변경: ' + nextStatus }] };
      await tx`update ops_hub.personal_tasks
        set done = ${nextDone}, status = ${nextStatus},
          completed_at = case when ${nextDone} then coalesce(completed_at, now()) else null end,
          details = ${tx.json(nextDetails)}, updated_at = now()
        where owner_id = ${ownerId} and id = ${id}`;
      if (nextDone) await scheduleNextTask(tx, existing, nextDetails, member.id);
      return { existing, prevDetails, actor };
    });
    if ('error' in change) return json({ error: change.error }, change.error === 'forbidden' ? 403 : 404);
    const { existing, prevDetails, actor } = change;
    if (existing.status !== nextStatus) {
      const recipients = [existing.owner_id, existing.assignee_id].filter((uid): uid is string => Boolean(uid && uid !== member.id));
      await notifyUsers(recipients, 'task_status', '업무 상태가 변경되었어요',
        actor + '님이 “' + cleanText(prevDetails.title, 60) + '” 상태를 변경했습니다.', '/#tasks');
    }
    return json({ saved: true, status: nextStatus, done: nextDone });
  }

  if (!task || typeof task !== 'object') return json({ error: 'invalid_request' }, 400);
  const t = task as Record<string, unknown>;
  const title = cleanText(t.title, 120);
  const area = typeof t.area === 'string' && ['운영', '소통', '재정', '프로젝트', '사역', '기타'].includes(t.area) ? t.area : '운영';
  const assignee = cleanText(t.assignee, 60) || '팀 공통';
  const assigneeId = typeof t.assigneeId === 'string' && uuidPattern.test(t.assigneeId) ? t.assigneeId : null;
  const dueDate = validIsoDate(t.dueDate) ? t.dueDate : '';
  const startDate = validIsoDate(t.startDate) ? t.startDate : '';
  const createdAt = typeof t.createdAt === 'number' && Number.isSafeInteger(t.createdAt) ? t.createdAt : Date.now();
  const status = typeof t.status === 'string' && taskStatuses.has(t.status) ? t.status : (done ? 'done' : 'todo');
  const nextDone = status === 'done';
  const priority = typeof t.priority === 'string' && taskPriorities.has(t.priority) ? t.priority : 'normal';
  const projectId = typeof t.projectId === 'string' && uuidPattern.test(t.projectId) ? t.projectId : null;
  const description = cleanText(t.description, 2000);
  const coAssignees = cleanUuidArray(t.coAssignees, 10);
  const estimatedHours = typeof t.estimatedHours === 'number' && Number.isFinite(t.estimatedHours) && t.estimatedHours >= 0 && t.estimatedHours <= 999 ? t.estimatedHours : null;
  const actualHours = typeof t.actualHours === 'number' && Number.isFinite(t.actualHours) && t.actualHours >= 0 && t.actualHours <= 999 ? t.actualHours : null;
  const recurrence = typeof t.recurrence === 'string' && recurrences.has(t.recurrence) ? t.recurrence : 'none';
  const checklist = Array.isArray(t.checklist) ? t.checklist.slice(0, 30).map((item: unknown) => {
    const entry = (item && typeof item === 'object') ? item as Record<string, unknown> : {};
    return { id: cleanText(entry.id, 40) || crypto.randomUUID(), text: cleanText(entry.text, 160), done: Boolean(entry.done) };
  }).filter(item => item.text) : [];
  const links = Array.isArray(t.links) ? t.links.slice(0, 10).map((item: unknown) => {
    const entry = (item && typeof item === 'object') ? item as Record<string, unknown> : {};
    const url = cleanText(entry.url, 500);
    return /^https?:\/\//i.test(url) ? { label: cleanText(entry.label, 80) || url, url } : null;
  }).filter(Boolean) : [];

  if (!title || !dueDate) return json({ error: 'invalid_request' }, 400);

  const people = assigneeId ? await sql`select id, display_name from ops_hub.members
    where id = ${assigneeId} and approved and display_name is not null`
    : await sql`select id, display_name from ops_hub.members where approved and display_name = ${assignee} limit 2`;
  if (assigneeId && !people.length) return json({ error: 'invalid_assignee' }, 400);
  const assigned = people.length === 1 ? people[0] : null;
  const actor = member.display_name || member.username;

  const saved = await sql.begin(async tx => {
    const [existing] = await tx`select * from ops_hub.personal_tasks where owner_id = ${ownerId} and id = ${id} for update`;
    if (existing ? !canUpdateTask(member, existing) : ownerId !== member.id) return null;
    if (existing?.deleted_at) return null;
    const prevDetails = (existing?.details && typeof existing.details === 'object') ? existing.details : {};
    const prevHistory = Array.isArray(prevDetails.history) ? prevDetails.history.slice(-19) : [];
    const actionLabel = existing ? '업무 수정' : '업무 생성';
    const richDetails = {
      id, title, area, assignee: assigned?.display_name ?? assignee, dueDate, startDate, createdAt,
      description, status, priority, projectId, coAssignees, estimatedHours, actualHours,
      recurrence, checklist, links, requesterName: existing ? (prevDetails.requesterName ?? actor) : actor,
      history: [...prevHistory, { at: Date.now(), actor, action: actionLabel }],
    };

    if (existing) {
      await tx`
        update ops_hub.personal_tasks
        set details = ${tx.json(richDetails)}, done = ${nextDone}, status = ${status}, priority = ${priority},
            assignee_id = ${assigned?.id ?? null}, project_id = ${projectId},
            completed_at = ${nextDone ? tx`coalesce(completed_at, now())` : null},
            updated_at = now()
        where owner_id = ${ownerId} and id = ${id}
      `;
    } else {
      await tx`
        insert into ops_hub.personal_tasks (owner_id, id, details, done, assignee_id, project_id, status, priority, requester_id, completed_at, updated_at)
        values (${member.id}, ${id}, ${tx.json(richDetails)}, ${nextDone}, ${assigned?.id ?? null}, ${projectId}, ${status}, ${priority}, ${member.id}, ${nextDone ? tx`now()` : null}, now())
        on conflict (owner_id, id) do nothing
      `;
    }
    if (existing && nextDone) await scheduleNextTask(tx, { ...existing, assignee_id: assigned?.id ?? null, project_id: projectId, priority }, richDetails, member.id);
    return { existing, prevDetails };
  });
  if (!saved) return json({ error: 'forbidden' }, 403);
  const { existing, prevDetails } = saved;

  const notifyTargets: string[] = [];
  if (assigned?.id && assigned.id !== member.id && (!existing || existing.assignee_id !== assigned.id)) {
    notifyTargets.push(assigned.id);
  }
  for (const co of coAssignees) {
    if (co !== member.id && (!existing || !(Array.isArray(prevDetails.coAssignees) && prevDetails.coAssignees.includes(co)))) {
      notifyTargets.push(co);
    }
  }
  if (notifyTargets.length) {
    await notifyUsers(notifyTargets, 'task_assigned', '새 업무가 배정되었어요',
      actor + '님이 “' + title + '” 업무를 배정했습니다.', '/#tasks');
  }
  return json({ saved: true, assigneeId: assigned?.id ?? null, status, priority, projectId });
}

async function taskExtraActions(member: Omit<Member, 'approved'>, action: string, body: Record<string, unknown>) {
  if (action === 'task:bulk') {
    const items = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
    const status = typeof body.status === 'string' && taskStatuses.has(body.status) ? body.status : null;
    const priority = typeof body.priority === 'string' && taskPriorities.has(body.priority) ? body.priority : null;
    const deleted = typeof body.deleted === 'boolean' ? body.deleted : null;
    let updated = 0;
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const { ownerId, id } = raw as Record<string, unknown>;
      if (typeof ownerId !== 'string' || !uuidPattern.test(ownerId) || typeof id !== 'string') continue;
      updated += await sql.begin(async tx => {
        const [row] = await tx`select * from ops_hub.personal_tasks where owner_id = ${ownerId} and id = ${id} for update`;
        if (!row || !canUpdateTask(member, row)) return 0;
        if (deleted !== null) {
          if (member.role !== 'admin' && row.owner_id !== member.id && row.assignee_id !== member.id) return 0;
          const result = await tx`update ops_hub.personal_tasks set deleted_at = case when ${deleted} then now() else null end,
            updated_at = now() where owner_id = ${ownerId} and id = ${id}`;
          return result.count;
        }
        if ((!status && !priority) || row.deleted_at) return 0;
        const nextDone = status ? status === 'done' : null;
        const result = await tx`update ops_hub.personal_tasks
          set status = coalesce(${status}, status), done = coalesce(${nextDone}, done), priority = coalesce(${priority}, priority),
              completed_at = case when ${status} = 'done' then coalesce(completed_at, now()) when ${status} is not null then null else completed_at end,
              updated_at = now()
          where owner_id = ${ownerId} and id = ${id}`;
        if (nextDone) await scheduleNextTask(tx, { ...row, priority: priority || row.priority }, row.details, member.id);
        return result.count;
      });
    }
    return json({ updated });
  }
  if (action === 'task:comments') {
    const { ownerId, id } = body;
    if (typeof ownerId !== 'string' || !uuidPattern.test(ownerId) || typeof id !== 'string') return json({ error: 'invalid_request' }, 400);
    const comments = await sql`
      select id, author_id, author_name, body, created_at
      from ops_hub.task_comments where task_owner_id = ${ownerId} and task_id = ${id}
      order by created_at asc limit 100
    `;
    return json({ comments });
  }
  if (action === 'task:comment') {
    const { ownerId, id } = body;
    const text = cleanText(body.body, 1500);
    if (typeof ownerId !== 'string' || !uuidPattern.test(ownerId) || typeof id !== 'string' || !text) {
      return json({ error: 'invalid_request' }, 400);
    }
    const [taskRow] = await sql`select owner_id, assignee_id, details from ops_hub.personal_tasks where owner_id = ${ownerId} and id = ${id}`;
    if (!taskRow) return json({ error: 'not_found' }, 404);
    const authorName = member.display_name || member.username;
    const [comment] = await sql`
      insert into ops_hub.task_comments (task_owner_id, task_id, author_id, author_name, body)
      values (${ownerId}, ${id}, ${member.id}, ${authorName}, ${text})
      returning id, author_id, author_name, body, created_at
    `;
    const recipients = new Set<string>();
    if (taskRow.owner_id && taskRow.owner_id !== member.id) recipients.add(taskRow.owner_id);
    if (taskRow.assignee_id && taskRow.assignee_id !== member.id) recipients.add(taskRow.assignee_id);
    const mentioned = await sql`select id, username, display_name from ops_hub.members where approved`;
    for (const person of mentioned) {
      if (person.id === member.id) continue;
      if (text.includes('@' + person.username) || (person.display_name && text.includes('@' + person.display_name))) {
        recipients.add(person.id);
      }
    }
    await notifyUsers([...recipients], 'comment_mention', '업무 댓글 알림',
      authorName + '님: ' + text.slice(0, 120), '/#tasks');
    return json({ comment }, 201);
  }
  return json({ error: 'not_found' }, 404);
}

async function projectActions(member: Omit<Member, 'approved'>, action: string, body: Record<string, unknown>) {
  if (action === 'project:list') {
    const [projects, taskStats, eventStats, receiptStats, msgStats] = await Promise.all([
      sql`select id, name, description, lead_id, member_ids, status, start_date, end_date, goal, budget, links, participants, created_by, created_at, updated_at
          from ops_hub.projects order by case status when 'active' then 0 when 'planning' then 1 when 'on_hold' then 2 when 'completed' then 3 else 4 end, updated_at desc limit 100`,
      sql`select project_id, count(*)::integer as total, count(*) filter (where status = 'done' or done)::integer as done
          from ops_hub.personal_tasks where project_id is not null and deleted_at is null group by project_id`,
      sql`select project_id, count(*)::integer as total from ops_hub.calendar_events where project_id is not null group by project_id`,
      sql`select project_id, count(*)::integer as total, coalesce(sum(amount), 0)::bigint as spent,
          coalesce(sum(amount) filter (where workflow_status = 'settled'), 0)::bigint as settled
          from ops_hub.receipts where project_id is not null group by project_id`,
      sql`select project_id, count(*)::integer as total from ops_hub.messages where project_id is not null group by project_id`,
    ]);
    const tMap = new Map(taskStats.map(r => [r.project_id, r]));
    const eMap = new Map(eventStats.map(r => [r.project_id, r]));
    const rMap = new Map(receiptStats.map(r => [r.project_id, r]));
    const mMap = new Map(msgStats.map(r => [r.project_id, r]));
    const enriched = projects.map(p => ({
      ...p,
      budget: Number(p.budget || 0),
      stats: {
        tasksTotal: Number(tMap.get(p.id)?.total ?? 0),
        tasksDone: Number(tMap.get(p.id)?.done ?? 0),
        eventsTotal: Number(eMap.get(p.id)?.total ?? 0),
        receiptsTotal: Number(rMap.get(p.id)?.total ?? 0),
        receiptsSpent: Number(rMap.get(p.id)?.spent ?? 0),
        receiptsSettled: Number(rMap.get(p.id)?.settled ?? 0),
        messagesTotal: Number(mMap.get(p.id)?.total ?? 0),
      },
    }));
    return json({ projects: enriched });
  }
  if (action === 'project:save') {
    const id = typeof body.id === 'string' && uuidPattern.test(body.id) ? body.id : null;
    const name = cleanText(body.name, 120);
    if (!name) return json({ error: 'invalid_request' }, 400);
    const description = cleanText(body.description, 2000);
    const leadId = typeof body.leadId === 'string' && uuidPattern.test(body.leadId) ? body.leadId : member.id;
    const memberIds = cleanUuidArray(body.memberIds, 50);
    const status = typeof body.status === 'string' && projectStatuses.has(body.status) ? body.status : 'active';
    const startDate = validIsoDate(body.startDate) ? body.startDate : '';
    const endDate = validIsoDate(body.endDate) ? body.endDate : '';
    const goal = cleanText(body.goal, 1000);
    const budget = typeof body.budget === 'number' && Number.isFinite(body.budget) && body.budget >= 0 ? Math.round(body.budget) : 0;
    const links = Array.isArray(body.links) ? body.links.slice(0, 20).map((item: unknown) => {
      const entry = (item && typeof item === 'object') ? item as Record<string, unknown> : {};
      const url = cleanText(entry.url, 500);
      return /^https?:\/\//i.test(url) ? { label: cleanText(entry.label, 80) || url, url } : null;
    }).filter(Boolean) : [];
    const participants = Array.isArray(body.participants) ? body.participants.slice(0, 200).map((item: unknown) => {
      const entry = (item && typeof item === 'object') ? item as Record<string, unknown> : {};
      const pName = cleanText(entry.name, 60);
      return pName ? { name: pName, contact: cleanText(entry.contact, 60), role: cleanText(entry.role, 40), note: cleanText(entry.note, 120) } : null;
    }).filter(Boolean) : [];

    if (id) {
      const [existing] = await sql`select id, lead_id, created_by from ops_hub.projects where id = ${id}`;
      if (!existing) return json({ error: 'not_found' }, 404);
      if (!['admin', 'leader'].includes(member.role) && existing.lead_id !== member.id && existing.created_by !== member.id) {
        return json({ error: 'forbidden' }, 403);
      }
      const [project] = await sql`
        update ops_hub.projects
        set name = ${name}, description = ${description}, lead_id = ${leadId}, member_ids = ${memberIds}::uuid[],
            status = ${status}, start_date = ${startDate}, end_date = ${endDate}, goal = ${goal},
            budget = ${budget}, links = ${sql.json(links)}, participants = ${sql.json(participants)}, updated_at = now()
        where id = ${id}
        returning *
      `;
      if (!project) return json({ error: 'not_found' }, 404);
      return json({ project: { ...project, budget: Number(project.budget || 0) } });
    }
    if (!['admin', 'leader'].includes(member.role)) {
      return json({ error: 'leader_or_admin_only' }, 403);
    }
    const [project] = await sql`
      insert into ops_hub.projects (name, description, lead_id, member_ids, status, start_date, end_date, goal, budget, links, participants, created_by)
      values (${name}, ${description}, ${leadId}, ${memberIds}::uuid[], ${status}, ${startDate}, ${endDate}, ${goal}, ${budget}, ${sql.json(links)}, ${sql.json(participants)}, ${member.id})
      returning *
    `;
    await sql`insert into ops_hub.audit_events (actor_id, action, target) values (${member.id}, 'project:create', ${name})`;
    const actor = member.display_name || member.username;
    await notifyUsers(memberIds.filter(uid => uid !== member.id), 'project', '새 프로젝트에 참여하게 되었어요',
      actor + '님이 “' + name + '” 프로젝트에 초대했습니다.', '/#projects');
    return json({ project: { ...project, budget: Number(project.budget || 0) } }, 201);
  }
  if (action === 'project:delete') {
    const id = typeof body.id === 'string' && uuidPattern.test(body.id) ? body.id : null;
    if (!id) return json({ error: 'invalid_request' }, 400);
    const [target] = await sql`select id, name, lead_id, created_by from ops_hub.projects where id = ${id}`;
    if (!target) return json({ error: 'not_found' }, 404);
    if (member.role !== 'admin' && target.lead_id !== member.id && target.created_by !== member.id) {
      return json({ error: 'forbidden' }, 403);
    }
    await sql`delete from ops_hub.projects where id = ${id}`;
    await sql`insert into ops_hub.audit_events (actor_id, action, target) values (${member.id}, 'project:delete', ${target.name})`;
    return json({ deleted: true });
  }
  return json({ error: 'not_found' }, 404);
}

async function eventActions(member: Omit<Member, 'approved'>, action: string, body: Record<string, unknown>) {
  if (action === 'event:list') {
    const start = validIsoDate(body.start) ? body.start : '2000-01-01';
    const end = validIsoDate(body.end) ? body.end : '2099-12-31';
    const events = await sql`
      select id, title, description, start_date, end_date, start_time, end_time, all_day, location,
             event_type, color, assignee_ids, project_id, task_id, recurrence, reminder_minutes, created_by, created_at, updated_at
      from ops_hub.calendar_events
      where end_date >= ${start} and start_date <= ${end}
      order by start_date asc, all_day desc, start_time asc limit 500
    `;
    return json({ events });
  }
  if (action === 'event:save') {
    const id = typeof body.id === 'string' && uuidPattern.test(body.id) ? body.id : null;
    const title = cleanText(body.title, 160);
    const startDate = validIsoDate(body.startDate) ? body.startDate : '';
    const endDate = validIsoDate(body.endDate) ? body.endDate : startDate;
    if (!title || !startDate || endDate < startDate) return json({ error: 'invalid_request' }, 400);
    const description = cleanText(body.description, 2000);
    const allDay = body.allDay !== false;
    const startTime = !allDay && typeof body.startTime === 'string' && hmTimePattern.test(body.startTime) ? body.startTime : '';
    const endTime = !allDay && typeof body.endTime === 'string' && hmTimePattern.test(body.endTime) ? body.endTime : '';
    const location = cleanText(body.location, 160);
    const eventType = typeof body.eventType === 'string' && eventTypes.has(body.eventType) ? body.eventType : 'team';
    const color = typeof body.color === 'string' && eventColors.has(body.color) ? body.color : 'cobalt';
    const assigneeIds = cleanUuidArray(body.assigneeIds, 30);
    const projectId = typeof body.projectId === 'string' && uuidPattern.test(body.projectId) ? body.projectId : null;
    const taskId = cleanText(body.taskId, 80);
    const recurrence = typeof body.recurrence === 'string' && recurrences.has(body.recurrence) ? body.recurrence : 'none';
    const reminderMinutes = typeof body.reminderMinutes === 'number' && Number.isSafeInteger(body.reminderMinutes) && body.reminderMinutes >= 0 && body.reminderMinutes <= 10080 ? body.reminderMinutes : 0;

    if (id) {
      const [event] = await sql`
        update ops_hub.calendar_events
        set title = ${title}, description = ${description}, start_date = ${startDate}, end_date = ${endDate},
            start_time = ${startTime}, end_time = ${endTime}, all_day = ${allDay}, location = ${location},
            event_type = ${eventType}, color = ${color}, assignee_ids = ${assigneeIds}::uuid[],
            project_id = ${projectId}, task_id = ${taskId}, recurrence = ${recurrence},
            reminder_minutes = ${reminderMinutes}, updated_at = now()
        where id = ${id}
        returning *
      `;
      if (!event) return json({ error: 'not_found' }, 404);
      return json({ event });
    }
    const [event] = await sql`
      insert into ops_hub.calendar_events
        (title, description, start_date, end_date, start_time, end_time, all_day, location, event_type, color, assignee_ids, project_id, task_id, recurrence, reminder_minutes, created_by)
      values
        (${title}, ${description}, ${startDate}, ${endDate}, ${startTime}, ${endTime}, ${allDay}, ${location}, ${eventType}, ${color}, ${assigneeIds}::uuid[], ${projectId}, ${taskId}, ${recurrence}, ${reminderMinutes}, ${member.id})
      returning *
    `;
    const actor = member.display_name || member.username;
    await notifyUsers(assigneeIds.filter(uid => uid !== member.id), 'calendar', '새 팀 일정에 포함되었어요',
      actor + '님이 “' + title + '” (' + startDate + ') 일정을 등록했습니다.', '/#calendar?date=' + startDate);
    return json({ event }, 201);
  }
  if (action === 'event:delete') {
    const id = typeof body.id === 'string' && uuidPattern.test(body.id) ? body.id : null;
    if (!id) return json({ error: 'invalid_request' }, 400);
    const [target] = await sql`select id, created_by from ops_hub.calendar_events where id = ${id}`;
    if (!target) return json({ error: 'not_found' }, 404);
    if (member.role !== 'admin' && target.created_by !== member.id) return json({ error: 'forbidden' }, 403);
    await sql`delete from ops_hub.calendar_events where id = ${id}`;
    return json({ deleted: true });
  }
  return json({ error: 'not_found' }, 404);
}

async function notificationActions(member: Omit<Member, 'approved'>, action: string, body: Record<string, unknown>) {
  if (action === 'notification:list') {
    const notifications = await sql`
      select id, type, title, body, link, read_at, created_at
      from ops_hub.notifications where user_id = ${member.id}
      order by created_at desc limit 80
    `;
    const unread = notifications.filter(n => !n.read_at).length;
    return json({ notifications, unread });
  }
  if (action === 'notification:read') {
    const id = typeof body.id === 'string' && uuidPattern.test(body.id) ? body.id : null;
    if (!id) return json({ error: 'invalid_request' }, 400);
    await sql`update ops_hub.notifications set read_at = now() where id = ${id} and user_id = ${member.id} and read_at is null`;
    return json({ read: true });
  }
  if (action === 'notification:read-all') {
    await sql`update ops_hub.notifications set read_at = now() where user_id = ${member.id} and read_at is null`;
    return json({ readAll: true });
  }
  return json({ error: 'not_found' }, 404);
}

async function osProfileActions(member: Omit<Member, 'approved'>, action: string, body: Record<string, unknown>) {
  if (action === 'os:profile') {
    const [own] = await sql`select work_status, status_note, dashboard_prefs, updated_at from ops_hub.member_profiles where user_id = ${member.id}`;
    const roster = await sql`
      select m.id, m.username, m.display_name, m.role,
             coalesce(p.work_status, 'available') as work_status,
             coalesce(p.status_note, '') as status_note,
             p.updated_at as status_updated_at
      from ops_hub.members m
      left join ops_hub.member_profiles p on p.user_id = m.id
      where m.approved order by coalesce(m.display_name, m.username)
    `;
    return json({
      account: { id: member.id, username: member.username, displayName: member.display_name, role: member.role },
      profile: own ?? { work_status: 'available', status_note: '', dashboard_prefs: {} },
      roster,
    });
  }
  if (action === 'os:profile:save') {
    const [current] = await sql`select work_status, status_note, dashboard_prefs from ops_hub.member_profiles where user_id = ${member.id}`;
    const workStatus = typeof body.workStatus === 'string' && workStatuses.has(body.workStatus)
      ? body.workStatus : (current?.work_status ?? 'available');
    const statusNote = body.statusNote !== undefined ? cleanText(body.statusNote, 120) : (current?.status_note ?? '');
    const dashboardPrefs = body.dashboardPrefs !== undefined && body.dashboardPrefs && typeof body.dashboardPrefs === 'object' && !Array.isArray(body.dashboardPrefs)
      ? body.dashboardPrefs : (current?.dashboard_prefs ?? {});
    await sql`
      insert into ops_hub.member_profiles (user_id, work_status, status_note, dashboard_prefs, updated_at)
      values (${member.id}, ${workStatus}, ${statusNote}, ${sql.json(dashboardPrefs)}, now())
      on conflict (user_id) do update set
        work_status = excluded.work_status,
        status_note = excluded.status_note,
        dashboard_prefs = excluded.dashboard_prefs,
        updated_at = now()
    `;
    return json({ saved: true, profile: { work_status: workStatus, status_note: statusNote, dashboard_prefs: dashboardPrefs } });
  }
  return json({ error: 'not_found' }, 404);
}

async function osExtraActions(member: Omit<Member, 'approved'>, action: string, body: Record<string, unknown>) {
  if (action === 'message:pin') {
    const id = cleanText(body.id, 80);
    const pinned = Boolean(body.pinned);
    const [msg] = await sql`select id, author_id, body from ops_hub.messages where id = ${id}`;
    if (!msg) return json({ error: 'not_found' }, 404);
    if (member.role !== 'admin' && msg.author_id !== member.id) return json({ error: 'forbidden' }, 403);
    await sql`update ops_hub.messages set pinned = ${pinned} where id = ${id}`;
    if (pinned) {
      const others = await sql`select id from ops_hub.members where approved and id <> ${member.id}`;
      await notifyUsers(others.map(r => r.id), 'announcement', '새 중요 공지가 고정되었어요', cleanText(msg.body, 140), '/#communication');
    }
    return json({ saved: true, pinned });
  }
  if (action === 'message:edit') {
    const id = cleanText(body.id, 80);
    const nextBody = cleanText(body.body, 2000);
    const projectId = body.projectId === null ? null : (typeof body.projectId === 'string' && uuidPattern.test(body.projectId) ? body.projectId : undefined);
    if (!id || !nextBody) return json({ error: 'invalid_request' }, 400);
    const [updated] = projectId !== undefined
      ? await sql`update ops_hub.messages set body = ${nextBody}, project_id = ${projectId}, updated_at = ${Date.now()} where id = ${id} and author_id = ${member.id} returning id, body, project_id, updated_at`
      : await sql`update ops_hub.messages set body = ${nextBody}, updated_at = ${Date.now()} where id = ${id} and author_id = ${member.id} returning id, body, project_id, updated_at`;
    return updated ? json({ message: updated }) : json({ error: 'forbidden' }, 403);
  }
  if (action === 'message:set-project') {
    const id = cleanText(body.id, 80);
    const projectId = typeof body.projectId === 'string' && uuidPattern.test(body.projectId) ? body.projectId : null;
    if (!id) return json({ error: 'invalid_request' }, 400);
    await sql`update ops_hub.messages set project_id = ${projectId} where id = ${id} and (author_id = ${member.id} or ${member.role === 'admin'})`;
    return json({ saved: true });
  }
  if (action === 'receipt:meta') {
    const id = cleanText(body.id, 80);
    const projectId = typeof body.projectId === 'string' && uuidPattern.test(body.projectId) ? body.projectId : null;
    const merchant = cleanText(body.merchant, 100);
    const amount = typeof body.amount === 'number' && Number.isFinite(body.amount) && body.amount >= 0 ? Math.round(body.amount) : null;
    if (!id) return json({ error: 'invalid_request' }, 400);
    const [row] = await sql`
      update ops_hub.receipts set project_id = ${projectId}, merchant = ${merchant}, amount = ${amount}
      where id = ${id} and (owner_id = ${member.id} or ${member.role === 'admin'})
      returning id, project_id, merchant, amount
    `;
    return row ? json({ receipt: row }) : json({ error: 'not_found' }, 404);
  }
  if (action === 'receipt:admin-list') {
    if (member.role !== 'admin') return json({ error: 'forbidden' }, 403);
    const receipts = await sql`
      select r.id, r.owner_id, r.title, r.paid_date, r.payer, r.account_group, r.account_section, r.account_item,
             r.description, r.media_type, r.created_at, r.reviewed_at, r.sync_state, r.project_id, r.amount, r.merchant, r.workflow_status, r.review_note,
             coalesce(m.display_name, m.username) as submitter_name
      from ops_hub.receipts r
      left join ops_hub.members m on m.id::text = r.owner_id
      order by r.created_at desc, r.id desc limit 300
    `;
    return json({
      receipts: receipts.map(r => ({
        ...r,
        created_at: Number(r.created_at),
        reviewed_at: r.reviewed_at ? Number(r.reviewed_at) : null,
        amount: r.amount !== null ? Number(r.amount) : null,
      })),
    });
  }
  if (action === 'receipt:workflow') {
    if (member.role !== 'admin') return json({ error: 'forbidden' }, 403);
    const id = cleanText(body.id, 80);
    const ownerId = cleanText(body.ownerId, 80);
    const workflowStatus = typeof body.workflowStatus === 'string' && receiptWorkflowStatuses.has(body.workflowStatus) ? body.workflowStatus : null;
    const reviewNote = cleanText(body.reviewNote, 500);
    if (!id || !ownerId || !workflowStatus || ['needs_info', 'rejected'].includes(workflowStatus) && !reviewNote) return json({ error: 'invalid_request' }, 400);
    const reviewedAt = ['approved', 'settled'].includes(workflowStatus) ? Date.now() : null;
    const [updated] = await sql`
      update ops_hub.receipts
      set workflow_status = ${workflowStatus}, review_note = ${reviewNote}, reviewed_at = ${reviewedAt}, reviewed_by = ${member.id}
      where id = ${id} and owner_id = ${ownerId}
        and (${workflowStatus !== 'settled'} or workflow_status in ('approved', 'settled'))
      returning id, owner_id, title, workflow_status, review_note, reviewed_at
    `;
    if (!updated) return json({ error: 'workflow_changed' }, 409);
    await sql`insert into ops_hub.audit_events (actor_id, action, target) values (${member.id}, ${'receipt:' + workflowStatus}, ${id})`;
    if (uuidPattern.test(ownerId) && ownerId !== member.id) {
      const statusKo: Record<string, string> = { pending: '검토 대기', in_review: '검토 중', needs_info: '보완 요청', approved: '승인 완료', rejected: '반려', settled: '정산 완료' };
      await notifyUsers([ownerId], 'receipt', '영수증 검토 상태 변경: ' + (statusKo[workflowStatus] ?? workflowStatus),
        updated.title + (reviewNote ? ' · ' + reviewNote : ''), '/#finance?receipt=' + encodeURIComponent(id));
    }
    return json({ receipt: { ...updated, reviewed_at: updated.reviewed_at ? Number(updated.reviewed_at) : null } });
  }
  if (action === 'receipt:resubmit') {
    const id = cleanText(body.id, 80);
    if (!id) return json({ error: 'invalid_request' }, 400);
    return sql.begin(async tx => {
      const [updated] = await tx`
        update ops_hub.receipts set workflow_status = 'pending', reviewed_at = null, reviewed_by = null
        where id = ${id} and owner_id = ${member.id} and workflow_status = 'needs_info'
        returning id`;
      if (!updated) return json({ error: 'workflow_changed' }, 409);
      await tx`insert into ops_hub.audit_events (actor_id, action, target) values (${member.id}, 'receipt:resubmit', ${id})`;
      return json({ saved: true });
    });
  }
  if (action === 'search') {
    const q = cleanText(body.q, 80);
    if (!q) return json({ results: { projects: [], tasks: [], events: [], messages: [], receipts: [], contacts: [] } });
    const like = '%' + q.replace(/[%_\\]/g, m => '\\' + m) + '%';
    const [projects, tasks, events, messages, receipts, contacts] = await Promise.all([
      sql`select id, name, status, start_date, end_date from ops_hub.projects where name ilike ${like} or description ilike ${like} order by updated_at desc limit 8`,
      sql`select id, owner_id, details, status, priority, project_id from ops_hub.personal_tasks where deleted_at is null and (details->>'title' ilike ${like} or details->>'description' ilike ${like} or details->>'assignee' ilike ${like}) order by updated_at desc limit 10`,
      sql`select id, title, start_date, end_date, location, event_type from ops_hub.calendar_events where title ilike ${like} or description ilike ${like} or location ilike ${like} order by start_date desc limit 8`,
      sql`select id, author, body, created_at, pinned from ops_hub.messages where body ilike ${like} or author ilike ${like} order by created_at desc limit 8`,
      sql`select id, title, payer, paid_date, merchant, amount, workflow_status from ops_hub.receipts where (owner_id = ${member.id} or ${member.role === 'admin'}) and (title ilike ${like} or description ilike ${like} or merchant ilike ${like} or payer ilike ${like}) order by created_at desc limit 8`,
      sql`select id, name, email, phone, organization, donor_type from ops_hub.donor_contacts where (created_by = ${member.id} or ${member.role === 'admin'}) and (name ilike ${like} or email ilike ${like} or phone ilike ${like} or organization ilike ${like} or notes ilike ${like}) order by created_at desc limit 8`,
    ]);
    return json({
      results: {
        projects,
        tasks: tasks.map(t => ({ id: t.id, ownerId: t.owner_id, title: t.details?.title ?? '', dueDate: t.details?.dueDate ?? '', status: t.status, priority: t.priority, projectId: t.project_id })),
        events,
        messages: messages.map(m => ({ ...m, created_at: Number(m.created_at) })),
        receipts: receipts.map(r => ({ ...r, amount: r.amount !== null ? Number(r.amount) : null })),
        contacts,
      },
    });
  }
  return json({ error: 'not_found' }, 404);
}

const base64UrlPattern = /^[A-Za-z0-9_-]{16,256}$/;

function validPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 20 || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':')) return false;
    return true;
  } catch {
    return false;
  }
}

async function pushActions(member: Omit<Member, 'approved'>, action: string, body: Record<string, unknown>) {
  if (action === 'push:list') {
    const subscriptions = await sql`
      select endpoint, user_agent, notify_messages, notify_tasks, notify_receipts, notify_announcements, updated_at
      from ops_hub.push_subscriptions where user_id = ${member.id} order by updated_at desc limit 20`;
    return json({ subscriptions });
  }
  if (action === 'push:subscribe') {
    const { endpoint, p256dh, auth } = body;
    if (!validPushEndpoint(endpoint) || typeof p256dh !== 'string' || !base64UrlPattern.test(p256dh) ||
        typeof auth !== 'string' || !base64UrlPattern.test(auth)) {
      return json({ error: 'invalid_subscription' }, 400);
    }
    const userAgent = typeof body.userAgent === 'string' ? body.userAgent.trim().slice(0, 240) : '';
    const notifyMessages = body.notifyMessages !== false;
    const notifyTasks = body.notifyTasks !== false;
    const notifyReceipts = body.notifyReceipts !== false;
    const notifyAnnouncements = body.notifyAnnouncements !== false;
    await sql`
      insert into ops_hub.push_subscriptions
        (user_id, endpoint, p256dh, auth, user_agent, notify_messages, notify_tasks, notify_receipts, notify_announcements, updated_at)
      values
        (${member.id}, ${endpoint}, ${p256dh}, ${auth}, ${userAgent}, ${notifyMessages}, ${notifyTasks}, ${notifyReceipts}, ${notifyAnnouncements}, now())
      on conflict (endpoint) do update set
        user_id = excluded.user_id,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        user_agent = excluded.user_agent,
        notify_messages = excluded.notify_messages,
        notify_tasks = excluded.notify_tasks,
        notify_receipts = excluded.notify_receipts,
        notify_announcements = excluded.notify_announcements,
        updated_at = now()`;
    return json({ subscribed: true }, 201);
  }
  if (action === 'push:unsubscribe') {
    const { endpoint } = body;
    if (!validPushEndpoint(endpoint)) return json({ error: 'invalid_subscription' }, 400);
    await sql`delete from ops_hub.push_subscriptions where user_id = ${member.id} and endpoint = ${endpoint}`;
    return json({ unsubscribed: true });
  }
  if (action === 'push:preferences') {
    const notifyMessages = typeof body.notifyMessages === 'boolean' ? body.notifyMessages : true;
    const notifyTasks = typeof body.notifyTasks === 'boolean' ? body.notifyTasks : true;
    const notifyReceipts = typeof body.notifyReceipts === 'boolean' ? body.notifyReceipts : true;
    const notifyAnnouncements = typeof body.notifyAnnouncements === 'boolean' ? body.notifyAnnouncements : true;
    const endpoint = validPushEndpoint(body.endpoint) ? body.endpoint : null;
    if (endpoint) {
      await sql`
        update ops_hub.push_subscriptions
        set notify_messages = ${notifyMessages}, notify_tasks = ${notifyTasks},
            notify_receipts = ${notifyReceipts}, notify_announcements = ${notifyAnnouncements}, updated_at = now()
        where user_id = ${member.id} and endpoint = ${endpoint}`;
    } else {
      await sql`
        update ops_hub.push_subscriptions
        set notify_messages = ${notifyMessages}, notify_tasks = ${notifyTasks},
            notify_receipts = ${notifyReceipts}, notify_announcements = ${notifyAnnouncements}, updated_at = now()
        where user_id = ${member.id}`;
    }
    return json({ updated: true });
  }
  if (action === 'push:prune') {
    const endpoints = Array.isArray(body.endpoints)
      ? body.endpoints.filter(validPushEndpoint).slice(0, 50) : [];
    if (endpoints.length) {
      await sql`delete from ops_hub.push_subscriptions where endpoint = any(${endpoints}::text[])`;
    }
    return json({ pruned: endpoints.length });
  }
  if (action === 'push:targets') {
    const scope = body.scope;
    if (scope === 'self') {
      const targets = await sql`
        select endpoint, p256dh, auth from ops_hub.push_subscriptions
        where user_id = ${member.id} order by updated_at desc limit 20`;
      return json({ targets });
    }
    if (scope === 'message') {
      const targets = await sql`
        select s.endpoint, s.p256dh, s.auth from ops_hub.push_subscriptions s
        join ops_hub.members m on m.id = s.user_id
        where m.approved and s.notify_messages and s.user_id <> ${member.id} limit 500`;
      return json({ targets });
    }
    if (scope === 'task') {
      const assigneeId = body.assigneeId;
      if (typeof assigneeId !== 'string' || !uuidPattern.test(assigneeId) || assigneeId === member.id) {
        return json({ targets: [] });
      }
      const targets = await sql`
        select s.endpoint, s.p256dh, s.auth from ops_hub.push_subscriptions s
        join ops_hub.members m on m.id = s.user_id
        where m.approved and s.notify_tasks and s.user_id = ${assigneeId} limit 20`;
      return json({ targets });
    }
    if (scope === 'receipt') {
      const targets = await sql`
        select s.endpoint, s.p256dh, s.auth from ops_hub.push_subscriptions s
        join ops_hub.members m on m.id = s.user_id
        where m.approved and m.role = 'admin' and s.notify_receipts and s.user_id <> ${member.id} limit 100`;
      return json({ targets });
    }
    if (scope === 'announcement') {
      if (member.role !== 'admin') return json({ error: 'forbidden' }, 403);
      const summary = typeof body.title === 'string' ? body.title.trim().slice(0, 80) : 'announcement';
      await sql`insert into ops_hub.audit_events (actor_id, action, target) values (${member.id}, 'push:announcement', ${summary})`;
      const targets = await sql`
        select s.endpoint, s.p256dh, s.auth from ops_hub.push_subscriptions s
        join ops_hub.members m on m.id = s.user_id
        where m.approved and s.notify_announcements limit 500`;
      return json({ targets });
    }
    return json({ error: 'invalid_request' }, 400);
  }
  return json({ error: 'not_found' }, 404);
}

const inquiryChannels = new Set(['komked_gmail', 'house_email', 'kakao_channel', 'kakao_general', 'manual', 'other']);
const inquiryStatuses = new Set(['new', 'unanswered', 'in_progress', 'ai_drafted', 'pending_approval', 'sent', 'followup_needed', 'closed']);
const unansweredInquiryStatuses = new Set(['new', 'unanswered', 'in_progress', 'ai_drafted', 'pending_approval', 'followup_needed']);

async function inquiryActions(member: Omit<Member, 'approved'>, action: string, body: Record<string, unknown>) {
  if (action === 'inquiry:list') {
    const [inquiries, categories, knowledge, people] = await Promise.all([
      sql`select i.*, c.label as category_label, c.group_key as category_group, r.first_reply_at
          from ops_hub.inquiries i
          left join ops_hub.inquiry_categories c on c.id = i.category_id
          left join lateral (
            select min(m.occurred_at) as first_reply_at from ops_hub.inquiry_messages m
            where m.inquiry_id = i.id and m.direction = 'outbound' and m.delivery_status in ('sent', 'manual_sent')
          ) r on true
          order by
            case i.status when 'followup_needed' then 0 when 'new' then 1 when 'unanswered' then 2 when 'pending_approval' then 3 when 'ai_drafted' then 4 when 'in_progress' then 5 when 'sent' then 6 else 7 end,
            i.last_inbound_at desc
          limit 250`,
      sql`select id, label, group_key, default_assignee_id, sort_order, active from ops_hub.inquiry_categories where active order by sort_order asc, label asc`,
      sql`select id, category_id, title, keywords, answer_body, source_ref, updated_at from ops_hub.inquiry_knowledge where active order by updated_at desc limit 100`,
      sql`select id, username, display_name, role from ops_hub.members where approved order by display_name, username`,
    ]);
    const nowMs = Date.now();
    const seoulToday = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(nowMs));
    let todayNew = 0, unanswered = 0, pendingApproval = 0, answered = 0, stale = 0, houseUnanswered = 0;
    for (const row of inquiries) {
      const recDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(row.received_at));
      if (recDay === seoulToday) todayNew++;
      const isUnanswered = unansweredInquiryStatuses.has(row.status);
      if (isUnanswered) {
        unanswered++;
        const ageHours = (nowMs - new Date(row.last_inbound_at || row.received_at).getTime()) / 3_600_000;
        if (ageHours >= 24) stale++;
        if (row.category_group === 'house' || row.channel === 'house_email') houseUnanswered++;
      }
      if (row.status === 'pending_approval') pendingApproval++;
      if (row.status === 'sent' || row.status === 'closed') answered++;
    }
    return json({
      inquiries,
      categories,
      knowledge,
      people,
      summary: { todayNew, unanswered, pendingApproval, answered, stale, houseUnanswered },
    });
  }

  if (action === 'inquiry:get') {
    const id = typeof body.id === 'string' && uuidPattern.test(body.id) ? body.id : null;
    if (!id) return json({ error: 'invalid_request' }, 400);
    const [[inquiry], messages] = await Promise.all([
      sql`select i.*, c.label as category_label, c.group_key as category_group
          from ops_hub.inquiries i left join ops_hub.inquiry_categories c on c.id = i.category_id
          where i.id = ${id}`,
      sql`select id, inquiry_id, direction, sender_name, sender_contact, body, delivery_status, delivery_error, sent_by, occurred_at
          from ops_hub.inquiry_messages where inquiry_id = ${id} order by occurred_at asc limit 100`,
    ]);
    if (!inquiry) return json({ error: 'not_found' }, 404);
    return json({ inquiry, messages });
  }

  if (action === 'inquiry:save') {
    const id = typeof body.id === 'string' && uuidPattern.test(body.id) ? body.id : null;
    const channel = typeof body.channel === 'string' && inquiryChannels.has(body.channel) ? body.channel : 'manual';
    const senderName = cleanText(body.senderName, 80);
    const senderContact = cleanText(body.senderContact, 120);
    const subject = cleanText(body.subject, 200);
    const text = cleanText(body.body, 6000);
    const summary = cleanText(body.summary, 400);
    const categoryId = typeof body.categoryId === 'string' && /^[a-z0-9_-]{2,40}$/.test(body.categoryId) ? body.categoryId : null;
    const status = typeof body.status === 'string' && inquiryStatuses.has(body.status) ? body.status : null;
    if (status === 'sent') return json({ error: 'confirmation_required' }, 400);
    const priority = typeof body.priority === 'string' && taskPriorities.has(body.priority) ? body.priority : 'normal';
    const assigneeId = typeof body.assigneeId === 'string' && uuidPattern.test(body.assigneeId) ? body.assigneeId : null;
    const recommendedAssigneeId = typeof body.recommendedAssigneeId === 'string' && uuidPattern.test(body.recommendedAssigneeId) ? body.recommendedAssigneeId : null;
    const aiDraft = typeof body.aiDraft === 'string' ? body.aiDraft.slice(0, 6000) : null;
    const aiSources = Array.isArray(body.aiSources) ? body.aiSources.slice(0, 12) : null;
    const aiConfidence = cleanText(body.aiConfidence, 40);
    const followupText = cleanText(body.followupBody, 4000);
    const internalNote = cleanText(body.internalNote, 4000);

    if (id) {
      const [existing] = await sql`select * from ops_hub.inquiries where id = ${id}`;
      if (!existing) return json({ error: 'not_found' }, 404);
      if (internalNote) {
        await sql`insert into ops_hub.inquiry_messages (inquiry_id, direction, sender_name, body, delivery_status, sent_by, occurred_at)
          values (${id}, 'internal_note', ${member.display_name || member.username}, ${internalNote}, 'recorded', ${member.id}, now())`;
        return json({ inquiry: existing });
      }
      let nextStatus = status ?? existing.status;
      let nextLastInbound = existing.last_inbound_at;
      if (followupText) {
        await sql`
          insert into ops_hub.inquiry_messages (inquiry_id, direction, sender_name, sender_contact, body, delivery_status, occurred_at)
          values (${id}, 'inbound', ${senderName || existing.sender_name}, ${senderContact || existing.sender_contact}, ${followupText}, 'recorded', now())
        `;
        nextLastInbound = new Date().toISOString();
        // Rule: Any new follow-up message reopens previously answered/closed inquiries!
        if (['sent', 'closed'].includes(nextStatus)) nextStatus = 'followup_needed';
      }
      const nextAssignee = body.assigneeId === '' ? null : (assigneeId ?? existing.assignee_id);
      const [updated] = await sql`
        update ops_hub.inquiries
        set subject = ${subject || existing.subject},
            summary = ${summary || existing.summary},
            category_id = ${body.categoryId === '' ? null : (categoryId ?? existing.category_id)},
            status = ${nextStatus},
            priority = ${body.priority ? priority : existing.priority},
            assignee_id = ${nextAssignee},
            recommended_assignee_id = ${recommendedAssigneeId ?? existing.recommended_assignee_id},
            ai_draft = ${aiDraft !== null ? aiDraft : existing.ai_draft},
            ai_sources = ${aiSources !== null ? sql.json(aiSources) : existing.ai_sources},
            ai_confidence = ${aiConfidence || existing.ai_confidence},
            ai_generated_at = ${aiDraft !== null ? sql`now()` : existing.ai_generated_at},
            last_inbound_at = ${nextLastInbound},
            updated_at = now()
        where id = ${id}
        returning *
      `;
      if (nextAssignee && nextAssignee !== existing.assignee_id && nextAssignee !== member.id) {
        await notifyUsers([nextAssignee], 'inquiry_assigned', '문의 담당자로 배정되었어요',
          '“' + updated.subject + '” 문의를 확인해 주세요.', '/#inquiries');
      }
      if (followupText && nextAssignee && nextAssignee !== member.id) {
        await notifyUsers([nextAssignee], 'inquiry_followup', '후속 문의가 도착했어요',
          '“' + updated.subject + '”에 추가 문의가 등록되었습니다.', '/#inquiries');
      }
      return json({ inquiry: updated });
    }

    if (!subject && !text) return json({ error: 'invalid_request' }, 400);
    const [created] = await sql`
      insert into ops_hub.inquiries
        (channel, sender_name, sender_contact, subject, body, summary, category_id, status, priority, assignee_id, created_by)
      values
        (${channel}, ${senderName || '문의자'}, ${senderContact}, ${subject || text.slice(0, 60)}, ${text || subject},
         ${summary || (text || subject).slice(0, 140)}, ${categoryId}, ${status || 'new'}, ${priority}, ${assigneeId}, ${member.id})
      returning *
    `;
    await sql`
      insert into ops_hub.inquiry_messages (inquiry_id, direction, sender_name, sender_contact, body, delivery_status, occurred_at)
      values (${created.id}, 'inbound', ${created.sender_name}, ${created.sender_contact}, ${created.body}, 'recorded', now())
    `;
    await sql`insert into ops_hub.audit_events (actor_id, action, target) values (${member.id}, 'inquiry:create', ${created.id})`;
    if (assigneeId && assigneeId !== member.id) {
      await notifyUsers([assigneeId], 'inquiry_assigned', '새 문의가 배정되었어요',
        '“' + created.subject + '” (' + created.sender_name + ')', '/#inquiries');
    }
    return json({ inquiry: created }, 201);
  }

  if (action === 'inquiry:sync-batch') {
    const items = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
    let added = 0, reopened = 0, updated = 0;
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const externalKey = cleanText(item.externalKey, 160);
      const channel = typeof item.channel === 'string' && inquiryChannels.has(item.channel) ? item.channel : 'komked_gmail';
      if (!externalKey) continue;
      const [existing] = await sql`select * from ops_hub.inquiries where external_key = ${externalKey}`;
      const lastInbound = typeof item.lastInboundAt === 'string' ? item.lastInboundAt : new Date().toISOString();
      const lastReply = typeof item.lastReplyAt === 'string' ? item.lastReplyAt : null;
      const hasOutboundAfterInbound = Boolean(item.hasOutboundAfterInbound);
      let inquiryId: string;
      if (!existing) {
        const [ins] = await sql`
          insert into ops_hub.inquiries
            (external_key, channel, channel_account, thread_id, sender_name, sender_contact, subject, body, summary, status, received_at, last_inbound_at, last_reply_at)
          values
            (${externalKey}, ${channel}, ${cleanText(item.channelAccount, 120)}, ${cleanText(item.threadId, 120)},
             ${cleanText(item.senderName, 80) || '발신자'}, ${cleanText(item.senderContact, 120)},
             ${cleanText(item.subject, 200) || '(제목 없음)'}, ${cleanText(item.body, 6000)},
             ${cleanText(item.body, 140)}, ${hasOutboundAfterInbound ? 'sent' : 'new'},
             ${typeof item.receivedAt === 'string' ? item.receivedAt : lastInbound}, ${lastInbound}, ${lastReply})
          returning id
        `;
        inquiryId = ins.id;
        added++;
      } else {
        inquiryId = existing.id;
        const newerInbound = new Date(lastInbound).getTime() > new Date(existing.last_inbound_at || 0).getTime() + 1000;
        let nextStatus = existing.status;
        if (newerInbound && ['sent', 'closed'].includes(existing.status) && !hasOutboundAfterInbound) {
          nextStatus = 'followup_needed';
          reopened++;
        } else if (hasOutboundAfterInbound && !['sent', 'closed'].includes(existing.status)) {
          nextStatus = 'sent';
        }
        await sql`
          update ops_hub.inquiries
          set body = ${cleanText(item.body, 6000) || existing.body},
              last_inbound_at = greatest(last_inbound_at, ${lastInbound}::timestamptz),
              last_reply_at = coalesce(${lastReply}::timestamptz, last_reply_at),
              status = ${nextStatus},
              updated_at = now()
          where id = ${inquiryId}
        `;
        updated++;
      }
      const msgs = Array.isArray(item.messages) ? item.messages.slice(0, 30) : [];
      for (const mRaw of msgs) {
        if (!mRaw || typeof mRaw !== 'object') continue;
        const m = mRaw as Record<string, unknown>;
        const extMsgId = cleanText(m.externalMessageId, 160);
        if (!extMsgId) continue;
        const dir = m.direction === 'outbound' ? 'outbound' : 'inbound';
        await sql`
          insert into ops_hub.inquiry_messages
            (inquiry_id, external_message_id, direction, sender_name, sender_contact, body, delivery_status, occurred_at)
          values
            (${inquiryId}, ${extMsgId}, ${dir}, ${cleanText(m.senderName, 80)}, ${cleanText(m.senderContact, 120)},
             ${cleanText(m.body, 6000)}, ${dir === 'outbound' ? 'sent' : 'recorded'},
             ${typeof m.occurredAt === 'string' ? m.occurredAt : lastInbound})
          on conflict (external_message_id) do nothing
        `;
      }
    }
    return json({ added, reopened, updated });
  }

  if (action === 'inquiry:reply-claim') {
    const id = typeof body.id === 'string' && uuidPattern.test(body.id) ? body.id : null;
    const replyBody = cleanText(body.replyBody, 6000);
    const confirmed = body.confirmed as Record<string, unknown> | undefined;
    if (!id || !replyBody || !confirmed) return json({ error: 'invalid_request' }, 400);
    return sql.begin(async tx => {
      const [inquiry] = await tx`select * from ops_hub.inquiries where id = ${id} for update`;
      if (!inquiry) return json({ error: 'not_found' }, 404);
      if (confirmed.contact !== inquiry.sender_contact || confirmed.channel !== inquiry.channel || confirmed.subject !== inquiry.subject) {
        return json({ error: 'recipient_changed' }, 409);
      }
      const [pending] = await tx`select id from ops_hub.inquiry_messages where inquiry_id = ${id} and delivery_status = 'pending_send' limit 1`;
      if (pending || ['sent', 'closed'].includes(inquiry.status) || inquiry.last_reply_at &&
          new Date(inquiry.last_reply_at).getTime() >= new Date(inquiry.last_inbound_at).getTime()) {
        return json({ error: 'reply_already_recorded_or_pending' }, 409);
      }
      const [attempt] = await tx`
        insert into ops_hub.inquiry_messages
          (inquiry_id, direction, sender_name, sender_contact, body, delivery_status, sent_by, occurred_at)
        values (${id}, 'outbound', ${member.display_name || member.username}, ${member.username}, ${replyBody}, 'pending_send', ${member.id}, now())
        returning id`;
      return json({ attemptId: attempt.id }, 201);
    });
  }

  if (action === 'inquiry:reply-record') {
    const id = typeof body.id === 'string' && uuidPattern.test(body.id) ? body.id : null;
    const attemptId = typeof body.attemptId === 'string' && uuidPattern.test(body.attemptId) ? body.attemptId : null;
    const deliveryStatus = ['sent', 'failed', 'manual_sent'].includes(String(body.deliveryStatus))
      ? String(body.deliveryStatus) : null;
    const deliveryError = cleanText(body.deliveryError, 300);
    const externalMessageId = cleanText(body.externalMessageId, 160) || null;
    if (!id || !attemptId || !deliveryStatus || deliveryStatus === 'sent' && !externalMessageId) return json({ error: 'invalid_request' }, 400);
    return sql.begin(async tx => {
      const [existing] = await tx`select * from ops_hub.inquiries where id = ${id} for update`;
      if (!existing) return json({ error: 'not_found' }, 404);
      const [attempt] = await tx`
        update ops_hub.inquiry_messages
        set delivery_status = ${deliveryStatus}, delivery_error = ${deliveryError},
            external_message_id = (select ${externalMessageId}::text where not exists
              (select 1 from ops_hub.inquiry_messages where external_message_id = ${externalMessageId}))
        where id = ${attemptId} and inquiry_id = ${id} and delivery_status = 'pending_send'
          and (sent_by = ${member.id} or ${body.reconciled === true && member.role === 'admin'})
        returning occurred_at, body`;
      if (!attempt) return json({ error: 'reply_not_pending' }, 409);
      const inboundAfterClaim = new Date(existing.last_inbound_at).getTime() > new Date(attempt.occurred_at).getTime();
      const nextStatus = inboundAfterClaim ? existing.status : deliveryStatus === 'failed' ? 'pending_approval' : 'sent';
      const [updated] = await tx`
        update ops_hub.inquiries
        set status = ${nextStatus}, ai_draft = ${attempt.body}, approved_by = ${member.id}, approved_at = now(),
            last_reply_at = case when ${deliveryStatus === 'failed'} then last_reply_at else ${attempt.occurred_at}::timestamptz end,
            updated_at = now()
        where id = ${id} returning *`;
      await tx`insert into ops_hub.audit_events (actor_id, action, target) values (${member.id}, ${'inquiry:reply:' + deliveryStatus}, ${id})`;
      return json({ inquiry: updated });
    });
  }

  if (action === 'inquiry:category-save') {
    if (!['admin', 'leader'].includes(member.role)) return json({ error: 'forbidden' }, 403);
    const id = cleanText(body.id, 40).toLowerCase().replace(/[^a-z0-9_-]/g, '_') || ('cat_' + Date.now());
    const label = cleanText(body.label, 60);
    const groupKey = ['house', 'ministry', 'donor', 'general'].includes(String(body.groupKey)) ? String(body.groupKey) : 'general';
    const defaultAssigneeId = typeof body.defaultAssigneeId === 'string' && uuidPattern.test(body.defaultAssigneeId) ? body.defaultAssigneeId : null;
    if (!label) return json({ error: 'invalid_request' }, 400);
    const [cat] = await sql`
      insert into ops_hub.inquiry_categories (id, label, group_key, default_assignee_id, updated_at)
      values (${id}, ${label}, ${groupKey}, ${defaultAssigneeId}, now())
      on conflict (id) do update set label = excluded.label, group_key = excluded.group_key,
        default_assignee_id = excluded.default_assignee_id, active = true, updated_at = now()
      returning *
    `;
    await sql`insert into ops_hub.audit_events (actor_id, action, target) values (${member.id}, 'inquiry:category-save', ${id})`;
    return json({ category: cat });
  }

  if (action === 'inquiry:knowledge-save') {
    if (!['admin', 'leader'].includes(member.role)) return json({ error: 'forbidden' }, 403);
    const id = typeof body.id === 'string' && uuidPattern.test(body.id) ? body.id : null;
    const title = cleanText(body.title, 120);
    const answerBody = cleanText(body.answerBody, 4000);
    const categoryId = typeof body.categoryId === 'string' && /^[a-z0-9_-]{2,40}$/.test(body.categoryId) ? body.categoryId : null;
    const sourceRef = cleanText(body.sourceRef, 200);
    const keywords = Array.isArray(body.keywords)
      ? body.keywords.map(k => cleanText(k, 30)).filter(Boolean).slice(0, 12)
      : cleanText(body.keywords, 300).split(/[,\s]+/).filter(Boolean).slice(0, 12);
    if (!title || !answerBody) return json({ error: 'invalid_request' }, 400);
    if (id) {
      const [row] = await sql`
        update ops_hub.inquiry_knowledge
        set category_id = ${categoryId}, title = ${title}, keywords = ${keywords}::text[],
            answer_body = ${answerBody}, source_ref = ${sourceRef}, updated_by = ${member.id}, updated_at = now()
        where id = ${id} returning *
      `;
      return row ? json({ item: row }) : json({ error: 'not_found' }, 404);
    }
    const [row] = await sql`
      insert into ops_hub.inquiry_knowledge (category_id, title, keywords, answer_body, source_ref, updated_by)
      values (${categoryId}, ${title}, ${keywords}::text[], ${answerBody}, ${sourceRef}, ${member.id})
      returning *
    `;
    await sql`insert into ops_hub.audit_events (actor_id, action, target) values (${member.id}, 'inquiry:knowledge-save', ${title})`;
    return json({ item: row }, 201);
  }

  if (action === 'inquiry:knowledge-delete') {
    if (!['admin', 'leader'].includes(member.role)) return json({ error: 'forbidden' }, 403);
    const id = typeof body.id === 'string' && uuidPattern.test(body.id) ? body.id : null;
    if (!id) return json({ error: 'invalid_request' }, 400);
    await sql`update ops_hub.inquiry_knowledge set active = false, updated_at = now() where id = ${id}`;
    return json({ deleted: true });
  }

  return json({ error: 'not_found' }, 404);
}

async function contacts(member: Omit<Member, 'approved'>, action: string, body: Record<string, unknown>) {
  if (action === 'contacts') {
    const records = await sql`
      select id, name, email, phone, donor_type, organization, support_type, tags, consent, last_contact_at, next_contact_at, notes, created_at
      from ops_hub.donor_contacts
      where created_by = ${member.id} or ${member.role === 'admin'} order by created_at desc, id limit 500`;
    return json({ contacts: records });
  }
  if (action === 'contact:notes' || action === 'contact:note') {
    const id = typeof body.id === 'string' && uuidPattern.test(body.id) ? body.id : null;
    if (!id) return json({ error: 'invalid_contact' }, 400);
    return sql.begin(async tx => {
      const [contact] = await tx`select id from ops_hub.donor_contacts
        where id = ${id} and (created_by = ${member.id} or ${member.role === 'admin'}) for share`;
      if (!contact) return json({ error: 'not_found' }, 404);
      if (action === 'contact:note') {
        const noteId = typeof body.noteId === 'string' && uuidPattern.test(body.noteId) ? body.noteId : null;
        const content = cleanText(body.note, 2000);
        if (!noteId || !content) return json({ error: 'invalid_request' }, 400);
        await tx`insert into ops_hub.donor_contact_notes (id, contact_id, author_id, body)
          values (${noteId}, ${id}, ${member.id}, ${content}) on conflict (id) do nothing`;
        const [saved] = await tx`select id from ops_hub.donor_contact_notes where id = ${noteId} and contact_id = ${id}
          and author_id = ${member.id} and body = ${content}`;
        if (!saved) return json({ error: 'invalid_request' }, 409);
      }
      const notes = await tx`select n.id, n.body, n.created_at, coalesce(m.display_name, m.username) as author_name
        from ops_hub.donor_contact_notes n left join ops_hub.members m on m.id = n.author_id
        where contact_id = ${id} order by n.created_at desc, n.id desc limit 50`;
      return json({ notes });
    });
  }
  if (action === 'contact:delete') {
    const id = typeof body.id === 'string' && uuidPattern.test(body.id) ? body.id : null;
    if (!id) return json({ error: 'invalid_contact' }, 400);
    const res = await sql`delete from ops_hub.donor_contacts where id = ${id} and (created_by = ${member.id} or ${member.role === 'admin'})`;
    if (res.count) await sql`insert into ops_hub.audit_events (actor_id, action, target) values (${member.id}, 'contact:delete', ${id})`;
    return res.count ? json({ deleted: true }) : json({ error: 'not_found' }, 404);
  }
  const { id } = body;
  const name = cleanName(body.name);
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const rawPhone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const phone = rawPhone.replace(/[(). -]/g, '');
  const donorType = typeof body.donorType === 'string' && ['individual', 'church', 'organization'].includes(body.donorType) ? body.donorType : 'individual';
  const organization = cleanText(body.organization, 80);
  const supportType = cleanText(body.supportType, 60);
  const tags = Array.isArray(body.tags) ? body.tags.map(t => cleanText(t, 24)).filter(Boolean).slice(0, 10) : [];
  const consent = body.consent === true;
  const lastContactAt = validIsoDate(body.lastContactAt) ? body.lastContactAt : '';
  const nextContactAt = validIsoDate(body.nextContactAt) ? body.nextContactAt : '';
  const notes = cleanText(body.notes, 1000);
  if (typeof id !== 'string' || !uuidPattern.test(id) || !name || (!email && !phone) ||
      (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) ||
      (rawPhone && (!/^\+?[0-9(). -]{5,40}$/.test(rawPhone) || !/^\+?\d{5,16}$/.test(phone)))) {
    return json({ error: 'invalid_contact' }, 400);
  }
  if (action === 'contact:update') {
    return sql.begin(async tx => {
      const [old] = await tx`select consent from ops_hub.donor_contacts where id = ${id} and (created_by = ${member.id} or ${member.role === 'admin'}) for update`;
      if (!old) return json({ error: 'not_found' }, 404);
      const [contact] = await tx`
        update ops_hub.donor_contacts
        set name = ${name}, email = ${email}, phone = ${phone}, donor_type = ${donorType}, organization = ${organization},
            support_type = ${supportType}, tags = ${tags}::text[], consent = coalesce(${typeof body.consent === 'boolean' ? consent : null}::boolean, consent),
            last_contact_at = ${lastContactAt}, next_contact_at = ${nextContactAt}, notes = ${notes}, updated_at = now()
        where id = ${id} and (created_by = ${member.id} or ${member.role === 'admin'})
        returning id, name, email, phone, donor_type, organization, support_type, tags, consent, last_contact_at, next_contact_at, notes, created_at
      `;
      if (old.consent !== contact.consent) await tx`insert into ops_hub.audit_events (actor_id, action, target) values (${member.id}, ${contact.consent ? 'contact:consent:granted' : 'contact:consent:revoked'}, ${id})`;
      return json({ contact });
    });
  }
  return await sql.begin(async tx => {
    const inserted = await tx`
      insert into ops_hub.donor_contacts (id, created_by, name, email, phone, donor_type, organization, support_type, tags, consent, last_contact_at, next_contact_at, notes)
      values (${id}, ${member.id}, ${name}, ${email}, ${phone}, ${donorType}, ${organization}, ${supportType}, ${tags}::text[], ${consent}, ${lastContactAt}, ${nextContactAt}, ${notes})
      on conflict (id) do nothing returning id`;
    const [contact] = await tx`
      select id, name, email, phone, donor_type, organization, support_type, tags, consent, last_contact_at, next_contact_at, notes, created_at
      from ops_hub.donor_contacts where id = ${id} and created_by = ${member.id}`;
    if (!contact) return json({ error: 'invalid_contact' }, 409);
    if (inserted.length) await tx`insert into ops_hub.audit_events (actor_id, action, target) values (${member.id}, 'contact:add', ${id})`;
    return json({ contact }, inserted.length ? 201 : 200);
  });
}

Deno.serve(async req => {
  try {
    if (!await authorized(req)) return json({ error: 'forbidden' }, 403);
    const url = new URL(req.url);
    const action = url.searchParams.get('action');
    const headerToken = req.headers.get('x-ops-session');
    if (action === 'blob') {
      const member = await memberFor(headerToken);
      return member ? await blob(req, url, member) : json({ error: 'sign_in_required' }, 401);
    }
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') return json({ error: 'invalid_request' }, 400);
    if (['bootstrap', 'signup', 'login'].includes(action ?? '')) {
      const { username, password } = body;
      if (!validUsername(username) || !validPassword(password)) return json({ error: 'invalid_request' }, 400);
      if (action === 'login') return await login(username, password, body.tokenHash);
      if (action === 'signup') {
        if (username === 'komked') return json({ error: 'unavailable' }, 409);
        if (!await throttle('signup', 30)) return json({ error: 'rate_limited' }, 429);
        const name = cleanName(body.displayName);
        if (!name && body.displayName !== undefined) return json({ error: 'invalid_name' }, 400);
        return await createMember(username, password, 'member', false, name);
      }
      const [existing] = await sql`select id from ops_hub.members where role = 'admin' limit 1`;
      if (username !== 'komked' || existing) return json({ error: 'unavailable' }, 409);
      const storage = await supabase('/storage/v1/bucket', post({
        id: bucket, name: bucket, public: false, file_size_limit: 4 * 1024 * 1024,
      }));
      if (!storage.ok) {
        const error = await storage.json().catch(() => ({}));
        if (storage.status !== 409 && !['Duplicate', 'ResourceAlreadyExists'].includes(error.error)) {
          return json({ error: 'storage_failed' }, 502);
        }
      }
      return await createMember(username, password, 'admin', true, cleanName(body.displayName));
    }
    if (action === 'logout' && typeof headerToken === 'string' && hexPattern.test(headerToken)) {
      await sql`delete from ops_hub.sessions where token_hash = ${headerToken}`;
      return json({ signedOut: true });
    }
    const member = await memberFor(headerToken);
    if (!member) return json({ error: 'sign_in_required' }, 401);
    if (action === 'password') {
      const { password, newPassword } = body;
      if (typeof password !== 'string' || !validPassword(newPassword)) return json({ error: 'invalid_request' }, 400);
      if (!await throttle('login:' + member.username, 8)) return json({ error: 'rate_limited' }, 429);
      const current = await supabase('/auth/v1/token?grant_type=password', post({
        email: mail(member.username), password,
      }), publicKey);
      if (!current.ok) return json({ error: 'invalid_credentials' }, 401);
      const { access_token, user } = await current.json();
      if (user?.id !== member.id) return json({ error: 'forbidden' }, 403);
      const update = await supabase('/auth/v1/admin/users/' + member.id, {
        ...post({ password: newPassword }), method: 'PUT',
      });
      await supabase('/auth/v1/logout?scope=global', {
        method: 'POST', headers: { Authorization: 'Bearer ' + access_token },
      }, publicKey).catch(() => null);
      if (!update.ok) return json({ error: 'service_unavailable' }, 503);
      await sql`delete from ops_hub.sessions where user_id = ${member.id}`;
      return json({ changed: true });
    }
    if (action === 'identity') return json({ member });
    if (action === 'members' || action === 'approval' || action === 'member:create' || action === 'member:update' || action === 'profile') {
      return await manage(member, action, body);
    }
    if (action === 'query') return await query(member, body.operation, body.args);
    if (action === 'tasks') {
      const includeDeleted = Boolean(body.includeDeleted);
      const [tasks, people] = await Promise.all([
        includeDeleted
          ? sql`select t.id, t.owner_id, t.assignee_id, t.project_id, t.status, t.priority, t.requester_id, t.details, t.done, t.completed_at, t.deleted_at, t.updated_at
                from ops_hub.personal_tasks t
                where t.deleted_at is null or t.owner_id = ${member.id} or ${member.role === 'admin'}
                order by t.updated_at desc limit 500`
          : sql`select t.id, t.owner_id, t.assignee_id, t.project_id, t.status, t.priority, t.requester_id, t.details, t.done, t.completed_at, t.deleted_at, t.updated_at
                from ops_hub.personal_tasks t where t.deleted_at is null
                order by t.updated_at desc limit 500`,
        sql`select m.id, m.username, m.display_name, m.role, coalesce(p.work_status, 'available') as work_status, coalesce(p.status_note, '') as status_note
            from ops_hub.members m left join ops_hub.member_profiles p on p.user_id = m.id
            where m.approved and m.display_name is not null order by m.display_name, m.username`,
      ]);
      return json({ tasks, people, account: { id: member.id, username: member.username, displayName: member.display_name, role: member.role } });
    }
    if (action === 'task:save') return await saveTask(member, body);
    if (action === 'task:bulk' || action === 'task:comments' || action === 'task:comment') return await taskExtraActions(member, action, body);
    if (action?.startsWith('project:')) return await projectActions(member, action, body);
    if (action?.startsWith('event:')) return await eventActions(member, action, body);
    if (action?.startsWith('notification:')) return await notificationActions(member, action, body);
    if (action === 'os:profile' || action === 'os:profile:save') return await osProfileActions(member, action, body);
    if (['message:pin', 'message:edit', 'message:set-project', 'receipt:meta', 'receipt:admin-list', 'receipt:workflow', 'receipt:resubmit', 'search'].includes(action ?? '')) {
      return await osExtraActions(member, action!, body);
    }
    if (action && ['contacts', 'contact:add', 'contact:update', 'contact:delete', 'contact:notes', 'contact:note'].includes(action)) {
      return await contacts(member, action, body);
    }
    if (action?.startsWith('inquiry:')) return await inquiryActions(member, action, body);
    if (action?.startsWith('push:')) return await pushActions(member, action, body);
    if (action === 'calendar') {
      const [row] = await sql`select snapshot, updated_at from ops_hub.calendar_snapshot where singleton`;
      return json({ snapshot: row?.snapshot ?? null, updatedAt: row?.updated_at ?? null });
    }
    return json({ error: 'not_found' }, 404);
  } catch (error) {
    console.error('Ops Hub operation failed', error instanceof Error ? error.name : 'Error');
    return json({ error: 'service_unavailable' }, 503);
  }
});
