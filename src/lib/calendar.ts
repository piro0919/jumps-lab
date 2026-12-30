import { isDay, ISO_DAY_END, ISO_MONTH_END, ISO_MONTH_START, ISO_YEAR_END } from '@/lib/dates';

export const DAYS_PER_WEEK = 7;

/**
 * 記録のカレンダーに並べる日（YYYY-MM-DD）。月の1日がある週の頭から、月の末日がある週の終わりまで
 * （前の月と次の月の日も入る）。month は YYYY-MM、weekStart は週の始まり（0 が日曜、1 が月曜）
 */
export function calendarDays(month: string, weekStart: 0 | 1): string[] {
  const first = `${month}-01T00:00:00Z`;
  const daysInMonth = new Date(
    Date.UTC(
      Number(month.slice(0, ISO_YEAR_END)),
      Number(month.slice(ISO_MONTH_START, ISO_MONTH_END)),
      0,
    ),
  ).getUTCDate();
  // 月の1日より前に並べる前の月の日の数
  const leading = (new Date(first).getUTCDay() - weekStart + DAYS_PER_WEEK) % DAYS_PER_WEEK;
  const weeks = Math.ceil((leading + daysInMonth) / DAYS_PER_WEEK);
  return Array.from({ length: weeks * DAYS_PER_WEEK }, (_, i) => {
    const date = new Date(first);
    date.setUTCDate(1 - leading + i);
    return date.toISOString().slice(0, ISO_DAY_END);
  });
}

/** DB の date に書ける最初の日。0000 年は無い（1年の前は紀元前1年） */
const FIRST_STORABLE_DAY = '0001-01-01';

/**
 * days（古い順）の頭と終わりを、DB に渡せる日の範囲で返す。?month=0000-01 や 9999-12 と打たれると、
 * 並べる日に DB が読めない日付が入り、そのまま渡すと画面が落ちる
 */
export function storableRange(days: string[]): { from: string; to: string } {
  const storable = days.filter((day) => isDay(day) && day >= FIRST_STORABLE_DAY);
  return {
    from: storable[0] ?? FIRST_STORABLE_DAY,
    to: storable[storable.length - 1] ?? FIRST_STORABLE_DAY,
  };
}
