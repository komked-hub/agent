(() => {
  const closedInquiry = new Set(['sent', 'closed']);
  const seoulDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' });
  const taskOpen = task => !task.deletedAt && !task.done && task.status !== 'done';
  const taskMine = (task, id) => Boolean(task.mine || id && (
    task.ownerId === id || task.assigneeId === id || task.coAssignees?.includes(id)
  ));

  function taskSummary(tasks, today, owner) {
    const list = tasks.filter(task => !task.deletedAt && (!owner || taskMine(task, owner)));
    const open = list.filter(taskOpen);
    return { list, open, done: list.length - open.length,
      overdue: open.filter(task => task.dueDate && task.dueDate < today),
      today: open.filter(task => task.dueDate === today) };
  }

  function inquiryMatches(item, filter, now = Date.now()) {
    const open = !closedInquiry.has(item.status);
    if (filter === 'unanswered') return open;
    if (filter === 'answered') return !open;
    if (filter === 'pending_approval') return item.status === 'pending_approval';
    if (filter === 'stale') return open && now - Date.parse(item.last_inbound_at || item.received_at) >= 86_400_000;
    if (filter === 'today') {
      const received = Date.parse(item.received_at);
      return Number.isFinite(received) && seoulDay.format(received) === seoulDay.format(now);
    }
    return true;
  }

  function inquiryMetrics(rows, now = Date.now()) {
    const answered = rows.filter(row => inquiryMatches(row, 'answered', now)).length;
    const stale = rows.filter(row => inquiryMatches(row, 'stale', now)).length;
    const durations = rows.map(row => Date.parse(row.first_reply_at) - Date.parse(row.received_at))
      .filter(duration => Number.isFinite(duration) && duration >= 0);
    return { total: rows.length, answered, stale, responseCount: durations.length,
      percent: rows.length ? Math.round(100 * answered / rows.length) : null,
      averageMinutes: durations.length ? Math.round(durations.reduce((sum, duration) => sum + duration, 0) / durations.length / 60_000) : null };
  }

  const receiptLabels = Object.freeze({ draft: '임시저장', submitted: '제출 완료', pending: '검토 대기', in_review: '검토 중',
    needs_info: '보완 요청', approved: '승인 완료', rejected: '반려', settled: '정산 완료' });
  const receiptState = row => Object.hasOwn(receiptLabels, row.workflow_status) ? row.workflow_status : row.reviewed_at ? 'approved' : 'pending';
  function receiptMatches(row, { query = '', status = '', project = '' } = {}) {
    const needle = query.trim().toLowerCase();
    return (!status || receiptState(row) === (status === 'reviewed' ? 'approved' : status)) &&
      (!project || row.project_id === project) && (!needle || [row.title, row.description, row.merchant, row.payer, row.submitter_name]
        .some(value => String(value ?? '').toLowerCase().includes(needle)));
  }

  function donorMatches(record, { query = '', type = '', consent = '' } = {}) {
    const needle = query.trim().toLowerCase();
    return (!type || (record.donor_type || 'individual') === type) &&
      (!consent || (consent === 'yes' ? record.consent === true : record.consent !== true)) &&
      (!needle || [record.name, record.phone, record.email, record.organization, ...(record.tags || [])]
        .some(value => String(value ?? '').toLowerCase().includes(needle)));
  }

  function csvCell(value) {
    const text = String(value ?? '');
    const safe = /^\s*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  }

  function parseCsv(text) {
    const rows = [];
    let row = [], cell = '', quoted = false, afterQuote = false;
    const endCell = () => { row.push(cell.trim()); cell = ''; afterQuote = false; };
    const endRow = () => { endCell(); if (row.some(Boolean)) rows.push(row); row = []; };
    const value = text.replace(/^\ufeff/, '');
    for (let index = 0; index < value.length; index++) {
      const ch = value[index];
      if (quoted) {
        if (ch === '"' && value[index + 1] === '"') { cell += '"'; index++; }
        else if (ch === '"') { quoted = false; afterQuote = true; }
        else cell += ch;
      } else if (ch === ',') endCell();
      else if (ch === '\r' || ch === '\n') { endRow(); if (ch === '\r' && value[index + 1] === '\n') index++; }
      else if (ch === '"' && !cell.trim() && !afterQuote) { cell = ''; quoted = true; }
      else if (ch === '"' || afterQuote && !/\s/.test(ch)) throw new Error('malformed_csv');
      else cell += ch;
    }
    if (quoted) throw new Error('malformed_csv');
    if (row.length || cell) endRow();
    return rows;
  }

  function checkKakaoCsv(text, kind) {
    const [header = [], ...rows] = parseCsv(text);
    const columns = kind === 'message' ? ['이름', '문자 내용', '발송상태', '수신동의'] : ['이름', '전화번호', '카카오톡 ID', '친구추가'];
    const missing = columns.filter(label => !header.includes(label));
    let duplicate = 0, invalid = 0, excluded = 0;
    const seen = new Set(), previews = [];
    const field = (row, label) => row[header.indexOf(label)] || '';
    for (const row of rows) {
      const name = field(row, '이름');
      const phone = field(row, '전화번호').replace(/[().\s-]/g, '');
      const kakaoId = field(row, '카카오톡 ID');
      const body = field(row, '문자 내용');
      const key = kakaoId || phone || name;
      const status = field(row, kind === 'message' ? '발송상태' : '친구추가');
      const valid = Boolean(name && (!phone || /^\+?\d{9,16}$/.test(phone)) && (kind === 'message' ? body : kakaoId || phone));
      if (!valid) invalid++;
      else if (kind === 'message' && field(row, '수신동의') !== '동의' || status) excluded++;
      else if (seen.has(key)) duplicate++;
      else { seen.add(key); previews.push({ name, body }); }
    }
    return { total: rows.length, missing, duplicate, invalid, excluded, previews };
  }

  function dueDate(text, reference) {
    const base = new Date(reference + 'T00:00:00Z');
    const explicit = text.match(/(?<!\d)(?:(\d{4})\s*년\s*)?(\d{1,2})\s*월\s*(\d{1,2})\s*일|(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/);
    if (explicit) {
      const year = Number(explicit[1] || explicit[4] || base.getUTCFullYear());
      const month = Number(explicit[2] || explicit[5]), day = Number(explicit[3] || explicit[6]);
      const date = new Date(Date.UTC(year, month - 1, day));
      return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : '';
    }
    const weekday = text.match(/(이번|다음)\s*주\s*([월화수목금토일])요일/);
    if (weekday) {
      const index = '월화수목금토일'.indexOf(weekday[2]);
      base.setUTCDate(base.getUTCDate() - (base.getUTCDay() + 6) % 7 + index + (weekday[1] === '다음' ? 7 : 0));
    } else if (/모레/.test(text)) base.setUTCDate(base.getUTCDate() + 2);
    else if (/내일/.test(text)) base.setUTCDate(base.getUTCDate() + 1);
    else if (!/오늘/.test(text)) return '';
    return base.toISOString().slice(0, 10);
  }

  function meetingTask(line, today, roster) {
    const named = line.match(/^([^:：]{2,24})[:：]\s*(.+)$/) || line.match(/^([가-힣]{2,10}?)(?:은|는|이|가)\s+(.+)$/);
    const provided = named?.[1].trim() || '';
    const matches = provided ? roster.filter(member => member.display_name === provided || member.username === provided) : [];
    return { source: line, title: (named?.[2] || line).trim().slice(0, 120), provided,
      assigneeId: matches.length === 1 ? matches[0].id : '', dueDate: dueDate(line, today) };
  }

  globalThis.komkedOpsRules = Object.freeze({ taskOpen, taskMine, taskSummary, inquiryMatches, inquiryMetrics, receiptLabels,
    receiptState, receiptMatches, donorMatches, csvCell, checkKakaoCsv, meetingTask });
})();
