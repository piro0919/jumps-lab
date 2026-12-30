import { beforeAll, describe, expect, it } from 'vitest';
import { eventBests } from '@/lib/bests';
import { calendarDays, storableRange } from '@/lib/calendar';
import { competitionResults } from '@/lib/competition-results';
import {
  type AttemptInput,
  listBestMarks,
  listCompetitionAttempts,
  listCompetitions,
  listCompetitionsBetween,
  listRecentAttempts,
  listRecordedDays,
  type Target,
} from '@/lib/data';
import { addDays } from '@/lib/dates';
import { EVENTS, type JumpEvent } from '@/lib/events';
import { addProfile, query } from './seed';

/**
 * 画面が要る分だけを読む問い合わせが、全期間を読んで画面の側で選んでいたとき（2026-12-30 まで）と
 * 同じ答えになること。読む行を SQL で絞ると、画面は動いたまま数字や印だけが欠けるので、全部を読んだ答えと並べて比べる
 */

type Row = Pick<AttemptInput, 'day' | 'event' | 'kind' | 'markM' | 'windMs'>;

/** 種（seed）で決まる乱数（mulberry32）。落ちた組を同じ値でもう一度出せるように */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function insertAttempts(userId: string, rows: Row[]) {
  await query(
    `insert into attempt ("userId", day, event, kind, "markM", "windMs", note, "createdAt")
     select $1, day, event, kind, "markM", "windMs", 'note', now() + n * interval '1 second'
       from unnest($2::date[], $3::text[], $4::text[], $5::numeric[], $6::numeric[])
            with ordinality as r (day, event, kind, "markM", "windMs", n)`,
    [
      userId,
      rows.map((r) => r.day),
      rows.map((r) => r.event),
      rows.map((r) => r.kind),
      rows.map((r) => r.markM),
      rows.map((r) => r.windMs),
    ],
  );
}

/** 全期間の試技を1本ずつ（絞る前の読み方） */
async function everyAttempt(userId: string) {
  const rows = await query<{
    id: string;
    day: string;
    event: JumpEvent;
    kind: 'practice' | 'competition';
    markM: string;
    windMs: string | null;
  }>(
    `select id, to_char(day, 'YYYY-MM-DD') as day, event, kind, "markM", "windMs"
       from attempt where "userId" = $1 order by day, "createdAt"`,
    [userId],
  );
  return rows.map((r) => ({
    ...r,
    markM: Number(r.markM),
    windMs: r.windMs === null ? null : Number(r.windMs),
  }));
}

const addMeet = (userId: string, name: string, day: string, startTime: string | null = null) =>
  query(`insert into competition ("userId", name, day, "startTime") values ($1, $2, $3, $4)`, [
    userId,
    name,
    day,
    startTime,
  ]);

const addDayLogs = (userId: string, days: string[]) =>
  query(`insert into day_log ("userId", day) select $1, unnest($2::date[])`, [userId, days]);

