import { z } from 'zod';
import { DETAIL_KEYS, DETAIL_RANGES, type DetailKey } from '@/lib/attempt-details';
import { optionalInteger, optionalNumber } from '@/lib/form';

const R = DETAIL_RANGES;

/** 送られてきた細かい記録の検査。画面の欄と同じ範囲。グリップはポールの長さを超えない */
export const attemptDetailsSchema = z
  .object({
    approachSteps: optionalInteger(R.approachSteps.min, R.approachSteps.max),
    approachLengthM: optionalNumber(R.approachLengthM.min, R.approachLengthM.max),
    boardOffsetCm: optionalNumber(R.boardOffsetCm.min, R.boardOffsetCm.max),
    poleLengthM: optionalNumber(R.poleLengthM.min, R.poleLengthM.max),
    poleStiffnessLb: optionalInteger(R.poleStiffnessLb.min, R.poleStiffnessLb.max),
    gripHeightM: optionalNumber(R.gripHeightM.min, R.gripHeightM.max),
    standardsCm: optionalNumber(R.standardsCm.min, R.standardsCm.max),
  })
  .refine(
    (d) => d.gripHeightM === null || d.poleLengthM === null || d.gripHeightM <= d.poleLengthM,
    { message: 'grip', path: ['gripHeightM'] },
  );

/** 範囲の外の欄の文言の鍵（errors.detailRange.*） */
export type DetailError = `detailRange.${DetailKey}` | 'grip';

/**
 * 弾いた理由を、画面の文言の鍵にする。どの欄が範囲の外かを言う（「詳細を確かめて」では、どれかわからない）。
 * グリップがポールより高いときは grip
 */
export function detailsError(error: z.ZodError | undefined): DetailError {
  const issue = error?.issues[0];
  if (issue?.message === 'grip') return 'grip';
  const key = DETAIL_KEYS.find((k) => k === issue?.path[0]) ?? DETAIL_KEYS[0];
  return `detailRange.${key}`;
}
