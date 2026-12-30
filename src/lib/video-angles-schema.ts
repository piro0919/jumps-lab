import { z } from 'zod';
import { ANGLE_FRAME_MAX_PX } from '@/lib/limits';
import { ANGLE_KINDS, ANGLE_NAMES, POINTS_NEEDED } from '@/lib/video-angles';
import { MARK_MAX_SECONDS, roundToMs } from '@/lib/video-marks';

/** 測り方によらない、点の数の下限と上限 */
const MIN_POINTS = Math.min(...Object.values(POINTS_NEEDED));
const MAX_POINTS = Math.max(...Object.values(POINTS_NEEDED));

const pointSchema = z.object({
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
});

const frameSide = z.number().int().min(1).max(ANGLE_FRAME_MAX_PX);

/** 測定を1つ保存するときの入力。度数は受け取らず、サーバーが点から求める */
export const angleInputSchema = z
  .object({
    videoId: z.uuid(),
    name: z.enum(ANGLE_NAMES),
    kind: z.enum(ANGLE_KINDS),
    time: z.number().finite().min(0).max(MARK_MAX_SECONDS).transform(roundToMs),
    // 点の数の上限を先に縛る（長い配列を最後まで読んでから refine で落とさない）
    points: z.array(pointSchema).min(MIN_POINTS).max(MAX_POINTS),
    frameWidth: frameSide,
    frameHeight: frameSide,
  })
  .refine((input) => input.points.length === POINTS_NEEDED[input.kind], { path: ['points'] });

export type AngleInput = z.input<typeof angleInputSchema>;
