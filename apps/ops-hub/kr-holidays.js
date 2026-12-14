(() => {
  // 대한민국 공식 공휴일 및 대체공휴일 데이터 (연도별 확장 가능 구조)
  const FIXED_HOLIDAYS = {
    '01-01': '신정',
    '03-01': '삼일절',
    '05-05': '어린이날',
    '06-06': '현충일',
    '08-15': '광복절',
    '10-03': '개천절',
    '10-09': '한글날',
    '12-25': '성탄절',
  };

  // 음력 공휴일·대체공휴일·법정 선거일 (대한민국 관공서의 공휴일에 관한 규정 기준)
  const YEARLY_HOLIDAYS = {
    2025: {
      '2025-01-27': '임시공휴일',
      '2025-01-28': '설날 연휴',
      '2025-01-29': '설날',
      '2025-01-30': '설날 연휴',
      '2025-03-03': '삼일절 대체공휴일',
      '2025-05-05': '어린이날·부처님오신날',
      '2025-05-06': '대체공휴일',
      '2025-06-03': '대통령 선거일',
      '2025-10-05': '추석 연휴',
      '2025-10-06': '추석',
      '2025-10-07': '추석 연휴',
      '2025-10-08': '추석 대체공휴일',
    },
    2026: {
      '2026-02-16': '설날 연휴',
      '2026-02-17': '설날',
      '2026-02-18': '설날 연휴',
      '2026-03-02': '삼일절 대체공휴일',
      '2026-05-24': '부처님오신날',
      '2026-05-25': '부처님오신날 대체공휴일',
      '2026-06-03': '전국동시지방선거',
      '2026-08-17': '광복절 대체공휴일',
      '2026-09-24': '추석 연휴',
      '2026-09-25': '추석',
      '2026-09-26': '추석 연휴',
      '2026-10-05': '개천절 대체공휴일',
    },
    2027: {
      '2027-02-06': '설날 연휴',
      '2027-02-07': '설날',
      '2027-02-08': '설날 연휴',
      '2027-02-09': '설날 대체공휴일',
      '2027-05-13': '부처님오신날',
      '2027-08-16': '광복절 대체공휴일',
      '2027-09-14': '추석 연휴',
      '2027-09-15': '추석',
      '2027-09-16': '추석 연휴',
      '2027-10-04': '개천절 대체공휴일',
      '2027-10-11': '한글날 대체공휴일',
      '2027-12-27': '성탄절 대체공휴일',
    },
    2028: {
      '2028-01-26': '설날 연휴',
      '2028-01-27': '설날',
      '2028-01-28': '설날 연휴',
      '2028-04-12': '국회의원 선거일',
      '2028-05-02': '부처님오신날',
      '2028-10-02': '추석 연휴',
      '2028-10-03': '개천절·추석',
      '2028-10-04': '추석 연휴',
      '2028-10-05': '추석 대체공휴일',
    },
  };

  // Custom runtime overrides (e.g. newly designated temporary holidays)
  const CUSTOM_HOLIDAYS = {};

  function getHolidayName(isoDate) {
    if (typeof isoDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '';
    if (CUSTOM_HOLIDAYS[isoDate]) return CUSTOM_HOLIDAYS[isoDate];
    const year = Number(isoDate.slice(0, 4));
    if (YEARLY_HOLIDAYS[year]?.[isoDate]) return YEARLY_HOLIDAYS[year][isoDate];
    return FIXED_HOLIDAYS[isoDate.slice(5)] || '';
  }

  function holidaysInMonth(ym) {
    if (typeof ym !== 'string' || !/^\d{4}-\d{2}$/.test(ym)) return [];
    const [year, month] = ym.split('-').map(Number);
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const list = [];
    for (let d = 1; d <= days; d++) {
      const iso = ym + '-' + String(d).padStart(2, '0');
      const name = getHolidayName(iso);
      if (name) list.push({ date: iso, name });
    }
    return list;
  }

  window.komkedHolidays = Object.freeze({
    get: getHolidayName,
    inMonth: holidaysInMonth,
    register(isoDate, name) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(isoDate) && typeof name === 'string' && name.trim()) {
        CUSTOM_HOLIDAYS[isoDate] = name.trim();
      }
    },
  });
})();