describe('ベストになりうる記録（listBestMarks）', () => {
  const noTarget: Target = {
    manualPbM: null,
    manualSbM: null,
    manualSbSeason: null,
    manualPracticeBestM: null,
    seasonGoalM: null,
  };

  /** 全部を読んだときと、絞って読んだときの、全種目のベスト */
  async function both(userId: string, today: string, startMonth: number, target = noTarget) {
    const [all, marks] = await Promise.all([
      everyAttempt(userId),
      listBestMarks(userId, today, startMonth),
    ]);
    const bests = (rows: Parameters<typeof eventBests>[0]) =>
      EVENTS.map((event) => eventBests(rows, event, target, today, startMonth));
    return { before: bests(all), after: bests(marks), rows: marks.length };
  }

  it('追い風参考・風速なし・同じ記録・シーズンの境目を、全部を読んだときと同じに数える', async () => {
    const userId = await addProfile();
    const meet = { event: 'long_jump', kind: 'competition' } as const;
    await insertAttempts(userId, [
      // 2.0 ちょうどは公認、2.1 は参考。どちらも練習なら数える
      { ...meet, day: '2026-04-01', markM: 6.5, windMs: 2 },
      { ...meet, day: '2026-05-01', markM: 7.9, windMs: 2.1 },
      { ...meet, day: '2026-03-31', markM: 6.8, windMs: null },
      { ...meet, day: '2026-03-31', markM: 6.8, windMs: -1.2 },
      { ...meet, day: '2027-03-31', markM: 6.6, windMs: 0 },
      { ...meet, day: '2027-04-01', markM: 6.7, windMs: 0 },
      { ...meet, kind: 'practice', day: '2026-06-01', markM: 7.1, windMs: 3.5 },
      // 公認の記録が1本も無い種目
      { ...meet, event: 'triple_jump', day: '2026-05-01', markM: 13.2, windMs: 2.4 },
      // 0.1mm までの記録
      { ...meet, event: 'high_jump', day: '2026-05-01', markM: 1.8542, windMs: null },
    ]);

    const april = await both(userId, '2026-10-11', 4);
    expect(april.after).toEqual(april.before);
    expect(april.after).toEqual([
      { pbM: 1.8542, sbM: 1.8542, practiceBestM: null },
      { pbM: 6.8, sbM: 6.6, practiceBestM: 7.1 },
      { pbM: null, sbM: null, practiceBestM: null },
      { pbM: null, sbM: null, practiceBestM: null },
    ]);
  });

  it('手で入れたベストとの比べ方も同じ。記録が無くても、ほかの人の記録があっても同じ', async () => {
    const [userId, other, empty] = await Promise.all([addProfile(), addProfile(), addProfile()]);
    const row = { event: 'long_jump', kind: 'competition', windMs: 1 } as const;
    await insertAttempts(userId, [{ ...row, day: '2026-05-01', markM: 6.5 }]);
    await insertAttempts(other, [{ ...row, day: '2026-05-01', markM: 8 }]);
    const target: Target = {
      seasonGoalM: null,
      manualPbM: 6.9,
      manualSbM: 6.4,
      manualSbSeason: 2026,
      manualPracticeBestM: 6.2,
    };
    const mine = await both(userId, '2026-10-11', 1, target);
    const none = await both(empty, '2026-10-11', 1, target);
    expect([mine.after, none.after]).toEqual([mine.before, none.before]);
    expect(mine.after[1]).toEqual({ pbM: 6.9, sbM: 6.5, practiceBestM: 6.2 });
  });

  it('でたらめな記録の束でも、どの月始まりでも同じ。読む行は1種目4行まで', async () => {
    const cases: (Awaited<ReturnType<typeof both>> & { startMonth: number })[] = [];
    // 1人ずつ（まとめて入れると接続の上限に当たる）
    for (let i = 0; i < 24; i += 1) {
      const next = random(i + 1);
      const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
      const userId = await addProfile();
      await insertAttempts(
        userId,
        Array.from({ length: 5 + i * 8 }, () => ({
          day: addDays('2024-01-01', Math.floor(next() * 1100)),
          event: pick(EVENTS),
          kind: pick(['practice', 'competition'] as const),
          // 同じ記録が何度も出るよう、刻みを粗くする
          markM: 4 + Math.floor(next() * 20) / 10,
          windMs: pick([null, -2, 0, 1.9, 2, 2.1, 4]),
        })),
      );
      const startMonth = (i % 12) + 1;
      const today = addDays('2025-12-25', Math.floor(next() * 370));
      cases.push({ ...(await both(userId, today, startMonth)), startMonth });
    }
    expect(cases.map((c) => c.after)).toEqual(cases.map((c) => c.before));
    // 物差しが空振りしていない（PB と SB の違う組がある）
    expect(cases.some((c) => c.before.some((b) => b.sbM !== null && b.sbM !== b.pbM))).toBe(true);
    expect(Math.max(...cases.map((c) => c.rows))).toBeLessThanOrEqual(EVENTS.length * 4);
  });
});

