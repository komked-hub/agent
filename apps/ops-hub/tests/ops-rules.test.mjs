import assert from 'node:assert/strict';
import test from 'node:test';
import '../ops-rules.js';

const { taskSummary, inquiryMatches, inquiryMetrics, receiptState, receiptMatches, donorMatches, csvCell, checkKakaoCsv, meetingTask } = globalThis.komkedOpsRules;

test('dashboard and board count co-assigned open work and omit completed or deleted work', () => {
  const rows = [
    { id: 'a', coAssignees: ['me'], dueDate: '2026-12-13' },
    { id: 'b', ownerId: 'other', dueDate: '2026-12-14' },
    { id: 'c', ownerId: 'me', dueDate: '2026-12-13', status: 'done' },
    { id: 'd', ownerId: 'me', dueDate: '2026-12-13', deletedAt: 1 },
  ];
  const mine = taskSummary(rows, '2026-12-14', 'me');
  assert.deepEqual(mine.overdue.map(row => row.id), ['a']);
  assert.equal(mine.done, 1);
  assert.deepEqual(taskSummary(rows, '2026-12-14').today.map(row => row.id), ['b']);
});

test('drafted inquiries are unanswered but remain outside the approval queue', () => {
  const now = Date.parse('2026-12-14T00:00:00Z');
  const drafted = { status: 'ai_drafted', received_at: '2026-12-12T23:00:00Z' };
  assert.equal(inquiryMatches(drafted, 'pending_approval', now), false);
  assert.equal(inquiryMatches(drafted, 'stale', now), true);
  assert.equal(inquiryMatches({ ...drafted, status: 'sent' }, 'stale', now), false);
  assert.equal(inquiryMatches({ received_at: '2026-12-13T16:00:00Z' }, 'today', now), true);
});

test('inquiry response time excludes missing and invalid delivery times and separates closure from actual replies', () => {
  const now = Date.parse('2026-12-14T00:00:00Z');
  const received_at = '2026-12-12T23:00:00Z';
  const rows = [
    { received_at, status: 'sent', first_reply_at: '2026-12-12T23:30:00Z' },
    { received_at, status: 'closed', first_reply_at: null },
    { received_at, status: 'new', first_reply_at: '2026-12-11T23:30:00Z' },
  ];
  assert.deepEqual(inquiryMetrics(rows, now), { total: 3, answered: 2, stale: 1, responseCount: 1, percent: 67, averageMinutes: 30 });
  assert.equal(inquiryMetrics(rows.slice(1), now).averageMinutes, null);
  assert.equal(inquiryMetrics([], now).percent, null);
});

test('receipt filters apply workflow status and project while preserving legacy reviewed dates', () => {
  assert.equal(receiptState({ reviewed_at: 12 }), 'approved');
  assert.equal(receiptState({ reviewed_at: 12, workflow_status: 'settled' }), 'settled');
  assert.equal(receiptMatches({ workflow_status: 'needs_info', project_id: 'p', merchant: '가상 점포' }, { status: 'needs_info', project: 'p', query: '점포' }), true);
  assert.equal(receiptMatches({ workflow_status: 'needs_info', project_id: 'p' }, { status: 'pending' }), false);
  assert.equal(receiptMatches({ workflow_status: 'settled', project_id: 'other' }, { status: 'settled', project: 'p' }), false);
});

test('donor exports require explicit consent and escape spreadsheet formulas', () => {
  const yes = { consent: true, phone: '01000000001', organization: '가상 기관' };
  assert.equal(donorMatches(yes, { query: '기관', consent: 'yes' }), true);
  assert.equal(donorMatches({ consent: false }, { consent: 'yes' }), false);
  assert.equal(donorMatches({}, { consent: 'yes' }), false);
  assert.equal(csvCell(' =1+1'), `"' =1+1"`);
  assert.equal(csvCell('가상 "쉼표," 값'), '"가상 ""쉼표,"" 값"');
});

test('Kakao preflight reads quoted lines and excludes refusals, prior sends and duplicates', () => {
  const input = '\uFEFF이름,문자 내용,발송상태,수신동의\r\n가상 A,"첫 줄, 다음\n둘째 줄",,동의\r\n가상 A,중복,,동의\n가상 B,제외,,거부\n가상 C,이미 완료,완료,동의';
  const result = checkKakaoCsv(input, 'message');
  assert.deepEqual(result.previews, [{ name: '가상 A', body: '첫 줄, 다음\n둘째 줄' }]);
  assert.equal(result.duplicate, 1);
  assert.equal(result.excluded, 2);
  assert.deepEqual(checkKakaoCsv('이름,문자 내용,발송상태\n가상 A,문구,', 'message').missing, ['수신동의']);
  assert.throws(() => checkKakaoCsv('이름,문자 내용\n가상 A,"미완성', 'message'), /malformed_csv/);
});

test('meeting notes resolve each deadline against the Korean reference date and leave missing information blank', () => {
  const today = '2026-12-14';
  const roster = [{ id: 'a', display_name: '김가온' }, { id: 'b', display_name: '박여름' }];
  assert.deepEqual(['김가온은 12월 23일까지 자료 전달', '박여름은 내일 안내문 검토'].map(line => meetingTask(line, today, roster).dueDate), ['2026-12-23', '2026-12-15']);
  assert.equal(meetingTask('김가온은 이번 주 금요일 회의', today, roster).dueDate, '2026-12-18');
  assert.equal(meetingTask('박여름은 다음 주 월요일 검토', today, roster).dueDate, '2026-12-21');
  assert.equal(meetingTask('담당자 확인 예정', today, roster).assigneeId, '');
  assert.equal(meetingTask('김가온은 2월 30일 회의', today, roster).dueDate, '');
  assert.equal(meetingTask('김가온은 보고서 검토', today, roster).dueDate, '');
});
