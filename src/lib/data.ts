import 'server-only';
import { MEMBER_RECENT_DAYS } from '@/lib/comments';
import { addDays, seasonOf, seasonStart, todayIn } from '@/lib/dates';
import { COMMENTS_PER_DAY } from '@/lib/limits';
import { db } from '@/lib/db';
import { type JumpEvent, WIND_AIDED_OVER_MS } from '@/lib/events';
import {
  DETAIL_KEYS,
  EMPTY_DETAILS,
  type AttemptDetails,
  type DetailKey,
} from '@/lib/attempt-details';
import type { HeightSeries } from '@/lib/height-series';
import type { InjuryStatus } from '@/lib/injury';
import type { Locale } from '@/i18n/locales';
import type { ReminderRow } from '@/lib/meet-reminder';
import type { Menu, MenuLevel } from '@/lib/menu';
import type { PushSubscriptionJSON as PushTarget } from '@piro0919/next-push/server';
import { consenterFor, declaredFromBirthdate } from '@/lib/guardian';
import { JOINT_USE_VERSION } from '@/lib/joint-use';
import { FLAG_WINDOW_DAYS, rosterFlags } from '@/lib/teams';
import type { Grade, Plan, TeamPlan } from '@/lib/profile-options';
import type { Units } from '@/lib/units';
import { fromMs, toMarks, toMs, type MarkName, type Marks } from '@/lib/video-marks';
import type { Angle, AngleKind, AngleName, Point } from '@/lib/video-angles';
import type { Weather } from '@/lib/weather';

/**
 * DB の読み書き。どの関数も userId を引数に取り、その人の行だけを触る。
 * userId は requireViewer() が決めたものだけを渡す。
 * pg は numeric を文字列で返すので、ここで数に直す
 */

const num = (value: string | null): number | null => (value === null ? null : Number(value));

export type Profile = {
  name: string;
  /** 手で選んだ学年。学年を計算する人（src/lib/grade.ts の computesGrade）は使わない */
  grade: Grade | null;
  /** 計算した学年とのずれ（年数） */
  gradeOffset: number;
  birthdate: string | null;
  gender: 'male' | 'female' | 'other' | null;
  heightCm: number | null;
  weightKg: number | null;
  events: JumpEvent[];
  units: Units;
  seasonStartMonth: number;
  /** 週の始まり。0 が日曜、1 が月曜 */
  weekStart: 0 | 1;
  timeZone: string;
  /** プラン。AI の機能は premium だけ（src/lib/ai.ts の aiEnabled）。プロフィールの保存では変えない */
  plan: Plan;
  /** チーム向けのプランのチームに、いま選手として入っているか（src/lib/ai.ts の aiEnabled）。プロフィールの保存では変えない */
  inTeamPlan: boolean;
  /** 同意した AI コーチの説明の版。null はまだ（src/lib/ai.ts の aiUsable）。プロフィールの保存では変えない */
  aiConsentVersion: number | null;
  /** 保護者が同意した AI コーチの説明の版（16歳未満の人。src/lib/guardian.ts）。null はまだ */
  aiGuardianConsentVersion: number | null;
  /** 生年月日の無い人が答えた「16歳以上か」。null はまだ答えていない */
  ageDeclared16Plus: boolean | null;
  /** 同意した共同利用の項目の版（src/lib/joint-use.ts）。null は版 1。プロフィールの保存では変えない */
  jointUseVersion: number | null;
};

type ProfileRow = Omit<Profile, 'heightCm' | 'weightKg'> & {
  heightCm: string | null;
  weightKg: string | null;
};

export async function getProfile(userId: string): Promise<Profile | null> {
  const { rows } = await db().query<ProfileRow>(
    `select u.name, p.grade, p."gradeOffset", to_char(p.birthdate, 'YYYY-MM-DD') as birthdate, p.gender, p."heightCm", p."weightKg", p.events,
            p.units, p."seasonStartMonth", p."weekStart", p."timeZone", p.plan, p."aiConsentVersion",
            p."aiGuardianConsentVersion", p."ageDeclared16Plus", p."jointUseVersion",
            exists (select 1 from team_member m join team t on t.id = m."teamId"
                     where m."userId" = p."userId" and t.plan = 'team') as "inTeamPlan"
       from profile p join "user" u on u.id = p."userId"
      where p."userId" = $1`,
    [userId],
  );
  const row = rows[0];
  if (!row) return null;
  return { ...row, heightCm: num(row.heightCm), weightKg: num(row.weightKg) };
}

export type ProfileInput = Omit<
  Profile,
  | 'plan'
  | 'inTeamPlan'
  | 'aiConsentVersion'
  | 'aiGuardianConsentVersion'
  | 'ageDeclared16Plus'
  | 'jointUseVersion'
> & { goalM: number | null };

/**
 * プロフィールを保存する。名前は Better Auth の user 表に持つ。
 * 生年月日があれば「16歳以上か」も一緒に残す（src/lib/guardian.ts の declaredFromBirthdate）。
 * 目標は、はじめに選んだ先頭の種目の今季目標として入れる（プロトタイプの「目標記録」）
 */
