import { z } from 'zod';
import { TRIALS, TRIALS_PER_HEIGHT } from '@/lib/height-series';
import { HEIGHT_SERIES_MAX_ROWS } from '@/lib/limits';
import { TENTH_MM_PER_M } from '@/lib/units';

/** メートルを DB と同じ 0.1mm に丸める。サーバーの読み（heightSeriesSchema）と入力の欄の両方で同じ値を確かめるため */
const toTenthMm = (meters: number) => Math.round(meters * TENTH_MM_PER_M) / TENTH_MM_PER_M;

/**
 * 送られてきた高さごとの結果（フォームの隠しの欄の JSON）。空なら null。
 * 形だけをここで見て、規則は checkSeries で見る
 */
export const heightSeriesSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  },
  z
    .array(
      z.object({
        heightM: z.number().finite().transform(toTenthMm),
        trials: z.array(z.enum(TRIALS)).max(TRIALS_PER_HEIGHT),
      }),
    )
    .max(HEIGHT_SERIES_MAX_ROWS)
    // 高さが1つも無いのは「高さごとに入れていない」と同じ
    .transform((rows) => (rows.length === 0 ? null : rows))
    .nullable(),
);
