import { z } from 'zod';
import { MARK_MAX_SECONDS, MARKS, roundToMs } from '@/lib/video-marks';

/** 目印を1つ置く（time が null なら外す）ときの入力。置き直すと上書きする */
export const markInputSchema = z.object({
  videoId: z.uuid(),
  mark: z.enum(MARKS),
  time: z.number().finite().min(0).max(MARK_MAX_SECONDS).transform(roundToMs).nullable(),
});

export type MarkInput = z.input<typeof markInputSchema>;
