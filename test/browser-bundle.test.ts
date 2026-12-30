import { describe, expect, it } from 'vitest';
import { appEntries, browserFiles, readModule } from './module-graph';

/**
 * ブラウザへ配るファイルに、サーバーでしか使わない重いパッケージを入れない。
 * 入れても型検査も画面も通ったまま、転送量だけが増える
 */
describe('ブラウザへ配るファイル', () => {
  const files = browserFiles(appEntries());

  it('配るファイルを拾えている（拾い方が壊れて 0 件で通らないように）', () => {
    expect(files).toContain('components/attempt-form.tsx');
    // 'use client' の無い、画面から読まれるだけのファイルも
    expect(files).toContain('lib/height-series.ts');
    // Server Action の先と、型だけの読み込みの先は配られない
    expect(files).not.toContain('app/actions/today.ts');
    expect(files).not.toContain('lib/data.ts');
  });

  // zod（圧縮後 約 30KB）は送られた値の検査だけに使う。検査の形は、画面が読む関数や型の値と同じファイルに置かず、
  // src/lib/*-schema.ts に分ける（2026-12-30 までは4つのファイルが両方を持ち、LP と日・試技・見比べる画面に配られていた）
  it('zod を読み込まない', () => {
    expect(files.filter((file) => readModule(file).packages.includes('zod'))).toEqual([]);
  });
});
