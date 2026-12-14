const sheetChannelLabels = {'naverCafe': '네이버카페', 'naverBlog': '네이버블로그', 'website': '홈페이지', 'archive': '아카이브', 'kakaoRoom': '카톡방', 'komkomHouse': '콤콤하우스', 'komkedChannel': '채널(콤케드)', 'houseChannel': '채널(콤하)'};
const navPageCatalog = [
  { id: 'home', label: '대시보드', icon: '⌂' },
  { id: 'inquiries', label: '통합 문의', icon: '✉' },
  { id: 'tasks', label: '업무 보드', icon: '✓' },
  { id: 'projects', label: '프로젝트', icon: '◫' },
  { id: 'calendar', label: '팀 캘린더', icon: '▦' },
  { id: 'kkh', label: '콤콤하우스', icon: '⌂' },
  { id: 'crm', label: '후원자 관리', icon: '♡' },
  { id: 'finance', label: '재정', icon: '▤' },
  { id: 'team', label: '팀원 현황', icon: '◎' },
  { id: 'communication', label: '소통', icon: '◌' },
  { id: 'kakao', label: '카카오톡 운영', icon: '✦' },
  { id: 'channels', label: '채널 성과', icon: '↗' },
  { id: 'analytics', label: '통합 분석', icon: '▥' },
];

function defaultNavLayout() {
  return {
    top: navPageCatalog.map(item => item.id),
    drawer: [],
  };
}

function normalizedNavLayout(input) {
  const valid = new Set(navPageCatalog.map(item => item.id));
  const seen = new Set();
  const top = [];
  const drawer = [];
  for (const id of Array.isArray(input?.top) ? input.top : []) {
    if (typeof id === 'string' && valid.has(id) && !seen.has(id)) {
      seen.add(id);
      top.push(id);
    }
  }
  for (const id of Array.isArray(input?.drawer) ? input.drawer : []) {
    if (typeof id === 'string' && valid.has(id) && !seen.has(id)) {
      seen.add(id);
      drawer.push(id);
    }
  }
  for (const item of navPageCatalog) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      top.push(item.id);
    }
  }
  return { top, drawer };
}

