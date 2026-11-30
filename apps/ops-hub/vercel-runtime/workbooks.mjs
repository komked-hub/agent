import ExcelJS from 'exceljs';
import { calendarMonth } from './calendar-snapshot.mjs';

const seoulDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
});
const seoulTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
const syncStates = { pending: '연결 대기', syncing: '동기화 중', retry: '다시 시도 필요', synced: '기록 완료' };

async function data(gateway, action, payload) {
  const reply = await gateway.call(action, payload);
  if (!reply.ok) throw new Error('Workbook source unavailable');
  return reply.json();
}

function sheet(book, title, columns, rows) {
  const page = book.addWorksheet(title, { views: [{ state: 'frozen', ySplit: 1 }] });
  page.columns = columns.map(([header, width]) => ({ header, width }));
  page.addRows(rows);
  page.autoFilter = { from: 'A1', to: { row: 1, column: columns.length } };
  const header = page.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF253689' } };
}

function receiptRows(receipts) {
  return receipts.map(row => [row.paid_date, row.payer, row.account_group, row.account_section, row.account_item,
    row.description, row.title, seoulTime.format(row.created_at), row.reviewed_at ? '검토 완료' : '검토 대기', syncStates[row.sync_state] ?? '확인되지 않음']);
}

export async function workbookDownload(gateway, identity, financeOnly) {
  const today = seoulDate.format(new Date());
  const receipts = data(gateway, 'query', { operation: 'receipt:list', args: [identity.id] });
  const book = new ExcelJS.Workbook();
  book.creator = 'KOMKED Ops';
  let ledger;
  if (financeOnly) ({ results: ledger } = await receipts);
  else {
    const [{ results }, { tasks, people }, calendar] = await Promise.all([
      receipts, data(gateway, 'tasks'), data(gateway, 'calendar').catch(() => null),
    ]);
    ledger = results;
    const month = today.slice(0, 7);
    const agenda = calendar?.snapshot && calendarMonth(calendar.snapshot, month);
    const daily = agenda?.daily.events.filter(event => event.date >= today) ?? [];
    const major = agenda?.major.events.filter(event => event.end >= today) ?? [];
    const taskRows = tasks.filter(row => row.details);
    sheet(book, '운영 요약', [['항목', 28], ['값', 18], ['범위', 34]], [
      ['작성일 (한국 시간)', today, ''],
      ['진행 중 업무', taskRows.filter(row => !row.done).length, '내 업무 목록'],
      ['완료 업무', taskRows.filter(row => row.done).length, '내 업무 목록'],
      ['검토 대기 영수증', ledger.filter(row => !row.reviewed_at).length, '내 영수증'],
      ['예정된 일정', agenda ? daily.length + major.length : '데이터 연결 필요', '오늘부터 이번 달 말까지'],
    ]);
    const names = new Map(people.map(person => [person.id, person.display_name]));
    sheet(book, '내 업무 목록', [['업무', 46], ['분류', 16], ['담당자', 24], ['캘린더 표시일', 20], ['상태', 16]],
      taskRows.map(({ details, assignee_id, done }) => [details.title, details.area,
        names.get(assignee_id) ?? details.assignee, details.dueDate, done ? '완료' : '진행 중']));
    if (agenda) sheet(book, '예정 일정', [['시작일', 16], ['종료일', 16], ['구분', 16], ['담당·분류', 22], ['내용', 52]], [
      ...daily.map(event => [event.date, event.date, '하루 일정', event.label, event.title]),
      ...major.map(event => [event.start, event.end, '주요 일정', event.label, event.title]),
    ]);
  }
  sheet(book, '내 영수증', [['결제일', 15], ['결제자', 16], ['관', 16], ['항', 16], ['목·세목', 28], ['사용 목적', 38],
    ['파일명', 45], ['등록 시각 (한국 시간)', 26], ['검토 상태', 15], ['공용 장부 기록', 20]], receiptRows(ledger));
  const buffer = await book.xlsx.writeBuffer();
  const name = (financeOnly ? 'KOMKED-영수증-' : 'KOMKED-운영-분석-') + today + '.xlsx';
  return new Response(buffer, { headers: {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name),
  } });
}
