import postgres from 'npm:postgres@3.4.9';
import { timingSafeEqual } from 'node:crypto';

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
type Role = 'member' | 'admin';
type Member = { id: string; username: string; role: Role; approved: boolean; display_name: string | null };

function cleanName(value: unknown) {
  if (typeof value !== 'string') return null;
  const name = value.normalize('NFC').trim().replace(/\s+/g, ' ');
  return /^[\p{L}\p{M}\p{N} .·'’-]{1,60}$/u.test(name) && !['팀 공통', '팀 일정'].includes(name) ? name : null;
}

function validRole(role: unknown): role is Role {
  return role === 'member' || role === 'admin';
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

const receiptColumns = 'id, title, paid_date, payer, account_group, account_section, account_item, description, media_type, created_at, reviewed_at, sync_state';
const statements = {
  'receipt:get': `select ${receiptColumns} from ops_hub.receipts where owner_id = $1 and id = $2`,
  'receipt:list': `select ${receiptColumns} from ops_hub.receipts where owner_id = $1 order by created_at desc, id desc`,
  'receipt:add': `insert into ops_hub.receipts (owner_id, id, title, payer, paid_date, account_group, account_section, account_item, description, media_type, created_at, sync_state)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending') on conflict (owner_id,id) do nothing`,
  'receipt:review': 'update ops_hub.receipts set reviewed_at = $1 where owner_id = $2 and id = $3',
  'receipt:sync:claim': `update ops_hub.receipts set sync_state = 'syncing', sync_started_at = $3::bigint
    where owner_id = $1 and id = $2 and (sync_state in ('pending','retry') or (sync_state = 'syncing' and sync_started_at < $3::bigint - 120000))`,
  'receipt:sync:finish': `update ops_hub.receipts set sync_state = $4, sync_started_at = null
    where owner_id = $1 and id = $2 and sync_started_at = $3 and sync_state = 'syncing'`,
  'message:list': 'select id, author, body, created_at from ops_hub.messages order by created_at desc, id desc limit 41',
  'message:before': 'select id, author, body, created_at from ops_hub.messages where (created_at,id) < ($1,$2) order by created_at desc, id desc limit 41',
  'message:exists': 'select 1 as present from ops_hub.messages where id = $1',
  'message:add': 'insert into ops_hub.messages (id, author_id, author, body, created_at) values ($1,$2,$3,$4,$5) on conflict (id) do nothing',
  'message:get': 'select id, author, body, created_at from ops_hub.messages where id = $1 and author_id = $2',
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

async function saveTask(member: Omit<Member, 'approved'>, body: Record<string, unknown>) {
  const { id, done, task, ownerId = member.id } = body;
  if (typeof id !== 'string' || !/^komked-personal-task:[a-f0-9-]{36}$/.test(id) || typeof done !== 'boolean' ||
      typeof ownerId !== 'string' || !uuidPattern.test(ownerId)) return json({ error: 'invalid_request' }, 400);
  if (task === undefined) {
    const result = await sql`update ops_hub.personal_tasks t set done = ${done}
      where t.owner_id = ${ownerId} and t.id = ${id} and ${accessibleTask(member)}`;
    return result.count ? json({ saved: true }) : json({ error: 'not_found' }, 404);
  }
  if (!task || typeof task !== 'object' || ownerId !== member.id) return json({ error: 'invalid_request' }, 400);
  const { id: taskId, title, area, assignee, assigneeId, dueDate, createdAt } = task as Record<string, unknown>;
  const due = typeof dueDate === 'string' ? new Date(dueDate + 'T00:00:00Z') : new Date(NaN);
  if (taskId !== id || typeof title !== 'string' || !title.trim() || title.length > 120 || typeof area !== 'string' ||
      !['운영', '소통', '재정', '기타'].includes(area) || typeof assignee !== 'string' || !assignee.trim() || assignee.length > 60 ||
      !Number.isFinite(due.getTime()) || due.toISOString().slice(0, 10) !== dueDate || typeof createdAt !== 'number' || !Number.isSafeInteger(createdAt) ||
      (assigneeId != null && (typeof assigneeId !== 'string' || !uuidPattern.test(assigneeId)))) {
    return json({ error: 'invalid_request' }, 400);
  }
  const people = assigneeId ? await sql`select id, display_name from ops_hub.members
    where id = ${assigneeId} and approved and display_name is not null`
    : await sql`select id, display_name from ops_hub.members where approved and display_name = ${assignee} limit 2`;
  if (assigneeId && !people.length) return json({ error: 'invalid_assignee' }, 400);
  const assigned = people.length === 1 ? people[0] : null;
  await sql`insert into ops_hub.personal_tasks (owner_id, id, details, done, assignee_id)
    values (${member.id}, ${id}, ${sql.json({ id, title, area, assignee: assigned?.display_name ?? assignee, dueDate, createdAt })}, ${done}, ${assigned?.id ?? null})
    on conflict (owner_id, id) do nothing`;
  return json({ saved: true });
}

async function contacts(member: Omit<Member, 'approved'>, action: string, body: Record<string, unknown>) {
  if (action === 'contacts') {
    const records = await sql`select id, name, email, phone, created_at from ops_hub.donor_contacts
      where created_by = ${member.id} or ${member.role === 'admin'} order by created_at desc, id limit 500`;
    return json({ contacts: records });
  }
  const { id } = body;
  const name = cleanName(body.name);
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  if (typeof id !== 'string' || !uuidPattern.test(id) || !name || (!email && !phone) ||
      (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) ||
      (phone && (!/^\+?[0-9(). -]{5,40}$/.test(phone) || phone.replace(/\D/g, '').length < 5))) {
    return json({ error: 'invalid_contact' }, 400);
  }
  return await sql.begin(async tx => {
    const inserted = await tx`insert into ops_hub.donor_contacts (id, created_by, name, email, phone)
      values (${id}, ${member.id}, ${name}, ${email}, ${phone}) on conflict (id) do nothing returning id`;
    const [contact] = await tx`select id, name, email, phone, created_at from ops_hub.donor_contacts where id = ${id} and created_by = ${member.id}`;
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
      const [tasks, people] = await Promise.all([
        sql`select t.id, t.owner_id, t.assignee_id, t.details, t.done from ops_hub.personal_tasks t where ${accessibleTask(member)}`,
        sql`select id, username, display_name from ops_hub.members where approved and display_name is not null order by display_name, username`,
      ]);
      return json({ tasks, people, account: { id: member.id, displayName: member.display_name } });
    }
    if (action === 'task:save') return await saveTask(member, body);
    if (action === 'contacts' || action === 'contact:add') return await contacts(member, action, body);
    if (action === 'calendar') {
      const [row] = await sql`select snapshot from ops_hub.calendar_snapshot where singleton`;
      return json({ snapshot: row?.snapshot ?? null });
    }
    return json({ error: 'not_found' }, 404);
  } catch (error) {
    console.error('Ops Hub operation failed', error instanceof Error ? error.name : 'Error');
    return json({ error: 'service_unavailable' }, 503);
  }
});