const editorPages = {
  home: {
    label: '대시보드',
    icon: '⌂',
    placement: 'primary',
    description: '오늘 일정, 진행 중인 업무와 영수증 상태를 확인하세요.',
    heading: '운영 대시보드',
    groups: {
      homeStats: { label: '상단 요약 카드', layout: 'stats', hint: '대시보드 맨 위 4칸 요약 지표입니다.', items: {
        'work-summary': '진행 중인 업무', 'receipt-summary': '검토할 영수증',
        'schedule-summary': '오늘 일정', 'message-summary': '팀 메시지',
      } },
      homePanels: { label: '아래 카드', layout: 'panels', hint: '요약 카드 아래에 2열로 배치되는 상세 패널입니다.', items: {
        'schedule-panel': '오늘의 일정', 'task-panel': '내 업무',
        'message-panel': '팀 메시지', 'receipt-panel': '영수증 검토함',
      } },
    },
  },
  communication: {
    label: '소통', icon: '◌', placement: 'drawer',
    heading: '소통', description: '팀에 메시지를 남기고 댓글로 이야기해요.',
    groups: { communicationMain: { label: '페이지 섹션', layout: 'stack', hint: '소통 화면의 작성창과 피드 순서를 바꿀 수 있습니다.', items: { composer: '메시지 남기기', feed: '팀 메시지', sheetLog: '시트 소통 기록' } } },
    message: { field: '메시지', placeholder: '', action: '메시지 올리기', template: '' },
  },
  finance: {
    label: '재정', icon: '▤', placement: 'drawer',
    heading: '재정', description: '영수증을 등록하고 제출 정보와 사진을 확인하세요.',
    groups: { financeMain: { label: '페이지 섹션', layout: 'stack', hint: '영수증 검토함 영역의 제목과 표시 여부를 관리합니다.', items: { inbox: '영수증 검토함' } } },
  },
  calendar: {
    label: '팀 캘린더', icon: '▦', placement: 'primary',
    heading: '캘린더', description: '날짜를 누르면 일정이 바로 열려요.',
    groups: {
      calendarMain: { label: '페이지 섹션', layout: 'split', hint: '달력과 선택한 날짜의 일정 패널 배치 순서를 조정합니다.', items: { month: null, 'day-agenda': null } },
      calendarAgenda: { label: '날짜별 일정 카드', layout: 'stack', hint: '오른쪽 일정 패널 안에 표시되는 하루/주요 일정 카드입니다.', items: { daily: '하루 일정', major: '주요 일정' } },
    },
  },
  tasks: {
    label: '업무 보드', icon: '✓', placement: 'primary',
    heading: '업무 보드', description: '할 일을 추가하고 완료 상태를 확인하세요.',
    groups: { tasksMain: { label: '페이지 섹션', layout: 'stack', hint: '진행 중/완료 업무 목록 영역입니다.', items: { list: '내 업무 목록' } } },
  },
  team: {
    label: '팀원 현황', icon: '◉', placement: 'primary',
    heading: '팀원 현황', description: '팀원별 일정 수와 업무 집중도를 비교해 오늘의 협업 가능 시간과 업무 배분을 확인하세요.',
    groups: { teamMain: { label: '페이지 섹션', layout: 'stack', hint: '팀원별 오늘 일정 카드 목록입니다.', items: { members: '팀원 일정' } } },
  },
  analytics: {
    label: '분석', icon: '▥', placement: 'drawer',
    heading: '분석', description: '운영 현황 지표를 모아보는 공간이에요.',
    groups: {
      analyticsMain: { label: '페이지 섹션', layout: 'stack', hint: '요약 지표 블록과 운영 요약 카드의 배치입니다.', items: { stats: null, overview: '운영 요약' } },
      analyticsStats: { label: '요약 지표', layout: 'stats', hint: '분석 상단에 가로 4칸으로 표시되는 핵심 수치입니다.', items: { open: '열린 업무', done: '완료한 업무', pending: '검토 대기', events: '예정된 일정' } },
    },
  },
  kkh: {
    label: '콤콤하우스', icon: '⌂', placement: 'drawer',
    heading: '콤콤하우스 통합 운영 대시보드', description: 'KKH · 한국선교사자녀교육개발원(KOMKED)',
    groups: {
      kkhMain: { label: '운영 현황', layout: 'stack', hint: '지점 선택 아래의 각 영역을 배치합니다.', items: {
        'house-stats': null, 'house-charts': null, 'house-rooms': null, 'house-list': '입주현황 및 신청 응답',
      } },
    },
  },
  crm: {
    label: '후원자 관리', icon: '♡', placement: 'drawer',
    heading: '후원자 관리', description: '후원자 연락처를 등록하고 확인하세요.',
    groups: { crmMain: { label: '페이지 섹션', layout: 'stack', hint: '후원자 연락처 등록 및 목록 카드입니다.', items: { overview: '후원자 연락처' } } },
  },
  channels: {
    label: '채널 성과', icon: '↗', placement: 'drawer',
    heading: '채널 성과', description: 'Google 시트에 기록된 11개 채널의 성과를 비교하세요.',
    groups: {
      channelsMain: { label: '페이지 섹션', layout: 'stack', hint: '상단 채널 카드 묶음과 하단 기록 내역의 순서를 바꿉니다.', items: { summaries: null, history: '기록 내역' } },
      channelCards: { label: '채널 카드', layout: 'channels', hint: '가로 3열로 배치되는 채널별 성과 요약 카드입니다.', items: { youtube: 'YouTube', instagram: 'Instagram', stibee: '스티비', ...sheetChannelLabels } },
    },
  },
};

const editorItemLabels = {
  month: '월간 달력', 'day-agenda': '선택 날짜의 일정', stats: '요약 지표', summaries: '채널 카드',
  'house-stats': '입주 요약', 'house-charts': '운영 규모와 입주자 구성', 'house-rooms': '호실 배치도와 상세 정보',
};