describe('カレンダーの印（listRecordedDays・listCompetitionsBetween）', () => {
  // 2026-08-01 から 2027-04 の終わりまで、試技・体調・大会の日をばらばらに置く
  const FIRST = '2026-08-01';
  const SPAN = 270;
  let userId: string;
  let recorded: Set<string>;
  let meets: Set<string>;

  beforeAll(async () => {
    const other = await addProfile();
    userId = await addProfile();
    const next = random(7);
    const attemptDays: string[] = [];
    const logDays: string[] = [];
    const meetDays: string[] = [];
    for (let i = 0; i < SPAN; i += 1) {
      const day = addDays(FIRST, i);
      if (next() < 0.4) attemptDays.push(day);
      if (next() < 0.3) logDays.push(day);
      if (next() < 0.1) meetDays.push(day);
    }
    const jump = { event: 'long_jump', kind: 'practice', markM: 6, windMs: null } as const;
    // 同じ日に2本入れても印は1つ
    await insertAttempts(
      userId,
      attemptDays.flatMap((day) => [
        { ...jump, day },
        { ...jump, day },
      ]),
    );
    await Promise.all([
      insertAttempts(other, [{ ...jump, day: '2026-10-05' }]),
      addDayLogs(userId, logDays),
      query(`insert into competition ("userId", name, day) select $1, 'Meet', unnest($2::date[])`, [
        userId,
        meetDays,
      ]),
    ]);
    recorded = new Set([...attemptDays, ...logDays]);
    meets = new Set(meetDays);
  });

  const MONTHS = [
    '2026-07',
    '2026-08',
    '2026-09',
    '2026-10',
    '2026-11',
    '2026-12',
    '2027-01',
    '2027-02',
    '2027-03',
    '2027-04',
    '2027-05',
  ];
  const views = MONTHS.flatMap((month) => ([0, 1] as const).map((start) => ({ month, start })));

  it('並べるどのマスも、全期間を読んだときと同じ印になる（前後の月の日と、月と年の境目も）', async () => {
    const shown = await Promise.all(
      views.map(async ({ month, start }) => {
        const days = calendarDays(month, start);
        const { from, to } = storableRange(days);
        const [narrow, competitions] = await Promise.all([
          listRecordedDays(userId, from, to),
          listCompetitionsBetween(userId, from, to),
        ]);
        const dots = new Set(narrow);
        const trophies = new Set(competitions.map((c) => c.day));
        return days.map((day) => [day, dots.has(day), trophies.has(day)]);
      }),
    );
    expect(shown).toEqual(
      views.map(({ month, start }) =>
        calendarDays(month, start).map((day) => [day, recorded.has(day), meets.has(day)]),
      ),
    );
  });

  it('並べる日の外は読まない', async () => {
    const days = calendarDays('2026-10', 0);
    const { from, to } = storableRange(days);
    const read = await listRecordedDays(userId, from, to);
    expect(read.length).toBeGreaterThan(0);
    expect(read.filter((day) => !days.includes(day))).toEqual([]);
    expect(new Set(read).size).toBe(read.length);
  });

  it('アドレスに打たれた端の月（0000-01・0001-01・9999-12）でも落ちない', async () => {
    const ranges = ['0000-01', '0000-12', '0001-01', '9999-12'].map((month) =>
      storableRange(calendarDays(month, 1)),
    );
    const reads = await Promise.all(
      ranges.flatMap(({ from, to }) => [
        listRecordedDays(userId, from, to),
        listCompetitionsBetween(userId, from, to),
      ]),
    );
    expect(reads.flat()).toEqual([]);
  });
});

describe('大会の試技と大会の名前', () => {
  let userId: string;

  beforeAll(async () => {
    const other = await addProfile();
    userId = await addProfile();
    const meet = { event: 'long_jump', kind: 'competition' } as const;
    await insertAttempts(userId, [
      { ...meet, day: '2026-05-01', markM: 6.5, windMs: 1 },
      { ...meet, day: '2026-05-01', markM: 6.9, windMs: 2.4 },
      { ...meet, day: '2026-05-01', event: 'triple_jump', markM: 13.1, windMs: 0 },
      // 大会の日の練習の試技と、大会を入れていない日の「大会」の試技
      { ...meet, day: '2026-05-01', kind: 'practice', markM: 7, windMs: 0 },
      { ...meet, day: '2026-06-01', markM: 6.4, windMs: 0 },
      { ...meet, day: '2026-07-01', markM: 6.6, windMs: null },
    ]);
    // 同じ日に2つ。開始の早い方の名前を出す。開始の無い大会は後ろ
    await addMeet(userId, 'No time', '2026-05-01');
    await addMeet(userId, 'Afternoon', '2026-05-01', '13:00');
    await addMeet(userId, 'Morning', '2026-05-01', '09:00');
    await addMeet(userId, 'Summer', '2026-07-01');
    await addMeet(userId, 'Coming', '2027-01-10');
    await addMeet(other, 'Not mine', '2026-06-01');
  });

  it('大会ごとの試技と結果は、全部を読んだときと同じ。メモと、大会の無い日の試技は読まない', async () => {
    const [all, narrow, competitions] = await Promise.all([
      everyAttempt(userId),
      listCompetitionAttempts(userId),
      listCompetitions(userId),
    ]);
    // 画面は大会のある日の分だけを出す
    const shown = (attempts: typeof narrow) => {
      const results = competitionResults(attempts);
      return competitions.map(({ day }) => ({
        results: results.get(day) ?? [],
        attempts: attempts.filter((a) => a.kind === 'competition' && a.day === day),
      }));
    };
    expect(shown(narrow)).toEqual(shown(all));
    expect(narrow.map((a) => [a.day, a.markM])).toEqual([
      ['2026-05-01', 6.5],
      ['2026-05-01', 6.9],
      ['2026-05-01', 13.1],
      ['2026-07-01', 6.6],
    ]);
    expect(narrow.filter((a) => 'note' in a)).toEqual([]);
  });

  it('直近の試技に、大会として入れたものだけ、その日の開始の早い大会の名前が付く', async () => {
    const recent = await listRecentAttempts(userId, 'long_jump', 10);
    expect(recent.map((a) => [a.day, a.markM, a.meet])).toEqual([
      ['2026-07-01', 6.6, 'Summer'],
      ['2026-06-01', 6.4, null],
      ['2026-05-01', 7, null],
      ['2026-05-01', 6.9, 'Morning'],
      ['2026-05-01', 6.5, 'Morning'],
    ]);
  });
});