export async function saveProfile(userId: string, input: ProfileInput): Promise<void> {
  const client = await db().connect();
  try {
    await client.query('begin');
    await client.query(`update "user" set name = $2, "updatedAt" = now() where id = $1`, [
      userId,
      input.name,
    ]);
    await client.query(
      `insert into profile ("userId", grade, "gradeOffset", birthdate, gender, "heightCm", "weightKg", events,
                            units, "seasonStartMonth", "timeZone", "weekStart", "ageDeclared16Plus",
                            "jointUseVersion", "jointUseAgreedAt")
       values ($1, $2, $11, $3, $4, $5, $6, $7::text[], $8, $9, $10, $12, $13, $14, now())
       on conflict ("userId") do update set
         grade = excluded.grade, "gradeOffset" = excluded."gradeOffset",
         birthdate = excluded.birthdate, gender = excluded.gender,
         "heightCm" = excluded."heightCm", "weightKg" = excluded."weightKg",
         events = excluded.events,
         units = excluded.units, "seasonStartMonth" = excluded."seasonStartMonth",
         "timeZone" = excluded."timeZone", "weekStart" = excluded."weekStart",
         "ageDeclared16Plus" = coalesce(excluded."ageDeclared16Plus", profile."ageDeclared16Plus"),
         "updatedAt" = now()`,
      [
        userId,
        input.grade,
        input.birthdate,
        input.gender,
        input.heightCm,
        input.weightKg,
        input.events,
        input.units,
        input.seasonStartMonth,
        input.timeZone,
        input.gradeOffset,
        input.weekStart,
        declaredFromBirthdate(input.birthdate, todayIn(input.timeZone)),
        // 作るときだけ入る（on conflict では変えない）。ログインの画面で今のポリシーに同意している
        JOINT_USE_VERSION,
      ],
    );
    if (input.goalM !== null) {
      await client.query(
        `insert into event_target ("userId", event, "seasonGoalM") values ($1, $2, $3)
         on conflict ("userId", event) do update set "seasonGoalM" = excluded."seasonGoalM",
                                                     "updatedAt" = now()`,
        [userId, input.events[0], input.goalM],
      );
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/** 設定の画面の「プロフィール」の区画で保存するもの */
export type ProfileDetails = Pick<
  Profile,
  'name' | 'grade' | 'gradeOffset' | 'birthdate' | 'gender' | 'heightCm' | 'weightKg' | 'timeZone'
>;

/**
 * 設定の画面の「プロフィール」の区画だけを保存する。記録のつけ方（種目・単位・シーズン）には触れない。
 * 生年月日があれば「16歳以上か」も一緒に残す。生年月日を消しても前の答えは残る（16歳未満と分かった人が消して同意しないように）
 */
export async function saveProfileDetails(userId: string, input: ProfileDetails): Promise<void> {
  const client = await db().connect();
  try {
    await client.query('begin');
    await client.query(`update "user" set name = $2, "updatedAt" = now() where id = $1`, [
      userId,
      input.name,
    ]);
    await client.query(
      `update profile set grade = $2, "gradeOffset" = $3, birthdate = $4, gender = $5,
              "heightCm" = $6, "weightKg" = $7, "timeZone" = $8,
              "ageDeclared16Plus" = coalesce($9, "ageDeclared16Plus"), "updatedAt" = now()
        where "userId" = $1`,
      [
        userId,
        input.grade,
        input.gradeOffset,
        input.birthdate,
        input.gender,
        input.heightCm,
        input.weightKg,
        input.timeZone,
        declaredFromBirthdate(input.birthdate, todayIn(input.timeZone)),
      ],
    );
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * AI コーチの説明（version の版）に本人が同意したことを入れる。同じ版にもう同意していれば時刻は変えない。
 * 版が上がって同意し直したときは、時刻も新しい版に同意した時刻に変わる。
 * declare16Plus は生年月日の無い人が「16歳以上です」と答えて押したこと。答えも残すが、
 * もう16歳未満と分かっている人（"ageDeclared16Plus" が false）は入れずに false を返す（答えを上書きして本人だけで同意させない）
 */
export async function consentToAi(
  userId: string,
  version: number,
  declare16Plus: boolean,
): Promise<boolean> {
  const { rowCount } = await db().query(
    `update profile
        set "aiConsentAt" = case when "aiConsentVersion" is distinct from $2 then now() else "aiConsentAt" end,
            "aiConsentVersion" = $2,
            "ageDeclared16Plus" = case when $3 then true else "ageDeclared16Plus" end,
            "updatedAt" = now()
      where "userId" = $1 and not ($3 and "ageDeclared16Plus" is false)`,
    [userId, version, declare16Plus],
  );
  return rowCount === 1;
}

/**
 * 共同利用の項目（version の版。src/lib/joint-use.ts）に本人が同意したことを入れる。
 * 同じ版かそれより新しい版にもう同意していれば何も変えない（時刻は最初に同意した時刻のまま）
 */
export async function consentToJointUse(userId: string, version: number): Promise<void> {
  await db().query(
    `update profile set "jointUseVersion" = $2, "jointUseAgreedAt" = now(), "updatedAt" = now()
      where "userId" = $1 and coalesce("jointUseVersion", 1) < $2`,
    [userId, version],
  );
}

/**
 * 生年月日の無い人が「16歳未満です」と答えたことを残す（保護者へのお願いを送れたとき）。
 * 一度残すと、本人の答えでは16歳以上に戻せない。戻せるのは16歳以上と分かる生年月日の保存だけ
 */
export async function declareUnder16(userId: string): Promise<void> {
  await db().query(
    `update profile set "ageDeclared16Plus" = false, "updatedAt" = now() where "userId" = $1`,
    [userId],
  );
}

/** 本人の画面に出す、保護者へのお願い（いちばん新しい、使われていないもの） */
export type GuardianRequest = { id: string; guardianEmail: string; live: boolean };

/**
 * 保護者へのお願い r（guardian_consent_request）が、$2 の招待と同じことへのお願いか。
 * $2 が null なら AI コーチのお願い、招待なら同じチームへの参加のお願い（招待を作り直してもチームで数える）
 */
const SAME_PURPOSE = `(case when $2::uuid is null then r.purpose = 'ai'
  else r.purpose = 'team' and (select i."teamId" from team_invite i where i.id = r."inviteId")
                            = (select i."teamId" from team_invite i where i.id = $2::uuid) end)`;

/**
 * 保護者へのお願いを1件入れる（メールを送る前）。24時間に送った数が perDay に達していれば入れずに null。
 * 人ごとのロックを取ってから数え、入れる前にこの人のまだ使われていないお願いをみな切る（"cancelledAt"）。
 * 同時に押した2回が、どちらも古い数を見て上限を抜けたり、生きたリンクを2つ残したりしないように。
 * メールを送れずに新しい行を消しても、切った前のお願いは戻さない（もう一度送ってもらう）
 */
export async function addGuardianRequest(
  userId: string,
  request: {
    guardianEmail: string;
    tokenHash: string;
    days: number;
    perDay: number;
    /** チームへの参加のお願いなら、その招待（無ければ AI コーチのお願い） */
    inviteId?: string;
  },
): Promise<string | null> {
  const inviteId = request.inviteId ?? null;
  const client = await db().connect();
  try {
    await client.query('begin');
    await client.query(`select pg_advisory_xact_lock(hashtext('guardian:' || $1))`, [userId]);
    // 24時間の回数は、AI コーチとチームのお願いを合わせて数える（メールの送り先を他人に向けて連打させない）
    const { rows: counted } = await client.query<{ sent: number }>(
      `select count(*)::integer as sent from guardian_consent_request
        where "userId" = $1 and "createdAt" > now() - interval '1 day'`,
      [userId],
    );
    if ((counted[0]?.sent ?? 0) >= request.perDay) {
      await client.query('rollback');
      return null;
    }
    // 切るのは同じことへのお願いだけ（AI コーチなら AI コーチの、チームなら同じチームの）
    await client.query(
      `update guardian_consent_request r
          set "cancelledAt" = now(), "expiresAt" = least(r."expiresAt", now())
        where r."userId" = $1 and r."usedAt" is null and r."cancelledAt" is null
          and ${SAME_PURPOSE}`,
      [userId, inviteId],
    );
    const { rows } = await client.query<{ id: string }>(
      `insert into guardian_consent_request ("userId", "guardianEmail", "tokenHash", "expiresAt", purpose, "inviteId")
       values ($1, $2, $3, now() + make_interval(days => $4::integer),
               case when $5::uuid is null then 'ai' else 'team' end, $5)
       returning id`,
      [userId, request.guardianEmail, request.tokenHash, request.days, inviteId],
    );
    await client.query('commit');
    return rows[0]?.id ?? null;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/** メールを送れなかったお願いを消す（送れていないリンクで回数を使わせない） */
export async function releaseGuardianRequest(userId: string, id: string): Promise<void> {
  await db().query(`delete from guardian_consent_request where "userId" = $1 and id = $2`, [
    userId,
    id,
  ]);
}

/**
 * 待っているお願い（使われておらず、送り直しや保護者の同意で切られていないもの）。live は期限の内か。
 * 切られた行は出さない（「期限が切れました」と出したり、古い宛先へ送り直したりしないように）。
 * チームへの参加のお願いは、その招待がまだ使える（切られておらず期限の内）ものだけ。コーチが招待を作り直したあとに
 * 「待っています」と出し続けると、保護者は同意できず（agreeAsGuardian が断る）、本人も新しい招待で送り直せない
 */
export async function latestGuardianRequest(
  userId: string,
  /** チームへの参加のお願いなら、そのチーム（無ければ AI コーチのお願い） */
  teamId: string | null = null,
): Promise<GuardianRequest | null> {
  const { rows } = await db().query<GuardianRequest>(
    `select r.id, r."guardianEmail", r."expiresAt" > now() as live
       from guardian_consent_request r left join team_invite i on i.id = r."inviteId"
      where r."userId" = $1 and r."usedAt" is null and r."cancelledAt" is null
        and (case when $2::uuid is null then r.purpose = 'ai'
                  else r.purpose = 'team' and i."teamId" = $2
                       and i."revokedAt" is null and i."expiresAt" > now() end)
      order by r."createdAt" desc limit 1`,
    [userId, teamId],
  );
  return rows[0] ?? null;
}

/** 保護者のリンクの行。チームへの参加のお願いなら、チームの名前・コーチの表示名・招待がまだ使えるかも */
export type GuardianLink = {
  childName: string;
  usedAt: Date | null;
  expiresAt: Date;
  /** AI コーチのお願いなら null */
  team: { name: string; coaches: string[]; inviteLive: boolean } | null;
};

/** 保護者のリンクの行と、お願いした人の表示名。鍵はハッシュで探す。無ければ null */
export async function findGuardianRequest(tokenHash: string): Promise<GuardianLink | null> {
  const { rows } = await db().query<
    Omit<GuardianLink, 'team'> & {
      teamName: string | null;
      coaches: string[] | null;
      inviteLive: boolean | null;
    }
  >(
    `select u.name as "childName", r."usedAt", r."expiresAt", t.name as "teamName",
            ${TEAM_COACH_NAMES} as coaches,
            (i."revokedAt" is null and i."expiresAt" > now()) as "inviteLive"
       from guardian_consent_request r join "user" u on u.id = r."userId"
       left join team_invite i on i.id = r."inviteId"
       left join team t on t.id = i."teamId"
      where r."tokenHash" = $1`,
    [tokenHash],
  );
  const row = rows[0];
  if (!row) return null;
  const { teamName, coaches, inviteLive, ...rest } = row;
  return {
    ...rest,
    team:
      teamName === null
        ? null
        : { name: teamName, coaches: coaches ?? [], inviteLive: inviteLive === true },
  };
}

/** チーム t のコーチの表示名（コーチになった順） */
const TEAM_COACH_NAMES = `(select coalesce(array_agg(cu.name order by c."createdAt"), '{}')
     from team_coach c join "user" cu on cu.id = c."userId" where c."teamId" = t.id)`;

/**
 * 保護者の同意の結果。agreed は同意を入れた（AI コーチ）か、チームに入れた。
 * already はもうそのチームの選手だった（同じことなので、保護者の画面ではうまくいったと見せる）。
 * coach はお願いした人がそのチームのコーチになっていた（選手としては入れない）。
 * invalid はリンクが使えない（期限切れ・使用済み・知らない鍵・招待が切れた）
 */
export type GuardianAgreeOutcome = 'agreed' | 'already' | 'coach' | 'invalid';

/**
 * 保護者が同意した（ログインの無い画面から）。リンクが期限の内で使われていなければ、1回だけ使う。
 * - AI コーチのお願い: お願いした人に version の版の保護者の同意を入れる
 * - チームへの参加のお願い: 招待がまだ使える（切られておらず期限の内）ときだけ、お願いした人をチームに入れる
 *   （同意したのは保護者と残す）。コーチが切った招待で入らないように。
 *   入れられなかったとき（もう選手だった・そのチームのコーチになっていた）は、リンクを「使った」にせず切る。
 *   使った行は「保護者が同意して入った」記録として残るので、入れていないのに残さない（2026-10-14 のコードレビュー）
 * 同じことへのほかのリンクは切り、前の同意の記録（前の行）は消す
 */
export async function agreeAsGuardian(
  tokenHash: string,
  version: number,
): Promise<GuardianAgreeOutcome> {
  const client = await db().connect();
  try {
    await client.query('begin');
    const { rows } = await client.query<{ id: string; userId: string; inviteId: string | null }>(
      `select r.id, r."userId", r."inviteId" from guardian_consent_request r
        where r."tokenHash" = $1 and r."usedAt" is null and r."expiresAt" > now()
          and (r.purpose = 'ai' or exists (
                select 1 from team_invite i
                 where i.id = r."inviteId" and i."revokedAt" is null and i."expiresAt" > now()))
        for update`,
      [tokenHash],
    );
    const request = rows[0];
    if (!request) {
      await client.query('rollback');
      return 'invalid';
    }
    if (request.inviteId === null) {
      await client.query(
        `update profile set "aiGuardianConsentVersion" = $2, "aiGuardianConsentAt" = now(), "updatedAt" = now()
          where "userId" = $1`,
        [request.userId, version],
      );
    } else {
      // コーチ本人はそのチームの選手にしない（自分の記録を自分に見せても意味が無い）
      const { rowCount } = await client.query(
        `insert into team_member ("teamId", "userId", "consentedAt", "consentBy")
         select i."teamId", $1, now(), 'guardian' from team_invite i
          where i.id = $2
            and not exists (select 1 from team_coach c where c."teamId" = i."teamId" and c."userId" = $1)
         on conflict ("teamId", "userId") do nothing`,
        [request.userId, request.inviteId],
      );
      if (rowCount !== 1) {
        const { rows: relation } = await client.query<{ coach: boolean }>(
          `select exists (select 1 from team_coach c join team_invite i on i."teamId" = c."teamId"
                           where i.id = $2 and c."userId" = $1) as coach`,
          [request.userId, request.inviteId],
        );
        await client.query(
          `update guardian_consent_request
              set "cancelledAt" = now(), "expiresAt" = least("expiresAt", now())
            where id = $1`,
          [request.id],
        );
        await client.query('commit');
        return relation[0]?.coach ? 'coach' : 'already';
      }
    }
    await client.query(`update guardian_consent_request set "usedAt" = now() where id = $1`, [
      request.id,
    ]);
    await client.query(
      `update guardian_consent_request r
          set "cancelledAt" = now(), "expiresAt" = least(r."expiresAt", now())
        where r."userId" = $1 and r.id <> $3 and r."usedAt" is null and r."cancelledAt" is null
          and ${SAME_PURPOSE}`,
      [request.userId, request.inviteId, request.id],
    );
    await client.query(
      `delete from guardian_consent_request r
        where r."userId" = $1 and r.id <> $3 and r."usedAt" is not null and ${SAME_PURPOSE}`,
      [request.userId, request.inviteId, request.id],
    );
    await client.query('commit');
    return 'agreed';
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * 使われずに期限の過ぎたお願いを消す（保護者のメールアドレスを残さない）。期限の翌日まで残すのは、
 * 24時間に送った回数を数えるため。大会の知らせの Cron が一緒に呼ぶ。消した数を返す
 */
export async function purgeGuardianRequests(): Promise<number> {
  const { rowCount } = await db().query(
    `delete from guardian_consent_request
      where "usedAt" is null and "expiresAt" < now() - interval '1 day'`,
  );
  return rowCount ?? 0;
}

/** 設定の画面の「記録」の区画で保存するもの */
export type RecordSettings = Pick<
  Profile,
  'events' | 'units' | 'seasonStartMonth' | 'weekStart' | 'timeZone'
>;

/** 設定の画面の「記録」の区画だけを保存する。名前や身長などには触れない */
export async function saveRecordSettings(userId: string, input: RecordSettings): Promise<void> {
  await db().query(
    `update profile set events = $2::text[], units = $3, "seasonStartMonth" = $4, "timeZone" = $5,
            "weekStart" = $6, "updatedAt" = now()
      where "userId" = $1`,
    [userId, input.events, input.units, input.seasonStartMonth, input.timeZone, input.weekStart],
  );
}

export type Target = {
  seasonGoalM: number | null;
  manualPbM: number | null;
  manualSbM: number | null;
  manualSbSeason: number | null;
  manualPracticeBestM: number | null;
};

function toTarget(row: Record<keyof Target, string | null> | undefined): Target {
  return {
    seasonGoalM: num(row?.seasonGoalM ?? null),
    manualPbM: num(row?.manualPbM ?? null),
    manualSbM: num(row?.manualSbM ?? null),
    manualSbSeason: num(row?.manualSbSeason ?? null),
    manualPracticeBestM: num(row?.manualPracticeBestM ?? null),
  };
}

/** 種目ごとの目標と手で入れたベスト。行の無い種目は空の値 */
export async function getTargets(
  userId: string,
  events: JumpEvent[],
): Promise<Map<JumpEvent, Target>> {
  // 種目ごとに問い合わせると、4種目でプールの接続を4本ふさぐ。1回でまとめて読む
  const { rows } = await db().query<Record<keyof Target, string | null> & { event: JumpEvent }>(
    `select event, "seasonGoalM", "manualPbM", "manualSbM", "manualSbSeason", "manualPracticeBestM"
       from event_target where "userId" = $1 and event = any($2::text[])`,
    [userId, events],
  );
  return new Map(events.map((event) => [event, toTarget(rows.find((row) => row.event === event))]));
}

/** 目標と手で入れたベストのうち、1つだけを書き換える */
export async function saveTargetField(
  userId: string,
  event: JumpEvent,
  field: 'seasonGoalM' | 'manualPbM' | 'manualSbM' | 'manualPracticeBestM',
  value: number | null,
  season: number,
): Promise<void> {
  // 列の名前は型で4つに限っているので、文字列に埋めてよい。
  // SB を書くときだけ、どのシーズンの値かも残す
  const isSb = field === 'manualSbM';
  await db().query(
    `insert into event_target ("userId", event, "${field}", "manualSbSeason")
     values ($1, $2, $3, case when $5 then $4::smallint end)
     on conflict ("userId", event) do update set
       "${field}" = $3,
       "manualSbSeason" = case when $5 then $4::smallint else event_target."manualSbSeason" end,
       "updatedAt" = now()`,
    [userId, event, value, season, isSb],
  );
}

export type Attempt = {
  id: string;
  day: string;
  event: JumpEvent;
  kind: 'practice' | 'competition';
  markM: number;
  windMs: number | null;
  note: string | null;
  /** 跳躍の細かい記録（任意。種目に合う欄だけ入る） */
  details: AttemptDetails;
  /** 走高跳・棒高跳の高さごとの結果（任意）。あれば markM はいちばん高く越えた高さ */
  heightSeries: HeightSeries | null;
};

/** 足す・書き換えるときの値。細かい記録と高さごとの結果は省けば空 */
export type AttemptInput = Omit<Attempt, 'id' | 'details' | 'heightSeries'> & {
  details?: AttemptDetails;
  heightSeries?: HeightSeries | null;
};

/**
 * 細かい記録の無い試技。何本も並べたり数えたりする画面（分析・記録の一覧・大会の結果）はこれだけ読む。
 * 細かい記録の列を読むのは、それを出す画面（日の画面・直す画面・コーチの見る日ごとの試技）だけ
 */
export type AttemptMark = Omit<Attempt, 'details' | 'heightSeries'>;

type AttemptMarkRow = Omit<AttemptMark, 'markM' | 'windMs'> & {
  markM: string;
  windMs: string | null;
};
type AttemptRow = AttemptMarkRow &
  Record<DetailKey, string | number | null> & { heightSeries: HeightSeries | null };

/** 細かい記録の列の名前（引用符付き、DETAIL_KEYS の順）。select・insert・update はここから組む */
const DETAIL_COLUMN_NAMES = DETAIL_KEYS.map((key) => `"${key}"`);
const DETAIL_COLUMNS = DETAIL_COLUMN_NAMES.join(', ');

const attemptMarkColumns = `id, to_char(day, 'YYYY-MM-DD') as day, event, kind, "markM", "windMs", note`;
// 高さごとの結果（jsonb）も、細かい記録と同じく出す画面だけが読む
const attemptColumns = `${attemptMarkColumns}, ${DETAIL_COLUMNS}, "heightSeries"`;

function toAttemptMark(row: AttemptMarkRow): AttemptMark {
  const { id, day, event, kind, note } = row;
  return { id, day, event, kind, note, markM: Number(row.markM), windMs: num(row.windMs) };
}

function toAttempt(row: AttemptRow): Attempt {
  const details = Object.fromEntries(
    DETAIL_KEYS.map((key) => [key, row[key] === null ? null : Number(row[key])]),
  ) as AttemptDetails;
  return { ...toAttemptMark(row), details, heightSeries: row.heightSeries };
}

/** 高さごとの結果を jsonb の引数に（pg は配列を Postgres の配列にしてしまうので、文字にして渡す） */
const seriesValue = (series: HeightSeries | null | undefined) =>
  series ? JSON.stringify(series) : null;

/** 細かい記録を DETAIL_KEYS の順に並べた値（insert と update の引数） */
const detailValues = (details: AttemptDetails = EMPTY_DETAILS) =>
  DETAIL_KEYS.map((key) => details[key]);

/** 1種目の記録すべて。古い順 */
export async function listAttempts(userId: string, event: JumpEvent): Promise<AttemptMark[]> {
  const { rows } = await db().query<AttemptMarkRow>(
    `select ${attemptMarkColumns} from attempt where "userId" = $1 and event = $2
      order by day, "createdAt"`,
    [userId, event],
  );
  return rows.map(toAttemptMark);
}

/**
 * 1種目の新しい記録から limit 本。新しい順（記録の画面の「直近10跳躍」）。
 * meet は、大会として記録した試技の、その日の大会の名前（同じ日に2つあれば開始の早いもの。無ければ null）。
 * 大会を全部読まず、並べる試技の日の分だけを引く
 */
export async function listRecentAttempts(
  userId: string,
  event: JumpEvent,
  limit: number,
): Promise<(AttemptMark & { meet: string | null })[]> {
  const { rows } = await db().query<AttemptMarkRow & { meet: string | null }>(
    `select ${attemptMarkColumns},
            case when kind = 'competition' then
              (select c.name from competition c where c."userId" = $1 and c.day = recent.day
                order by c."startTime" nulls last limit 1)
            end as meet
       from (select * from attempt where "userId" = $1 and event = $2
              order by day desc, "createdAt" desc limit $3) recent
      order by recent.day desc, "createdAt" desc`,
    [userId, event, limit],
  );
  return rows.map((row) => ({ ...toAttemptMark(row), meet: row.meet }));
}

/**
 * 期間の中の記録（全種目）。細かい記録と高さごとの結果は読まない。それを出さない呼び手
 * （試技・動画を足す画面のはじめの種目、動画の結び付け先、AI のメニューの材料）はこちら
 */
export async function listAttemptMarksBetween(
  userId: string,
  from: string,
  to: string,
): Promise<AttemptMark[]> {
  const { rows } = await db().query<AttemptMarkRow>(
    `select ${attemptMarkColumns} from attempt where "userId" = $1 and day between $2 and $3
      order by day, "createdAt"`,
    [userId, from, to],
  );
  return rows.map(toAttemptMark);
}

/** 期間の中の記録（全種目）を、細かい記録と高さごとの結果も含めて。それを出す日の画面用 */
export async function listAttemptsBetween(
  userId: string,
  from: string,
  to: string,
): Promise<Attempt[]> {
  const { rows } = await db().query<AttemptRow>(
    `select ${attemptColumns} from attempt where "userId" = $1 and day between $2 and $3
      order by day, "createdAt"`,
    [userId, from, to],
  );
  return rows.map(toAttempt);
}

export async function addAttempt(userId: string, input: AttemptInput): Promise<void> {
  const values = [
    userId,
    input.day,
    input.event,
    input.kind,
    input.markM,
    input.windMs,
    input.note,
    seriesValue(input.heightSeries),
    ...detailValues(input.details),
  ];
  await db().query(
    `insert into attempt ("userId", day, event, kind, "markM", "windMs", note, "heightSeries",
       ${DETAIL_COLUMNS})
     values (${values.map((_, i) => `$${i + 1}`).join(', ')})`,
    values,
  );
}

/** 本人の試技を1本。無いか他人の試技なら null */
export async function getAttempt(userId: string, id: string): Promise<Attempt | null> {
  const { rows } = await db().query<AttemptRow>(
    `select ${attemptColumns} from attempt where "userId" = $1 and id = $2`,
    [userId, id],
  );
  return rows[0] ? toAttempt(rows[0]) : null;
}

/** 試技を1本書き換える（日は変えない）。本人の試技だけ。細かい記録と高さごとの結果も渡した値で置き換える */
export async function updateAttempt(
  userId: string,
  id: string,
  input: Omit<AttemptInput, 'day'>,
): Promise<void> {
  const values = [
    userId,
    id,
    input.event,
    input.kind,
    input.markM,
    input.windMs,
    input.note,
    seriesValue(input.heightSeries),
  ];
  // 細かい記録の列は、上の値の続きの番号から DETAIL_KEYS の順
  const setDetails = DETAIL_COLUMN_NAMES.map(
    (column, i) => `${column} = $${values.length + i + 1}`,
  ).join(', ');
  await db().query(
    `update attempt set event = $3, kind = $4, "markM" = $5, "windMs" = $6, note = $7,
       "heightSeries" = $8, ${setDetails}
      where "userId" = $1 and id = $2`,
    [...values, ...detailValues(input.details)],
  );
}

export async function deleteAttempt(userId: string, id: string): Promise<void> {
  await db().query(`delete from attempt where "userId" = $1 and id = $2`, [userId, id]);
}

export type DayLog = {
  condition: number | null;
  fatigue: number | null;
  sleepHours: number | null;
  injury: string | null;
  note: string | null;
  /** ケガの経過（メニューを作る画面で聞く。2026-10-18）。コンディションの画面では直さない */
  injuryStatus: InjuryStatus | null;
};

/**
 * 本人が見る日のコンディション。天気（2026-10-18）は本人の画面でだけ読む。コーチ・今日のアドバイス・AI の読み出し
 * （listMemberDayLogsForCoach、listConditionsBetween）は天気を読まない：チームの同意の一覧にも AI の同意の一覧にも無い
 */
export type DayLogWithWeather = DayLog & { weather: Weather | null };

/** コンディションの画面が書く欄（ケガの経過は除く） */
export type DayLogInput = Omit<DayLog, 'injuryStatus'> & { weather: Weather | null };

/** day_log の天気の列（null は残していない。0030 の check で5つそろう） */
type WeatherColumns = {
  weatherCode: number | null;
  weatherTempC: string | null;
  weatherWindMs: string | null;
  weatherWindDeg: number | null;
  weatherIsDay: boolean | null;
};

function toWeather(row: WeatherColumns): Weather | null {
  if (row.weatherCode === null || row.weatherWindDeg === null || row.weatherIsDay === null) {
    return null;
  }
  return {
    code: row.weatherCode,
    temperatureC: Number(row.weatherTempC),
    windMs: Number(row.weatherWindMs),
    windDeg: row.weatherWindDeg,
    isDay: row.weatherIsDay,
  };
}

/** 書き込む天気の列の値（順に code, tempC, windMs, windDeg, isDay） */
function weatherParams(weather: Weather | null) {
  return weather
    ? [weather.code, weather.temperatureC, weather.windMs, weather.windDeg, weather.isDay]
    : [null, null, null, null, null];
}

export async function getDayLog(userId: string, day: string): Promise<DayLogWithWeather | null> {
  const { rows } = await db().query<
    Omit<DayLog, 'sleepHours'> & { sleepHours: string | null } & WeatherColumns
  >(
    `select condition, fatigue, "sleepHours", injury, note, "injuryStatus",
            "weatherCode", "weatherTempC", "weatherWindMs", "weatherWindDeg", "weatherIsDay"
       from day_log where "userId" = $1 and day = $2`,
    [userId, day],
  );
  const row = rows[0];
  if (!row) return null;
  const { weatherCode, weatherTempC, weatherWindMs, weatherWindDeg, weatherIsDay, ...log } = row;
  return {
    ...log,
    sleepHours: num(row.sleepHours),
    weather: toWeather({ weatherCode, weatherTempC, weatherWindMs, weatherWindDeg, weatherIsDay }),
  };
}

export async function saveDayLog(userId: string, day: string, log: DayLogInput): Promise<void> {
  await db().query(
    `insert into day_log ("userId", day, condition, fatigue, "sleepHours", injury, note,
                          "weatherCode", "weatherTempC", "weatherWindMs", "weatherWindDeg", "weatherIsDay")
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     on conflict ("userId", day) do update set
       condition = excluded.condition, fatigue = excluded.fatigue,
       "sleepHours" = excluded."sleepHours", injury = excluded.injury, note = excluded.note,
       "weatherCode" = excluded."weatherCode", "weatherTempC" = excluded."weatherTempC",
       "weatherWindMs" = excluded."weatherWindMs", "weatherWindDeg" = excluded."weatherWindDeg",
       "weatherIsDay" = excluded."weatherIsDay",
       "updatedAt" = now()`,
    [
      userId,
      day,
      log.condition,
      log.fatigue,
      log.sleepHours,
      log.injury,
      log.note,
      ...weatherParams(log.weather),
    ],
  );
}

/**
 * その日のコンディションを、まだ入れていないときだけ入れる（試技を足す画面とメニューを作る画面から。2026-10-18）。
 * 行が無ければ作り、ケガの経過だけの行（setInjuryStatus）なら書き足す。コンディションのある行には触れない。入れたら true
 */
export async function addDayConditionIfMissing(
  userId: string,
  day: string,
  log: Omit<DayLogInput, 'note'>,
): Promise<boolean> {
  const { rowCount } = await db().query(
    `insert into day_log ("userId", day, condition, fatigue, "sleepHours", injury,
                          "weatherCode", "weatherTempC", "weatherWindMs", "weatherWindDeg", "weatherIsDay")
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     on conflict ("userId", day) do update set
       condition = excluded.condition, fatigue = excluded.fatigue,
       "sleepHours" = excluded."sleepHours", injury = excluded.injury,
       "weatherCode" = excluded."weatherCode", "weatherTempC" = excluded."weatherTempC",
       "weatherWindMs" = excluded."weatherWindMs", "weatherWindDeg" = excluded."weatherWindDeg",
       "weatherIsDay" = excluded."weatherIsDay", "updatedAt" = now()
     where day_log.condition is null and day_log.fatigue is null and day_log."sleepHours" is null
       and day_log.injury is null`,
    [
      userId,
      day,
      log.condition,
      log.fatigue,
      log.sleepHours,
      log.injury,
      ...weatherParams(log.weather),
    ],
  );
  return rowCount === 1;
}

/** その日のケガの経過を書く（行が無ければ経過だけの行を作る。メニューを作る画面から。2026-10-18） */
export async function setInjuryStatus(
  userId: string,
  day: string,
  status: InjuryStatus,
): Promise<void> {
  await db().query(
    `insert into day_log ("userId", day, "injuryStatus") values ($1, $2, $3)
     on conflict ("userId", day) do update set "injuryStatus" = excluded."injuryStatus", "updatedAt" = now()`,
    [userId, day, status],
  );
}

export type Competition = {
  id: string;
  name: string;
  day: string;
  venue: string | null;
  callRoomPlace: string | null;
  callRoomTime: string | null;
  startTime: string | null;
  notes: string | null;
  /** 主目標の大会か。今日のアドバイスが、この大会の前2週間を調整期にする */
  isTarget: boolean;
  /** 申し込みのサイト。大会の一覧から開く */
  entryUrl: string | null;
};

const competitionColumns = `id, name, to_char(day, 'YYYY-MM-DD') as day, venue, "callRoomPlace",
  to_char("callRoomTime", 'HH24:MI') as "callRoomTime", to_char("startTime", 'HH24:MI') as "startTime", notes,
  "isTarget", "entryUrl"`;

/** today 以降でいちばん近い大会 */
export async function nextCompetition(userId: string, today: string): Promise<Competition | null> {
  const { rows } = await db().query<Competition>(
    `select ${competitionColumns} from competition where "userId" = $1 and day >= $2
      order by day, "startTime" nulls last limit 1`,
    [userId, today],
  );
  return rows[0] ?? null;
}

export async function saveCompetition(
  userId: string,
  input: Omit<Competition, 'id'> & { id: string | null },
): Promise<void> {
  const values = [
    input.name,
    input.day,
    input.venue,
    input.callRoomPlace,
    input.callRoomTime,
    input.startTime,
    input.notes,
    input.isTarget,
    input.entryUrl,
  ];
  if (input.id) {
    await db().query(
      `update competition set name = $3, day = $4, venue = $5, "callRoomPlace" = $6,
              "callRoomTime" = $7, "startTime" = $8, notes = $9, "isTarget" = $10, "entryUrl" = $11
        where "userId" = $1 and id = $2`,
      [userId, input.id, ...values],
    );
  } else {
    await db().query(
      `insert into competition ("userId", name, day, venue, "callRoomPlace", "callRoomTime",
                                "startTime", notes, "isTarget", "entryUrl")
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [userId, ...values],
    );
  }
}

export async function deleteCompetition(userId: string, id: string): Promise<void> {
  await db().query(`delete from competition where "userId" = $1 and id = $2`, [userId, id]);
}

/** 跳んだ本数と、試技を入れた日の数（ユーザーメニューに出す）。全部を読まずに数だけ数える */
export async function getActivityCounts(
  userId: string,
): Promise<{ jumps: number; daysLogged: number }> {
  const { rows } = await db().query<{ jumps: string; daysLogged: string }>(
    `select count(*) as jumps, count(distinct day) as "daysLogged" from attempt where "userId" = $1`,
    [userId],
  );
  return { jumps: Number(rows[0]?.jumps ?? 0), daysLogged: Number(rows[0]?.daysLogged ?? 0) };
}

export type BestMark = {
  event: JumpEvent;
  kind: 'practice' | 'competition';
  day: string;
  markM: number;
};

/**
 * eventBests（src/lib/bests.ts）に渡す、ベストになりうる記録だけ。全期間の試技を1本ずつ読まずに済むよう、
 * 種目・練習か試合か・today のシーズンの中か外かの組ごとに、いちばん良い記録を1行で返す（多くて1種目4行）。
 * 試合の追い風参考はここで外す。day はその組のいちばん新しい日で、その記録を出した日とは限らない
 * （シーズンの中か外かを eventBests が見分けるためだけの値）
 */
export async function listBestMarks(
  userId: string,
  today: string,
  seasonStartMonth: number,
): Promise<BestMark[]> {
  const season = seasonOf(today, seasonStartMonth);
  const { rows } = await db().query<Omit<BestMark, 'markM'> & { markM: string }>(
    `select event, kind, to_char(max(day), 'YYYY-MM-DD') as day, max("markM") as "markM"
       from attempt
      where "userId" = $1 and (kind = 'practice' or "windMs" is null or "windMs" <= $4)
      group by event, kind, day between $2 and $3`,
    [
      userId,
      seasonStart(season, seasonStartMonth),
      addDays(seasonStart(season + 1, seasonStartMonth), -1),
      WIND_AIDED_OVER_MS,
    ],
  );
  return rows.map((row) => ({ ...row, markM: Number(row.markM) }));
}

/** from から to までで、試技か体調・メモのある日（記録のカレンダーの点）。並びは決めない */
export async function listRecordedDays(
  userId: string,
  from: string,
  to: string,
): Promise<string[]> {
  const { rows } = await db().query<{ day: string }>(
    `select to_char(day, 'YYYY-MM-DD') as day from attempt
      where "userId" = $1 and day between $2 and $3
      union
     select to_char(day, 'YYYY-MM-DD') from day_log where "userId" = $1 and day between $2 and $3`,
    [userId, from, to],
  );
  return rows.map((row) => row.day);
}

/** 大会の画面に出す試技。メモは出さないので持たない（全部の大会の分をブラウザへ送るため） */
export type CompetitionAttempt = Omit<AttemptMark, 'note'>;

/** 大会のある日に「大会」として入れた試技（全種目。古い順） */
export async function listCompetitionAttempts(userId: string): Promise<CompetitionAttempt[]> {
  const { rows } = await db().query<Omit<AttemptMarkRow, 'note'>>(
    `select id, to_char(day, 'YYYY-MM-DD') as day, event, kind, "markM", "windMs" from attempt a
      where "userId" = $1 and kind = 'competition'
        and exists (select 1 from competition c where c."userId" = $1 and c.day = a.day)
      order by a.day, "createdAt"`,
    [userId],
  );
  return rows.map((row) => ({ ...row, markM: Number(row.markM), windMs: num(row.windMs) }));
}

/** from から to までの日の体調（今日のアドバイスが、睡眠の平均と本人のふだんの値を出すのに使う） */
export async function listConditionsBetween(
  userId: string,
  from: string,
  to: string,
): Promise<(DayLog & { day: string })[]> {
  const { rows } = await db().query<DayLog & { day: string; sleepHours: string | null }>(
    `select to_char(day, 'YYYY-MM-DD') as day, condition, fatigue, "sleepHours", injury, note,
       "injuryStatus" from day_log where "userId" = $1 and day between $2 and $3 order by day`,
    [userId, from, to],
  );
  return rows.map((row) => ({ ...row, sleepHours: num(row.sleepHours) }));
}

/** from から to までの大会（今日のアドバイス用。日付の近い順） */
export async function listCompetitionsBetween(
  userId: string,
  from: string,
  to: string,
): Promise<Competition[]> {
  const { rows } = await db().query<Competition>(
    `select ${competitionColumns} from competition
      where "userId" = $1 and day between $2 and $3 order by day, "startTime" nulls last`,
    [userId, from, to],
  );
  return rows;
}

/** 大会すべて。日付の古い順 */
/** 本人の大会を1つ。無いか他人の大会なら null */
export async function getCompetition(userId: string, id: string): Promise<Competition | null> {
  const { rows } = await db().query<Competition>(
    `select ${competitionColumns} from competition where "userId" = $1 and id = $2`,
    [userId, id],
  );
  return rows[0] ?? null;
}

export async function listCompetitions(userId: string): Promise<Competition[]> {
  const { rows } = await db().query<Competition>(
    `select ${competitionColumns} from competition where "userId" = $1
      order by day, "startTime" nulls last`,
    [userId],
  );
  return rows;
}

export type Video = {
  id: string;
  day: string;
  event: JumpEvent;
  kind: 'practice' | 'competition';
  attemptId: string | null;
  note: string | null;
  objectKey: string;
  sizeBytes: number;
  /** 消える時刻（ISO 8601） */
  expiresAt: string;
  /** 時間の目印（src/lib/video-marks.ts） */
  marks: Marks;
};

const videoColumns = `id, to_char(day, 'YYYY-MM-DD') as day, event, kind, "attemptId", note, "objectKey", "sizeBytes",
  to_char("expiresAt" at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "expiresAt", marks`;

/** 読んだ行の目印を、知っている名前と数だけにする */
const toVideo = (row: Video): Video => ({ ...row, marks: toMarks(row.marks) });

/** 期限の過ぎていない動画（期限を過ぎた行は、R2 の本体がもう無いか、まもなく消える） */
const LIVE_VIDEO = `"expiresAt" > now()`;

/**
 * 送る前に1本分の枠を取る（pending の行）。入力の中身もここで入れ、届いたら ready にするだけにする。
 * 合計が上限を超えるなら取らずに false。合計は届いていない pending も数える。
 * 結び付ける試技は、本人のその日の試技だけ（違えば結び付けない）
 */
export async function reserveVideo(
  userId: string,
  video: {
    id: string;
    day: string;
    event: JumpEvent;
    kind: 'practice' | 'competition';
    attemptId: string | null;
    note: string | null;
    objectKey: string;
    contentType: string;
    sizeBytes: number;
  },
  limitBytes: number,
  keepDays: number,
): Promise<boolean> {
  // 人ごとのロックを取ってから数える。取らずに数えると、同時に送った2本がどちらも古い合計を見て上限を抜ける
  const client = await db().connect();
  try {
    await client.query('begin');
    await client.query(`select pg_advisory_xact_lock(hashtext('video:' || $1))`, [userId]);
    const { rowCount } = await client.query(
      `insert into video (id, "userId", day, event, kind, "attemptId", note, "objectKey", "contentType", "sizeBytes",
                          "expiresAt")
       select $1, $2, $3, $4, $5,
              (select a.id from attempt a where a.id = $6 and a."userId" = $2 and a.day = $3),
              $7, $8, $9, $10::integer, now() + make_interval(days => $12::integer)
        where (select coalesce(sum("sizeBytes"), 0) from video where "userId" = $2 and ${LIVE_VIDEO})
              + $10::bigint <= $11::bigint`,
      [
        video.id,
        userId,
        video.day,
        video.event,
        video.kind,
        video.attemptId,
        video.note,
        video.objectKey,
        video.contentType,
        video.sizeBytes,
        limitBytes,
        keepDays,
      ],
    );
    await client.query('commit');
    return rowCount === 1;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/** 届いたのを確かめた1本を、見せる状態にする */
export async function completeVideo(userId: string, id: string): Promise<boolean> {
  const { rowCount } = await db().query(
    `update video set status = 'ready' where "userId" = $1 and id = $2 and status = 'pending'`,
    [userId, id],
  );
  return rowCount === 1;
}

/** 枠を取った（pending の）1本。届いた大きさと比べるため */
export async function getPendingVideo(
  userId: string,
  id: string,
): Promise<{ objectKey: string; sizeBytes: number } | null> {
  const { rows } = await db().query<{ objectKey: string; sizeBytes: number }>(
    `select "objectKey", "sizeBytes" from video where "userId" = $1 and id = $2 and status = 'pending'`,
    [userId, id],
  );
  return rows[0] ?? null;
}

/**
 * 送りかけて3時間たっても届かなかった枠と、期限を過ぎた動画の行を外し、その置き場所を返す（R2 に残っていれば消すため）。
 * 送るための URL は30分で切れるが、遅い回線では 100MB の送信がその先まで続くので、間を空ける
 */
export async function releaseStaleVideos(userId: string): Promise<string[]> {
  const { rows } = await db().query<{ objectKey: string }>(
    `delete from video where "userId" = $1
        and ((status = 'pending' and "createdAt" < now() - interval '3 hours') or not (${LIVE_VIDEO}))
      returning "objectKey"`,
    [userId],
  );
  return rows.map((r) => r.objectKey);
}

/** その日の動画。古い順 */
export async function listVideosOnDay(userId: string, day: string): Promise<Video[]> {
  const { rows } = await db().query<Video>(
    `select ${videoColumns} from video
      where "userId" = $1 and day = $2 and status = 'ready' and ${LIVE_VIDEO}
      order by "createdAt"`,
    [userId, day],
  );
  return rows.map(toVideo);
}

/** 本人の見られる1本（届いていて、期限の過ぎていないもの）。ほかの人の動画や消えた動画は null */
export async function getVideo(userId: string, id: string): Promise<Video | null> {
  const { rows } = await db().query<Video>(
    `select ${videoColumns} from video
      where "userId" = $1 and id = $2 and status = 'ready' and ${LIVE_VIDEO}`,
    [userId, id],
  );
  return rows[0] ? toVideo(rows[0]) : null;
}

/**
 * 1本と見比べられる、本人のほかの動画（同じ種目で、届いていて、期限の過ぎていないもの）。新しい順。
 * 種目が違う跳躍は並べても比べようがないので出さない
 */
export async function listComparableVideos(
  userId: string,
  event: JumpEvent,
  exceptId: string,
): Promise<Video[]> {
  const { rows } = await db().query<Video>(
    `select ${videoColumns} from video
      where "userId" = $1 and event = $2 and id <> $3 and status = 'ready' and ${LIVE_VIDEO}
      order by day desc, "createdAt" desc`,
    [userId, event, exceptId],
  );
  return rows.map(toVideo);
}

/**
 * 本人の見られる1本（届いていて、期限の過ぎていないもの）に、目印を1つ置く（time が null なら外す）。
 * 置き直すと上書きする。1つずつ書き換えるので、別の画面で置いたほかの目印を古い値で消さない。
 * 置けたら置いたあとの目印を、置けなかった（ほかの人の動画・消えた動画）なら null を返す
 */
export async function setVideoMark(
  userId: string,
  id: string,
  mark: MarkName,
  time: number | null,
): Promise<Marks | null> {
  const { rows } = await db().query<{ marks: unknown }>(
    `update video
        set marks = case when $4::numeric is null then marks - $3::text
                         else marks || jsonb_build_object($3::text, $4::numeric) end
      where "userId" = $1 and id = $2 and status = 'ready' and ${LIVE_VIDEO}
      returning marks`,
    [userId, id, mark, time],
  );
  return rows[0] ? toMarks(rows[0].marks) : null;
}

/** 測定の行。点は列に分けて持つ（範囲を DB の check で縛るため） */
type VideoAngleRow = {
  id: string;
  videoId: string;
  name: AngleName;
  kind: AngleKind;
  timeMs: number;
  frameWidth: number;
  frameHeight: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  x3: number | null;
  y3: number | null;
  degrees: number;
};

const angleColumns = `a.id, a."videoId", a.name, a.kind, a."timeMs", a."frameWidth", a."frameHeight",
  a.x1, a.y1, a.x2, a.y2, a.x3, a.y3, a.degrees`;

function toAngle(row: VideoAngleRow): Angle {
  const points: Point[] = [
    { x: row.x1, y: row.y1 },
    { x: row.x2, y: row.y2 },
  ];
  if (row.x3 !== null && row.y3 !== null) points.push({ x: row.x3, y: row.y3 });
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    time: fromMs(row.timeMs),
    points,
    frameWidth: row.frameWidth,
    frameHeight: row.frameHeight,
    degrees: row.degrees,
  };
}

/** 本人の見られる動画（届いていて、期限の過ぎていないもの）の行だけに絞る（v は video） */
const OWN_LIVE_VIDEO = `v."userId" = $1 and v.status = 'ready' and v."expiresAt" > now()`;

/**
 * 本人の見られる動画の測定を、動画ごとに時刻の順で。ほかの人の動画・消えた動画の id は空のまま返す
 */
export async function listVideoAngles(
  userId: string,
  videoIds: string[],
): Promise<Record<string, Angle[]>> {
  const { rows } = await db().query<VideoAngleRow>(
    `select ${angleColumns} from video_angle a join video v on v.id = a."videoId"
      where ${OWN_LIVE_VIDEO} and v.id = any($2::uuid[])
      order by a."timeMs", a."createdAt"`,
    [userId, videoIds],
  );
  const byVideo: Record<string, Angle[]> = Object.fromEntries(videoIds.map((id) => [id, []]));
  for (const row of rows) byVideo[row.videoId]?.push(toAngle(row));
  return byVideo;
}

/**
 * 本人の見られる動画に測定を1つ足す。度数は呼ぶ側が点から求めた値（ブラウザの値ではない）。
 * 動画の行を for update で押さえてから数えるので、同時に足しても上限を抜けない。
 * ほかの人の動画・消えた動画なら 'denied'、上限に達していれば 'limit'
 */
export async function addVideoAngle(
  userId: string,
  angle: Omit<Angle, 'id'> & { videoId: string },
  limit: number,
): Promise<Angle | 'denied' | 'limit'> {
  const client = await db().connect();
  try {
    await client.query('begin');
    const { rowCount: own } = await client.query(
      `select 1 from video v where v.id = $2 and ${OWN_LIVE_VIDEO} for update`,
      [userId, angle.videoId],
    );
    if (own !== 1) {
      await client.query('rollback');
      return 'denied';
    }
    // 数えるのはロックを取ったあとの別の文で（同じ文の中で数えると、ロックを待つ前の古い数を見て上限を抜けた）
    const { rows: counted } = await client.query<{ count: string }>(
      `select count(*) from video_angle where "videoId" = $1`,
      [angle.videoId],
    );
    if (Number(counted[0]?.count) >= limit) {
      await client.query('rollback');
      return 'limit';
    }
    const [p1, p2, p3] = angle.points;
    const { rows } = await client.query<VideoAngleRow>(
      `insert into video_angle as a ("videoId", name, kind, "timeMs", "frameWidth", "frameHeight",
                                      x1, y1, x2, y2, x3, y3, degrees)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       returning ${angleColumns}`,
      [
        angle.videoId,
        angle.name,
        angle.kind,
        toMs(angle.time),
        angle.frameWidth,
        angle.frameHeight,
        p1?.x,
        p1?.y,
        p2?.x,
        p2?.y,
        p3?.x ?? null,
        p3?.y ?? null,
        angle.degrees,
      ],
    );
    await client.query('commit');
    const row = rows[0];
    if (!row) throw new Error('video_angle insert returned no row');
    return toAngle(row);
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/** 本人の見られる動画の測定を1つ消す。消せたら true（ほかの人の測定・消えた動画のものは消さない） */
export async function deleteVideoAngle(userId: string, id: string): Promise<boolean> {
  const { rowCount } = await db().query(
    `delete from video_angle a using video v
      where a.id = $2 and v.id = a."videoId" and ${OWN_LIVE_VIDEO}`,
    [userId, id],
  );
  return rowCount === 1;
}

/** 送れなかった枠を外し、R2 から消すための置き場所を返す */
export async function releaseVideo(userId: string, id: string): Promise<string | null> {
  const { rows } = await db().query<{ objectKey: string }>(
    `delete from video where "userId" = $1 and id = $2 and status = 'pending' returning "objectKey"`,
    [userId, id],
  );
  return rows[0]?.objectKey ?? null;
}

/** 1本を消し、R2 から消すための置き場所を返す */
export async function deleteVideo(userId: string, id: string): Promise<string | null> {
  const { rows } = await db().query<{ objectKey: string }>(
    `delete from video where "userId" = $1 and id = $2 returning "objectKey"`,
    [userId, id],
  );
  return rows[0]?.objectKey ?? null;
}

/** 動画の合計の大きさ（届いていない枠も含む。期限を過ぎた動画は数えない） */
export async function videoUsage(userId: string): Promise<number> {
  const { rows } = await db().query<{ total: string }>(
    `select coalesce(sum("sizeBytes"), 0) as total from video where "userId" = $1 and ${LIVE_VIDEO}`,
    [userId],
  );
  return Number(rows[0]!.total);
}

export type SavedMenu = {
  level: MenuLevel;
  model: string;
  menu: Menu;
  /** 練習時間（分）。チャットの前に作ったメニューには無い */
  minutes: number | null;
  /** チャットで直すたびに 1 ずつ上がる */
  version: number;
};

/** その日の AI のメニュー。無ければ null */
export async function getMenu(userId: string, day: string): Promise<SavedMenu | null> {
  const { rows } = await db().query<SavedMenu>(
    `select level, model, menu, minutes, version from practice_menu where "userId" = $1 and day = $2`,
    [userId, day],
  );
  return rows[0] ?? null;
}

/** その日に AI のメニューがあるか（記録の日の画面のリンク用） */
export async function hasMenu(userId: string, day: string): Promise<boolean> {
  const { rowCount } = await db().query(
    `select 1 from practice_menu where "userId" = $1 and day = $2`,
    [userId, day],
  );
  return rowCount === 1;
}

/** メニューを保存する。その日にもうあれば保存せず false（1日に1つ。二度押しで2回作らせない） */
export async function saveMenu(
  userId: string,
  day: string,
  saved: Omit<SavedMenu, 'version'>,
): Promise<boolean> {
  const { rowCount } = await db().query(
    `insert into practice_menu ("userId", day, level, model, menu, minutes) values ($1, $2, $3, $4, $5, $6)
     on conflict ("userId", day) do nothing`,
    [userId, day, saved.level, saved.model, JSON.stringify(saved.menu), saved.minutes],
  );
  return rowCount === 1;
}

export type MenuMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** assistant の返事で直したメニューの版。直さなかったら null */
  version: number | null;
};

/** その日のチャット。古い順（同じ時刻に入れた相談と返事は、相談が先） */
export async function listMenuMessages(userId: string, day: string): Promise<MenuMessage[]> {
  const { rows } = await db().query<MenuMessage>(
    `select id, role, content, version from menu_message
      where "userId" = $1 and day = $2 order by "createdAt", role desc`,
    [userId, day],
  );
  return rows;
}

/**
 * 相談と返事を保存し、直したメニューがあれば版を上げて上書きする（直さなかった返事では版を変えない）。
 * 読んだときの版（fromVersion）から変わっていたら何もせず false（別の画面で同時に直したとき、後の方を捨てる）
 */
export async function saveMenuExchange(
  userId: string,
  day: string,
  exchange: {
    fromVersion: number;
    question: string;
    reply: string;
    revised: { level: MenuLevel; model: string; menu: Menu; minutes: number } | null;
  },
): Promise<boolean> {
  const client = await db().connect();
  try {
    await client.query('begin');
    const { rows } = await client.query<{ version: number }>(
      `update practice_menu
          set version = version + (case when $6::jsonb is null then 0 else 1 end),
              level = coalesce($4, level), model = coalesce($5, model),
              menu = coalesce($6::jsonb, menu), minutes = coalesce($7, minutes)
        where "userId" = $1 and day = $2 and version = $3
        returning version`,
      [
        userId,
        day,
        exchange.fromVersion,
        exchange.revised?.level ?? null,
        exchange.revised?.model ?? null,
        exchange.revised ? JSON.stringify(exchange.revised.menu) : null,
        exchange.revised?.minutes ?? null,
      ],
    );
    const version = rows[0]?.version;
    if (version === undefined) {
      await client.query('rollback');
      return false;
    }
    await client.query(
      `insert into menu_message ("userId", day, role, content, version, "createdAt")
       values ($1, $2, 'user', $3, null, now()), ($1, $2, 'assistant', $4, $5, now())`,
      [userId, day, exchange.question, exchange.reply, exchange.revised ? version : null],
    );
    await client.query('commit');
    return true;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/** AI を呼んだ用途。メニュー、相談、大会の取り込み（ai_call の柵と同じ） */
export type AiCallKind = 'menu' | 'chat' | 'meetImport';

/**
 * 上限（その日と、その日と同じ月の回数）に収まっていれば、AI を1回呼ぶ記録を入れて true を返す。
 * 人ごとの鍵の中で数えてから入れるので、同時に送られても上限を超えない
 */
export async function claimAiCall(
  userId: string,
  day: string,
  kind: AiCallKind,
  model: string,
  limit: { perDay: number; perMonth: number },
): Promise<boolean> {
  const client = await db().connect();
  try {
    await client.query('begin');
    await client.query(`select pg_advisory_xact_lock(hashtext('ai_call:' || $1))`, [userId]);
    const { rows } = await client.query<{ today: number; month: number }>(
      `select (count(*) filter (where day = $2::date))::integer as today, count(*)::integer as month
         from ai_call
        where "userId" = $1 and kind = $3 and date_trunc('month', day) = date_trunc('month', $2::date)`,
      [userId, day, kind],
    );
    if (rows[0]!.today >= limit.perDay || rows[0]!.month >= limit.perMonth) {
      await client.query('rollback');
      return false;
    }
    await client.query(`insert into ai_call ("userId", day, kind, model) values ($1, $2, $3, $4)`, [
      userId,
      day,
      kind,
      model,
    ]);
    await client.query('commit');
    return true;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * 通知の宛先を保存する。同じ宛先がもうあれば、鍵と言語と持ち主を今の人で置き換える
 * （宛先はブラウザのもの。前の人がログアウトの片付けをできずに残った行も、今ログインしている人のものにする）
 */
export async function savePushSubscription(
  userId: string,
  target: PushTarget,
  locale: Locale,
): Promise<void> {
  await db().query(
    `insert into push_subscription (endpoint, "userId", p256dh, auth, locale)
     values ($1, $2, $3, $4, $5)
     on conflict (endpoint) do update set "userId" = excluded."userId", p256dh = excluded.p256dh,
       auth = excluded.auth, locale = excluded.locale`,
    [target.endpoint, userId, target.keys.p256dh, target.keys.auth, locale],
  );
}

/** 本人の宛先を1つ消す（通知を切ったとき、この端末でログアウトするとき） */
export async function deletePushSubscription(userId: string, endpoint: string): Promise<void> {
  await db().query(`delete from push_subscription where "userId" = $1 and endpoint = $2`, [
    userId,
    endpoint,
  ]);
}

/*
 * 大会の前日の知らせの Cron（src/app/api/cron/meet-reminder）だけが使う。本人を決めずに、全員の行を読み書きする
 */

/** 通知を入れている人の、from から to までの大会を、宛先ごとに読む（誰に送るかは src/lib/meet-reminder.ts が選ぶ） */
export async function listReminderRows(from: string, to: string): Promise<ReminderRow[]> {
  const { rows } = await db().query<ReminderRow>(
    `select s.endpoint, s.p256dh, s.auth, s.locale, s."userId", p."timeZone",
            c.id as "competitionId", c.name, to_char(c.day, 'YYYY-MM-DD') as day
       from push_subscription s
       join profile p on p."userId" = s."userId"
       join competition c on c."userId" = s."userId" and c.day between $1 and $2
      order by s."createdAt"`,
    [from, to],
  );
  return rows;
}

/** 送った印の残す日数。前日の知らせの印は、大会が過ぎれば要らない */
const PUSH_SENT_KEEP_DAYS = 30;

/**
 * 知らせの印を付ける。初めて付けられた key だけを返す（送る前に付け、付けられたものだけ送る。二度送らない）。
 * 古い印は同じ文で消す（DB への往復を増やさない）
 */
export async function claimPushKeys(keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const { rows } = await db().query<{ key: string }>(
    `with old as (delete from push_sent where "sentAt" < now() - make_interval(days => $2))
     insert into push_sent (key) select unnest($1::text[]) on conflict (key) do nothing returning key`,
    [keys, PUSH_SENT_KEEP_DAYS],
  );
  return new Set(rows.map((row) => row.key));
}

/** 送れなかった知らせの印を外す（印を付けたまま失敗すると、その知らせは二度と送られない） */
export async function releasePushKeys(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await db().query(`delete from push_sent where key = any($1::text[])`, [keys]);
}

/** 通知サービスが無効と返した宛先を消す */
export async function deletePushEndpoints(endpoints: string[]): Promise<void> {
  if (endpoints.length === 0) return;
  await db().query(`delete from push_subscription where endpoint = any($1::text[])`, [endpoints]);
}

/*
 * 管理の画面（/admin）だけが使う。ほかの関数と違い、本人以外の行を読み書きする。
 * 呼ぶ前に、ログインしている人が管理者か（src/lib/admin.ts の isAdmin）を必ず確かめる
 */

export type AdminUser = { id: string; name: string; email: string; plan: Plan };

/**
 * プロフィールを作った人を、登録の新しい順に読む。query があれば、メールか名前にその語を含む人だけ。
 * % と _ は語のまま探す（LIKE の記号として効かせない）
 */
export async function listUsersForAdmin(query: string | null, limit: number): Promise<AdminUser[]> {
  const pattern = query === null ? null : `%${query.replace(/[\\%_]/g, '\\$&')}%`;
  const { rows } = await db().query<AdminUser>(
    `select u.id, u.name, u.email, p.plan
       from profile p join "user" u on u.id = p."userId"
      where $1::text is null or u.email ilike $1 escape '\\' or u.name ilike $1 escape '\\'
      order by u."createdAt" desc, u.id
      limit $2`,
    [pattern, limit],
  );
  return rows;
}

/** 1人のプランを変える。プロフィールが無ければ何もせず false */
export async function setPlan(userId: string, plan: Plan): Promise<boolean> {
  const { rowCount } = await db().query(
    `update profile set plan = $2, "updatedAt" = now() where "userId" = $1`,
    [userId, plan],
  );
  return rowCount === 1;
}

export type AdminTeam = {
  id: string;
  name: string;
  /** コーチの表示名（名前の順） */
  coaches: string[];
  memberCount: number;
  plan: TeamPlan;
};

/**
 * チームを、作った新しい順に読む。query があれば、チームの名前か、コーチのメールか名前にその語を含むチームだけ。
 * 人の検索と同じ語で探せるように、コーチの名前とメールも見る
 */
export async function listTeamsForAdmin(query: string | null, limit: number): Promise<AdminTeam[]> {
  const pattern = query === null ? null : `%${query.replace(/[\\%_]/g, '\\$&')}%`;
  const { rows } = await db().query<AdminTeam>(
    `select t.id, t.name, t.plan,
            coalesce((select array_agg(u.name order by u.name)
                        from team_coach c join "user" u on u.id = c."userId"
                       where c."teamId" = t.id), '{}') as coaches,
            (select count(*)::int from team_member m where m."teamId" = t.id) as "memberCount"
       from team t
      where $1::text is null or t.name ilike $1 escape '\\'
         or exists (select 1 from team_coach c join "user" u on u.id = c."userId"
                     where c."teamId" = t.id
                       and (u.email ilike $1 escape '\\' or u.name ilike $1 escape '\\'))
      order by t."createdAt" desc, t.id
      limit $2`,
    [pattern, limit],
  );
  return rows;
}

/** 1チームのプランを変える。チームが無ければ何もせず false */
export async function setTeamPlan(teamId: string, plan: TeamPlan): Promise<boolean> {
  const { rowCount } = await db().query(`update team set plan = $2 where id = $1`, [teamId, plan]);
  return rowCount === 1;
}

/*
 * チームとコーチ（2026-10-14。src/lib/teams.ts）。コーチの関数は、どの文の中でも
 * 「押した人がそのチームのコーチか」と「相手がいまそのチームの選手か」を確かめる（呼ぶ側の確かめに頼らない）。
 * 確かめられなければ空か null を返し、画面は notFound にする
 */

/** $1 の人が、$2 のチームのコーチか */
const IS_COACH = `exists (select 1 from team_coach c where c."teamId" = $2 and c."userId" = $1)`;

/** $1 の人が $2 のチームのコーチで、$3 の人がいまそのチームの選手か */
const COACH_SEES = `exists (select 1 from team_coach c join team_member m on m."teamId" = c."teamId"
  where c."teamId" = $2 and c."userId" = $1 and m."userId" = $3)`;

/** コーチが選手の記録を読むときの組（コーチ・チーム・選手）。文ごとに COACH_SEES で確かめる */
export type CoachAccess = { coachId: string; teamId: string; memberId: string };

const accessParams = (access: CoachAccess) => [access.coachId, access.teamId, access.memberId];

/**
 * 切った招待（revoked という with の行）からの、待っている保護者へのお願いを切る。
 * 切った招待では保護者が同意しても入れないので、本人の画面に「待っています」と残さず、新しい招待で送り直せるようにする
 */
const CANCEL_REVOKED_REQUESTS = `update guardian_consent_request r
     set "cancelledAt" = now(), "expiresAt" = least(r."expiresAt", now())
   where r."inviteId" in (select id from revoked) and r."usedAt" is null and r."cancelledAt" is null`;

/** チームを作り、作った人をコーチにする。チームの id を返す */
export async function createTeam(userId: string, name: string): Promise<string> {
  const client = await db().connect();
  try {
    await client.query('begin');
    const { rows } = await client.query<{ id: string }>(
      `insert into team (name) values ($1) returning id`,
      [name],
    );
    const id = rows[0]!.id;
    await client.query(`insert into team_coach ("teamId", "userId") values ($1, $2)`, [id, userId]);
    await client.query('commit');
    return id;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/** チームの名前を変える。コーチだけ。変えられたら true */
export async function renameTeam(coachId: string, teamId: string, name: string): Promise<boolean> {
  const { rowCount } = await db().query(`update team set name = $3 where id = $2 and ${IS_COACH}`, [
    coachId,
    teamId,
    name,
  ]);
  return rowCount === 1;
}

/** チームを消す。コーチだけ。選手の記録には触れない（参加・招待・チームへのお願いの行だけが一緒に消える） */
export async function deleteTeam(coachId: string, teamId: string): Promise<boolean> {
  const { rowCount } = await db().query(`delete from team where id = $2 and ${IS_COACH}`, [
    coachId,
    teamId,
  ]);
  return rowCount === 1;
}

/** コーチの画面に出すチーム。使える招待があれば、その期限 */
export type CoachedTeam = { id: string; name: string; inviteExpiresAt: string | null };

/** コーチしているチームを1つ。コーチでなければ null */
export async function getCoachedTeam(coachId: string, teamId: string): Promise<CoachedTeam | null> {
  const { rows } = await db().query<CoachedTeam>(
    `select t.id, t.name,
            (select to_char(max(i."expiresAt") at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
               from team_invite i
              where i."teamId" = t.id and i."revokedAt" is null and i."expiresAt" > now()) as "inviteExpiresAt"
       from team t where t.id = $2 and ${IS_COACH}`,
    [coachId, teamId],
  );
  return rows[0] ?? null;
}

/** コーチしているチーム（作った順）と選手の数 */
export async function listCoachedTeams(
  userId: string,
): Promise<{ id: string; name: string; memberCount: number }[]> {
  const { rows } = await db().query<{ id: string; name: string; memberCount: number }>(
    `select t.id, t.name,
            (select count(*)::integer from team_member m where m."teamId" = t.id) as "memberCount"
       from team t join team_coach c on c."teamId" = t.id
      where c."userId" = $1 order by t."createdAt", t.id`,
    [userId],
  );
  return rows;
}

/** 選手として入っているチーム（入った順）とコーチの表示名 */
export async function listMemberships(
  userId: string,
): Promise<{ id: string; name: string; coaches: string[]; joinedAt: Date }[]> {
  const { rows } = await db().query<{
    id: string;
    name: string;
    coaches: string[];
    joinedAt: Date;
  }>(
    `select t.id, t.name, ${TEAM_COACH_NAMES} as coaches, m."joinedAt"
       from team_member m join team t on t.id = m."teamId"
      where m."userId" = $1 order by m."joinedAt", t.id`,
    [userId],
  );
  return rows;
}

/**
 * 招待を作る。コーチだけ。前の招待は切る（使えるリンクはチームに1つ）。作れたら期限、コーチでなければ null。
 * 同時に2回押しても、使えるリンクを2つ残さないように、チームの行を押さえてから切る
 */
export async function createInvite(
  coachId: string,
  teamId: string,
  tokenHash: string,
  days: number,
): Promise<Date | null> {
  const client = await db().connect();
  try {
    await client.query('begin');
    const { rowCount } = await client.query(
      `select 1 from team where id = $2 and ${IS_COACH} for update`,
      [coachId, teamId],
    );
    if (rowCount !== 1) {
      await client.query('rollback');
      return null;
    }
    await client.query(
      `with revoked as (
         update team_invite set "revokedAt" = now() where "teamId" = $1 and "revokedAt" is null
         returning id)
       ${CANCEL_REVOKED_REQUESTS}`,
      [teamId],
    );
    const { rows } = await client.query<{ expiresAt: Date }>(
      `insert into team_invite ("teamId", "tokenHash", "expiresAt")
       values ($1, $2, now() + make_interval(days => $3::integer)) returning "expiresAt"`,
      [teamId, tokenHash, days],
    );
    await client.query('commit');
    return rows[0]!.expiresAt;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/** 招待を切る（使えるものすべて）。コーチだけ。その招待からの、待っている保護者へのお願いも切る */
export async function revokeInvites(coachId: string, teamId: string): Promise<void> {
  await db().query(
    `with revoked as (
       update team_invite set "revokedAt" = now()
        where "teamId" = $2 and "revokedAt" is null and ${IS_COACH}
        returning id)
     ${CANCEL_REVOKED_REQUESTS}`,
    [coachId, teamId],
  );
}

/** 招待の画面に出すもの。鍵はハッシュで探す */
export type InviteInfo = {
  inviteId: string;
  teamId: string;
  teamName: string;
  coaches: string[];
  revokedAt: Date | null;
  expiresAt: Date;
};

/** 招待のリンクの行と、チームの名前とコーチの表示名。無ければ null */
export async function findInvite(tokenHash: string): Promise<InviteInfo | null> {
  const { rows } = await db().query<InviteInfo>(
    `select i.id as "inviteId", t.id as "teamId", t.name as "teamName", ${TEAM_COACH_NAMES} as coaches,
            i."revokedAt", i."expiresAt"
       from team_invite i join team t on t.id = i."teamId"
      where i."tokenHash" = $1`,
    [tokenHash],
  );
  return rows[0] ?? null;
}

/** この人とチームのつながり（コーチか、選手か） */
export async function teamRelation(
  userId: string,
  teamId: string,
): Promise<{ coach: boolean; member: boolean }> {
  const { rows } = await db().query<{ coach: boolean; member: boolean }>(
    `select ${IS_COACH} as coach,
            exists (select 1 from team_member m where m."teamId" = $2 and m."userId" = $1) as member`,
    [userId, teamId],
  );
  return rows[0] ?? { coach: false, member: false };
}

export type JoinResult = 'joined' | 'already' | 'invalid' | 'coach' | 'guardian' | 'ask';

/**
 * 本人の同意でチームに入る（招待の画面の「同意して参加」）。年齢の確かめもこの中で行う:
 * - 16歳未満（生年月日か、前の答え）は入れずに guardian（保護者の同意で入る）
 * - 生年月日が無く16歳以上かを答えていない人は、declare16Plus（「16歳以上です」と答えて押した）が無ければ ask。
 *   答えて押したら答えを残す。もう16歳未満と分かっている人の答えは上書きしない（AI コーチの consentToAi と同じ）
 * - 招待が切れている・期限が過ぎた・知らない鍵は invalid、そのチームのコーチは coach（年齢より先に見る）、もう入っていれば already
 * プロフィールの行を押さえてから決める（同時に生年月日を変えても、古い年齢で入らないように）
 */
export async function joinTeamBySelf(
  userId: string,
  tokenHash: string,
  declare16Plus: boolean,
  now: Date = new Date(),
): Promise<JoinResult> {
  const client = await db().connect();
  const finish = async (result: JoinResult, commit = false) => {
    await client.query(commit ? 'commit' : 'rollback');
    return result;
  };
  try {
    await client.query('begin');
    const { rows: invites } = await client.query<{ teamId: string }>(
      `select "teamId" from team_invite
        where "tokenHash" = $1 and "revokedAt" is null and "expiresAt" > now()`,
      [tokenHash],
    );
    const teamId = invites[0]?.teamId;
    if (!teamId) return await finish('invalid');
    // コーチかどうかは年齢より先に見る（16歳未満や年齢を答えていないコーチに、保護者の欄や年齢の問いを出さない）
    const { rows: relation } = await client.query<{ coach: boolean }>(
      `select ${IS_COACH} as coach`,
      [userId, teamId],
    );
    if (relation[0]?.coach) return await finish('coach');
    const { rows: profiles } = await client.query<{
      birthdate: string | null;
      ageDeclared16Plus: boolean | null;
      timeZone: string;
    }>(
      `select to_char(birthdate, 'YYYY-MM-DD') as birthdate, "ageDeclared16Plus", "timeZone"
         from profile where "userId" = $1 for update`,
      [userId],
    );
    const profile = profiles[0];
    if (!profile) return await finish('invalid');
    const declared =
      declare16Plus && profile.ageDeclared16Plus === null ? true : profile.ageDeclared16Plus;
    const consenter = consenterFor({
      birthdate: profile.birthdate,
      declared16Plus: declared,
      today: todayIn(profile.timeZone, now),
    });
    if (consenter !== 'self') return await finish(consenter);
    if (profile.birthdate === null && profile.ageDeclared16Plus === null) {
      await client.query(
        `update profile set "ageDeclared16Plus" = true, "updatedAt" = now() where "userId" = $1`,
        [userId],
      );
    }
    const { rowCount } = await client.query(
      `insert into team_member ("teamId", "userId", "consentedAt", "consentBy")
       values ($1, $2, now(), 'self') on conflict ("teamId", "userId") do nothing`,
      [teamId, userId],
    );
    return await finish(rowCount === 1 ? 'joined' : 'already', true);
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * 選手としてのつながりを消す（抜ける・外される）。消したときから、コーチはこの人の記録を見られない。
 * 保護者の同意で入った人の、その同意の記録（保護者のメールアドレス）も一緒に消す
 */
async function endMembership(
  teamId: string,
  memberId: string,
  /** 外すコーチ。null は本人が抜けるとき */
  coachId: string | null,
): Promise<boolean> {
  const { rows } = await db().query<{ gone: number }>(
    `with gone as (
       delete from team_member
        where "teamId" = $2 and "userId" = $3
          and ($1::text is null or ${IS_COACH})
        returning 1),
     consent as (
       delete from guardian_consent_request r
        where exists (select 1 from gone) and r."userId" = $3 and r.purpose = 'team'
          and r."inviteId" in (select i.id from team_invite i where i."teamId" = $2))
     select count(*)::integer as gone from gone`,
    [coachId, teamId, memberId],
  );
  return rows[0]?.gone === 1;
}

/** チームから抜ける（本人）。抜けたら true */
export async function leaveTeam(userId: string, teamId: string): Promise<boolean> {
  return endMembership(teamId, userId, null);
}

/** 選手をチームから外す。コーチだけ。外せたら true */
export async function removeMember(
  coachId: string,
  teamId: string,
  memberId: string,
): Promise<boolean> {
  return endMembership(teamId, memberId, coachId);
}

/** コーチの画面の選手の一覧の1行（印は src/lib/teams.ts の rosterFlags で付ける） */
export type RosterRow = {
  userId: string;
  name: string;
  events: JumpEvent[];
  timeZone: string;
  /** 試技か体調を入れた最新の日 */
  lastDay: string | null;
  /** 直近 FLAG_WINDOW_DAYS 日（選手の時間帯）で体調を入れた最新の日と、その値 */
  latestCondition: { day: string; value: number } | null;
  /** 直近 FLAG_WINDOW_DAYS 日で疲労を入れた最新の日と、その値（体調だけの新しい日に隠れないよう、体調とは別に取る） */
  latestFatigue: { day: string; value: number } | null;
  /** 痛みのメモがある最新の日 */
  lastPainDay: string | null;
  /** 種目ごとの、試技を入れた最新の日のいちばん良い記録 */
  latestBests: { event: JumpEvent; day: string; markM: number }[];
  /** 直近 videoDays 日の動画の本数 */
  videos: number;
};

/** 選手 m の、直近 days 日（days は日数の引数の番号。選手 p の時間帯の今日を含む）で column を入れた最新の日と値 */
const latestInWindow = (column: 'condition' | 'fatigue', days: string) =>
  `(select json_build_object('day', to_char(l.day, 'YYYY-MM-DD'), 'value', l.${column})
      from day_log l
     where l."userId" = m."userId" and l.${column} is not null
       and l.day between (now() at time zone p."timeZone")::date - (${days}::integer - 1)
                     and (now() at time zone p."timeZone")::date
     order by l.day desc limit 1)`;

/** 選手 m の、痛みのメモがある最新の日 */
const LAST_PAIN_DAY = `(select to_char(max(l.day), 'YYYY-MM-DD') from day_log l
   where l."userId" = m."userId" and btrim(coalesce(l.injury, '')) <> '')`;

/** チームの選手の一覧。コーチでなければ空 */
export async function teamRoster(
  coachId: string,
  teamId: string,
  videoDays: number,
): Promise<RosterRow[]> {
  const { rows } = await db().query<
    Omit<RosterRow, 'latestBests'> & {
      latestBests: { event: JumpEvent; day: string; markM: string | number }[] | null;
    }
  >(
    `select u.id as "userId", u.name, p.events, p."timeZone",
            to_char(greatest((select max(a.day) from attempt a where a."userId" = m."userId"),
                             (select max(l.day) from day_log l where l."userId" = m."userId")), 'YYYY-MM-DD') as "lastDay",
            ${latestInWindow('condition', '$4')} as "latestCondition",
            ${latestInWindow('fatigue', '$4')} as "latestFatigue",
            ${LAST_PAIN_DAY} as "lastPainDay",
            (select json_agg(json_build_object('event', b.event, 'day', b.day, 'markM', b.best) order by b.event)
               from (select distinct on (a.event) a.event, to_char(a.day, 'YYYY-MM-DD') as day,
                            max(a."markM") over (partition by a.event, a.day) as best
                       from attempt a where a."userId" = m."userId"
                      order by a.event, a.day desc) b) as "latestBests",
            (select count(*)::integer from video v
              where v."userId" = m."userId" and v.status = 'ready' and v."expiresAt" > now()
                and v.day > (now() at time zone p."timeZone")::date - $3::integer) as videos
       from team_member m
       join team_coach c on c."teamId" = m."teamId" and c."userId" = $1
       join "user" u on u.id = m."userId"
       join profile p on p."userId" = m."userId"
      where m."teamId" = $2`,
    [coachId, teamId, videoDays, FLAG_WINDOW_DAYS],
  );
  return rows.map((row) => ({
    ...row,
    latestBests: (row.latestBests ?? []).map((b) => ({ ...b, markM: Number(b.markM) })),
  }));
}

/** ホームのチームのカードの1行。コーチしているチームと、選手の数と、印のある選手の数 */
export type CoachedTeamSummary = { id: string; name: string; memberCount: number; flagged: number };

/**
 * コーチしているチーム（作った順）ごとの、選手の数と印のある選手の数。全部のチームを1つの文で読む。
 * 印は選手の一覧と同じ rosterFlags で付ける（線と日数がずれないように）。コーチしていなければ空
 */
export async function coachedTeamSummaries(userId: string): Promise<CoachedTeamSummary[]> {
  // チームごとに選手の行（選手がいなければ member の列が null の1行）。
  // 選手はコーチの行と同じチームの team_member にいまいる人だけ（COACH_SEES と同じ確かめを join で）
  const { rows } = await db().query<{
    id: string;
    name: string;
    memberId: string | null;
    timeZone: string | null;
    lastPainDay: string | null;
    latestFatigue: { day: string; value: number } | null;
  }>(
    `select t.id, t.name, m."userId" as "memberId", p."timeZone",
            ${LAST_PAIN_DAY} as "lastPainDay",
            ${latestInWindow('fatigue', '$2')} as "latestFatigue"
       from team_coach c
       join team t on t.id = c."teamId"
       left join (team_member m join profile p on p."userId" = m."userId") on m."teamId" = c."teamId"
      where c."userId" = $1
      order by t."createdAt", t.id`,
    [userId, FLAG_WINDOW_DAYS],
  );
  const teams = new Map<string, CoachedTeamSummary>();
  for (const row of rows) {
    const team = teams.get(row.id) ?? { id: row.id, name: row.name, memberCount: 0, flagged: 0 };
    teams.set(row.id, team);
    if (row.memberId === null || row.timeZone === null) continue;
    team.memberCount += 1;
    if (rosterFlags(row, todayIn(row.timeZone)).length > 0) team.flagged += 1;
  }
  return [...teams.values()];
}

/** コーチが見る選手。コーチでないか、いまの選手でなければ null */
export async function getMemberForCoach(access: CoachAccess): Promise<{
  name: string;
  events: JumpEvent[];
  timeZone: string;
  joinedAt: Date;
} | null> {
  const { rows } = await db().query<{
    name: string;
    events: JumpEvent[];
    timeZone: string;
    joinedAt: Date;
  }>(
    `select u.name, p.events, p."timeZone", m."joinedAt"
       from team_member m join "user" u on u.id = m."userId" join profile p on p."userId" = m."userId"
      where m."teamId" = $2 and m."userId" = $3 and ${COACH_SEES}`,
    accessParams(access),
  );
  return rows[0] ?? null;
}

/** コーチが見る、選手の from から to までの試技（古い順） */
export async function listMemberAttemptsForCoach(
  access: CoachAccess,
  from: string,
  to: string,
): Promise<Attempt[]> {
  const { rows } = await db().query<AttemptRow>(
    `select ${attemptColumns} from attempt
      where "userId" = $3 and day between $4 and $5 and ${COACH_SEES}
      order by day, "createdAt"`,
    [...accessParams(access), from, to],
  );
  return rows.map(toAttempt);
}

/** コーチが見る、選手の from から to までの体調・痛みのメモ・練習メモ（日付の古い順） */
export async function listMemberDayLogsForCoach(
  access: CoachAccess,
  from: string,
  to: string,
): Promise<(DayLog & { day: string })[]> {
  const { rows } = await db().query<DayLog & { day: string; sleepHours: string | null }>(
    `select to_char(day, 'YYYY-MM-DD') as day, condition, fatigue, "sleepHours", injury, note, "injuryStatus"
       from day_log where "userId" = $3 and day between $4 and $5 and ${COACH_SEES} order by day`,
    [...accessParams(access), from, to],
  );
  return rows.map((row) => ({ ...row, sleepHours: num(row.sleepHours) }));
}

/** コーチが見る、選手の大会すべて（日付の古い順） */
export async function listMemberCompetitionsForCoach(access: CoachAccess): Promise<Competition[]> {
  const { rows } = await db().query<Competition>(
    `select ${competitionColumns} from competition where "userId" = $3 and ${COACH_SEES}
      order by day, "startTime" nulls last`,
    accessParams(access),
  );
  return rows;
}

/**
 * コーチが見る、選手の大会の結果に使う試技（古い順）。大会の日に「大会」として入れたものだけを DB で絞る
 * （src/lib/competition-results.ts が使うのもこれだけ。練習の記録をすべて読まない）
 */
export async function listMemberCompetitionAttemptsForCoach(
  access: CoachAccess,
): Promise<AttemptMark[]> {
  // 結果は記録だけを使うので、細かい記録は読まない
  const { rows } = await db().query<AttemptMarkRow>(
    `select ${attemptMarkColumns} from attempt a
      where a."userId" = $3 and a.kind = 'competition'
        and exists (select 1 from competition c where c."userId" = $3 and c.day = a.day)
        and ${COACH_SEES}
      order by a.day, a."createdAt"`,
    accessParams(access),
  );
  return rows.map(toAttemptMark);
}

/** コーチが見る、選手の from から to までの動画（届いていて期限の過ぎていないもの。古い順） */
export async function listMemberVideosForCoach(
  access: CoachAccess,
  from: string,
  to: string,
): Promise<Video[]> {
  const { rows } = await db().query<Video>(
    `select ${videoColumns} from video
      where "userId" = $3 and day between $4 and $5 and status = 'ready' and ${LIVE_VIDEO}
        and ${COACH_SEES}
      order by day, "createdAt"`,
    [...accessParams(access), from, to],
  );
  return rows.map(toVideo);
}

/*
 * コーチと選手のコメント（2026-10-14。migration 0023）。やりとりは「選手・日・チーム」ごと。
 * コーチの読み書きは COACH_SEES を同じ文に入れる（選手が抜けたときから、そのチームのコーチは読めず書けない）。
 * 選手本人は、自分の日のやりとりをすべて読め、いま入っているチームにだけ書ける
 */

/** コメント1つ。byCoach は書き手が選手本人でないこと（＝そのチームのコーチ） */
export type DayComment = {
  id: string;
  teamId: string;
  day: string;
  authorId: string;
  authorName: string;
  byCoach: boolean;
  body: string;
  createdAt: Date;
};

const commentColumns = `d.id, d."teamId", to_char(d.day, 'YYYY-MM-DD') as day, d."authorId",
  u.name as "authorName", d."authorId" <> d."athleteId" as "byCoach", d.body, d."createdAt"`;

/** 選手本人が見る、その日のやりとり（どのチームのものも。古い順）。チームの名前つき */
export async function listDayComments(
  userId: string,
  day: string,
): Promise<(DayComment & { teamName: string })[]> {
  const { rows } = await db().query<DayComment & { teamName: string }>(
    `select ${commentColumns}, t.name as "teamName"
       from day_comment d join "user" u on u.id = d."authorId" join team t on t.id = d."teamId"
      where d."athleteId" = $1 and d.day = $2
      order by d."createdAt", d.id`,
    [userId, day],
  );
  return rows;
}

/** コーチが見る、選手の from から to までの、そのチームのやりとり（古い順） */
export async function listMemberCommentsForCoach(
  access: CoachAccess,
  from: string,
  to: string,
): Promise<DayComment[]> {
  const { rows } = await db().query<DayComment>(
    `select ${commentColumns}
       from day_comment d join "user" u on u.id = d."authorId"
      where d."athleteId" = $3 and d."teamId" = $2 and d.day between $4 and $5 and ${COACH_SEES}
      order by d."createdAt", d.id`,
    [...accessParams(access), from, to],
  );
  return rows;
}

/** コメントを書いた結果。denied は書けない（コーチでない・いまの選手でない・書けない日）、limit は書きすぎ */
export type CommentWrite = 'ok' | 'denied' | 'limit';

/**
 * コメントを1つ書く文。$1 書いた人、$2 チーム、$3 選手、$4 日、$5 本文。
 * 確かめ（access。$1〜$3 を使う）と、書ける日（選手の時間帯の今日を含む直近 MEMBER_RECENT_DAYS 日）と、
 * 書いた人の直近24時間の数（COMMENTS_PER_DAY まで）を、書く文と同じ文で確かめる。
 * 書ける日は選手の profile の時間帯で SQL の中で数える（src/lib/comments.ts の commentOpen と同じ線）
 */
async function insertComment(
  access: string,
  values: [authorId: string, teamId: string, athleteId: string, day: string, body: string],
): Promise<CommentWrite> {
  const { rows } = await db().query<{ recent: string | null; inserted: boolean }>(
    `with gate as (
       select (select count(*) from day_comment r
                where r."authorId" = $1 and r."createdAt" > now() - interval '24 hours') as recent
         from profile p
        where p."userId" = $3
          and $4::date between (now() at time zone p."timeZone")::date - ($6::int - 1)
                           and (now() at time zone p."timeZone")::date
          and ${access}
     ), ins as (
       insert into day_comment ("athleteId", day, "authorId", "teamId", body)
       select $3, $4::date, $1, $2, $5 from gate where recent < $7
       returning id
     )
     select (select recent from gate) as recent, exists (select 1 from ins) as inserted`,
    [...values, MEMBER_RECENT_DAYS, COMMENTS_PER_DAY],
  );
  const row = rows[0];
  if (!row || row.recent === null) return 'denied';
  if (row.inserted) return 'ok';
  return 'limit';
}

/** コーチが選手の日にコメントを書く。コーチでないか、相手がいまの選手でないか、書けない日なら書かずに denied */
export function addCommentAsCoach(
  access: CoachAccess,
  day: string,
  body: string,
): Promise<CommentWrite> {
  return insertComment(COACH_SEES, [
    ...(accessParams(access) as [string, string, string]),
    day,
    body,
  ]);
}

/** 選手が自分の日に、いま入っているチームのやりとりへ書く。入っていないか、書けない日なら書かずに denied */
export function addCommentAsAthlete(
  userId: string,
  teamId: string,
  day: string,
  body: string,
): Promise<CommentWrite> {
  return insertComment(
    `$1 = $3 and exists (select 1 from team_member m where m."teamId" = $2 and m."userId" = $3)`,
    [userId, teamId, userId, day, body],
  );
}

/**
 * 自分のコメントを消す。選手本人は自分の日のものをいつでも、コーチはいまも見られるもの（COACH_SEES と同じ確かめ）だけ。
 * 消せたら true
 */
export async function deleteComment(userId: string, id: string): Promise<boolean> {
  const { rowCount } = await db().query(
    `delete from day_comment d
      where d.id = $2 and d."authorId" = $1
        and (d."athleteId" = $1
             or exists (select 1 from team_coach c join team_member m on m."teamId" = c."teamId"
                         where c."teamId" = d."teamId" and c."userId" = $1 and m."userId" = d."athleteId"))`,
    [userId, id],
  );
  return rowCount === 1;
}

/** コメントの知らせの宛先と、知らせに載せる名前（選手の表示名とチームの名前）。toCoach は宛先がコーチの端末か */
export type CommentPushTargets = {
  athleteName: string;
  teamName: string;
  targets: (PushTarget & { locale: Locale; toCoach: boolean })[];
};

/**
 * コメントの知らせを送る宛先。そのチームのコーチ（書いた人を除く）の端末と、コーチが書いたときは選手の端末。
 * 選手がもうチームにいなければ null（書いたあとに抜けた）
 */
export async function commentPushTargets(input: {
  teamId: string;
  athleteId: string;
  authorId: string;
}): Promise<CommentPushTargets | null> {
  const { rows } = await db().query<{
    athleteName: string;
    teamName: string;
    endpoint: string | null;
    p256dh: string | null;
    auth: string | null;
    locale: Locale | null;
    toCoach: boolean | null;
  }>(
    `select u.name as "athleteName", t.name as "teamName", s.endpoint, s.p256dh, s.auth, s.locale,
            s."userId" <> $2 as "toCoach"
       from team_member m
       join team t on t.id = m."teamId"
       join "user" u on u.id = m."userId"
       left join push_subscription s on
         s."userId" in (select c."userId" from team_coach c where c."teamId" = $1 and c."userId" <> $3)
         or (s."userId" = $2 and $2 <> $3)
      where m."teamId" = $1 and m."userId" = $2
      order by s."createdAt"`,
    [input.teamId, input.athleteId, input.authorId],
  );
  if (rows.length === 0) return null;
  return {
    athleteName: rows[0]!.athleteName,
    teamName: rows[0]!.teamName,
    targets: rows.flatMap((row) =>
      row.endpoint && row.p256dh && row.auth && row.locale
        ? [
            {
              endpoint: row.endpoint,
              keys: { p256dh: row.p256dh, auth: row.auth },
              locale: row.locale,
              toCoach: row.toCoach === true,
            },
          ]
        : [],
    ),
  };
}