const editorItemInfo = {
  'house-stats': { hint: '선택한 지점의 운영 현황과 전체 누적 인원입니다.', sample: '호실 · 신청 · 입주 · 가동률' },
  'house-charts': { hint: '연도별 성장 추이와 현재 거주자 구성입니다.', sample: '연도별 막대그래프 · 신분별 도넛 차트' },
  'house-rooms': { hint: '호실별 상태와 선택한 호실의 계약 정보입니다.', sample: '호실 배치도 · 계약 기간 · 상태 변경' },
  'house-list': { hint: '검색과 상태별 필터를 지원하는 목록입니다.', sample: '지점 · 호실 · 입주자 표기 · 운영 상태' },
  'work-summary': { hint: '열린 업무 건수와 오늘 마감 수를 표시합니다.', sample: '2건 · 오늘 마감' },
  'receipt-summary': { hint: '검토가 필요한 영수증 건수를 표시합니다.', sample: '검토 대기 건수' },
  'schedule-summary': { hint: '오늘 한국 시간 기준 일정 건수를 표시합니다.', sample: '오늘 일정 수' },
  'message-summary': { hint: '팀 소통에 등록된 메시지 수를 표시합니다.', sample: '메시지 · 댓글' },
  'schedule-panel': { hint: '오늘 예정된 팀 일정을 한눈에 보여줍니다.', sample: '오늘 일정 목록 · 캘린더 바로가기' },
  'task-panel': { hint: '먼저 처리할 내 업무 체크리스트를 보여줍니다.', sample: '할 일 체크리스트 · 업무 전체 보기' },
  'message-panel': { hint: '최근 팀 메시지와 댓글을 요약해 보여줍니다.', sample: '최근 남긴 이야기' },
  'receipt-panel': { hint: '최근 제출된 영수증 사진과 검토 상태입니다.', sample: '확인할 사진과 제출 정보' },
  composer: { hint: '새 팀 메시지를 작성하고 올리는 입력 영역입니다.', sample: '메시지 입력창 · 게시 버튼' },
  feed: { hint: '팀원들이 올린 메시지와 댓글 목록입니다.', sample: '팀 메시지 피드 · 새로고침' },
  inbox: { hint: '영수증 검색, 상태 필터, 검토 목록이 표시됩니다.', sample: '검색 · 상태 필터 · 영수증 목록' },
  month: { hint: '월간 달력 그리드입니다. 제목 없이 위치·표시만 조정합니다.', sample: '일 · 월 · 화 · 수 · 목 · 금 · 토 달력' },
  'day-agenda': { hint: '날짜를 눌렀을 때 옆에 열리는 일정 영역입니다.', sample: '선택 날짜 헤더 · 하루/주요 일정' },
  daily: { hint: '선택한 날짜의 하루 일정을 원본 시트 링크와 함께 보여줍니다.', sample: '하루 일정 목록 · 원본 시트' },
  major: { hint: '선택한 날짜의 주요 일정을 원본 시트 링크와 함께 보여줍니다.', sample: '주요 일정 목록 · 원본 시트' },
  list: { hint: '진행 중/완료 2단 보드 형태로 업무를 표시합니다.', sample: '진행 중 컬럼 · 완료 컬럼' },
  members: { hint: '팀원별 오늘 일정 카드를 3열 그리드로 표시합니다.', sample: '팀원별 일정 카드 목록' },
  stats: { hint: '아래 4개의 요약 지표 카드를 감싸는 상단 영역입니다.', sample: '열린 업무 · 완료 · 검토 대기 · 일정' },
  overview: { hint: '페이지의 주요 안내 또는 연락처 관리 영역입니다.', sample: '핵심 내용 카드' },
  open: { hint: '현재 진행 중인 내 업무 수입니다.', sample: '진행 중 건수' },
  done: { hint: '완료 처리한 내 업무 수입니다.', sample: '완료 건수' },
  pending: { hint: '검토 대기 중인 내 영수증 수입니다.', sample: '검토 대기 건수' },
  events: { hint: '이번 달 남은 예정 일정 수입니다.', sample: '남은 일정 수' },
  summaries: { hint: '시트에 기록된 채널별 성과 카드입니다.', sample: '11개 채널 요약 카드 묶음' },
  history: { hint: '접었다 펼치는 이전 기간 채널 기록 내역입니다.', sample: '채널 필터 · 이전 기록 목록' },
  youtube: { hint: 'YouTube 구독자, 조회수, 발행 영상 요약 카드입니다.', sample: '조회수 · 구독자 · YouTube Studio' },
  instagram: { hint: 'Instagram 팔로워, 도달, 반응 요약 카드입니다.', sample: '팔로워 · 도달 · Meta 인사이트' },
  stibee: { hint: '스티비 뉴스레터 구독자, 오픈율 요약 카드입니다.', sample: '구독자 · 오픈율 · 스티비 관리자' },
};

