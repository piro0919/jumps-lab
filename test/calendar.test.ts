import { describe, expect, it } from 'vitest';
import { calendarDays, storableRange } from '@/lib/calendar';
import { ISO_MONTH_END, todayIn } from '@/lib/dates';

describe('calendarDays', () => {
  it('月の1日がある週の頭から末日がある週の終わりまで。週の始まりで変わる', () => {
    // 2026-10-01 は木曜、31 日は土曜
    const sunday = calendarDays('2026-10', 0);
    const monday = calendarDays('2026-10', 1);
    expect([sunday[0], sunday.at(-1), sunday.length]).toEqual(['2026-09-27', '2026-10-31', 35]);
    expect([monday[0], monday.at(-1), monday.length]).toEqual(['2026-09-28', '2026-11-01', 35]);
  });

  it('ちょうど4週の月（2026-02、日曜始まり）は前後の月の日を並べない', () => {
    const days = calendarDays('2026-02', 0);
    expect([days[0], days.at(-1), days.length]).toEqual(['2026-02-01', '2026-02-28', 28]);
  });

  it('日本では月の変わり目の UTC 15 時から次の月になる', () => {
    const range = (now: string) =>
      storableRange(calendarDays(todayIn('Asia/Tokyo', new Date(now)).slice(0, ISO_MONTH_END), 0));
    expect(range('2026-12-31T14:59:59Z')).toEqual({ from: '2026-11-29', to: '2027-01-02' });
    expect(range('2026-12-31T15:00:00Z')).toEqual({ from: '2026-12-27', to: '2027-02-06' });
  });
});

describe('storableRange', () => {
  it('DB に書けない日付（0000 年と 10000 年）を範囲に入れない', () => {
    expect(storableRange(calendarDays('0001-01', 0)).from).toBe('0001-01-01');
    expect(storableRange(calendarDays('9999-12', 0)).to).toBe('9999-12-31');
    expect(storableRange(calendarDays('0000-06', 0))).toEqual({
      from: '0001-01-01',
      to: '0001-01-01',
    });
  });
});