const channelMetrics = {
  ...Object.fromEntries(Object.entries(sheetChannelLabels).map(([key, label]) => [key, {
    label, sheetOnly:true,
    metrics: { audience:'구독자·팔로워', posts:'전체 게시글', uploads:'월 발행 콘텐츠', views:'월 조회·방문 수' },
  }])),
  youtube: {
    label: 'YouTube', url: 'https://studio.youtube.com/',
    metrics: { views: '조회수', average: '게시글당 평균 조회수', subscribers: '구독자 수', uploads: '기간 발행 영상', posts: '누적 게시물' },
  },
  instagram: {
    label: 'Instagram', url: 'https://business.facebook.com/',
    metrics: { views: '조회수', followers: '팔로워 수', reach: '도달 계정', interactions: '콘텐츠 반응', uploads: '기간 발행 게시물', posts: '누적 게시물' },
  },
  stibee: {
    label: '스티비', url: 'https://stibee.com/',
    metrics: { subscribers: '구독자 수', sends: '기간 발행 수', posts: '누적 발행 수', openRate: '오픈율 (%)', clickRate: '클릭률 (%)' },
  },
};

function defaultPageLayout(page) {
  const schema = editorPages[page];
  return {
    nav: schema.label,
    heading: schema.heading,
    description: schema.description,
    groups: Object.fromEntries(Object.entries(schema.groups).map(([name, group]) => [
      name, Object.entries(group.items).map(([id, title]) => ({ id, title, visible: true })),
    ])),
    notes: [],
    ...(schema.message ? { message: { ...schema.message } } : {}),
  };
}

function normalizedPageLayout(page, input) {
  const defaults = defaultPageLayout(page);
  const schema = editorPages[page];
  const text = (value, otherwise, max) => typeof value === 'string' ? value.trim().slice(0, max) : otherwise;
  function required(value, otherwise) { return text(value, otherwise, 80) || otherwise; }
  const renameDonorDefault = value => page === 'crm' && ['관계 관리', '관계 관리 공간'].includes(value) ? undefined : value;
  return {
    nav: required(renameDonorDefault(input?.nav), defaults.nav),
    heading: required(renameDonorDefault(input?.heading), defaults.heading),
    description: text(input?.description, defaults.description, 220),
    groups: Object.fromEntries(Object.entries(defaults.groups).map(([name, base]) => {
      const raw = Array.isArray(input?.groups?.[name]) ? input.groups[name] : [];
      const items = new Map(base.map(item => [item.id, item]));
      const result = [];
      for (const item of raw) {
        const original = items.get(item?.id);
        if (!original) continue;
        result.push({
          ...original,
          title: original.title === null ? null : required(renameDonorDefault(item.title), original.title),
          visible: item.visible !== false,
        });
        items.delete(item.id);
      }
      result.push(...items.values());
      return [name, result];
    })),
    notes: (Array.isArray(input?.notes) ? input.notes : []).slice(0, 8)
      .map(note => ({ title: text(note?.title, '', 80), body: text(note?.body, '', 1000) }))
      .filter(note => note.title || note.body),
    ...(schema.message ? { message: {
      field: required(input?.message?.field, defaults.message.field),
      placeholder: text(input?.message?.placeholder, defaults.message.placeholder, 180),
      action: required(input?.message?.action, defaults.message.action),
      template: text(input?.message?.template, defaults.message.template, 1000),
    } } : {}),
  };
}
