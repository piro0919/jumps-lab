import { dirname, join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import en from '../messages/en.json';
import { CLIENT_MESSAGES, type MessageArea } from '../src/i18n/client-messages';
import { appEntries, browserFiles, readModule } from './module-graph';

/**
 * ブラウザへ配る文言（src/i18n/client-messages.ts）に、足りない名前も余る名前も無いか。
 * 足りないと、その部品の文が鍵の名前（today.save など）で出る。型検査も lint も通り、開いて見るまで気づけない
 */

const HOOK = 'useTranslations';

/** next-intl から読んでよい名前。global-error.tsx だけは自分で文言を持って包む（NextIntlClientProvider） */
const ALLOWED = ['useTranslations', 'useFormatter', 'useLocale', 'NextIntlClientProvider'];

/** その名前の関数の呼び出しと、JSX の要素を拾う */
function collect(source: ts.SourceFile) {
  const calls: ts.CallExpression[] = [];
  const areas: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) calls.push(node);
    if (ts.isJsxOpeningElement(node) && node.tagName.getText(source) === 'ClientMessages') {
      const area = node.attributes.properties
        .filter(ts.isJsxAttribute)
        .find((attribute) => attribute.name.getText(source) === 'area')?.initializer;
      areas.push(area && ts.isStringLiteral(area) ? area.text : '(読めない area)');
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { calls, areas };
}

/** 'errors.series' のような道筋の、いちばん上の名前。字で書いていなければ読めないので、落ちる名前を返す */
function namespaces(source: ts.SourceFile): string[] {
  return collect(source)
    .calls.filter((call) => call.expression.getText(source) === HOOK)
    .map(({ arguments: [name] }) =>
      name && ts.isStringLiteral(name) ? name.text.split('.')[0]! : '(字で書いていない名前)',
    );
}

/** その画面を包む、いちばん内側の layout.tsx の area。error.tsx と page.tsx は同じフォルダの layout の内側 */
function areaOf(entry: string): string {
  for (let dir = dirname(entry); dir !== '.'; dir = dirname(dir)) {
    const [area] = areasByLayout.get(join(dir, 'layout.tsx')) ?? [];
    if (area) return area;
  }
  return '(どこにも包まれていない)';
}

const entries = appEntries();
const areasByLayout = new Map(
  entries
    .filter((entry) => entry.endsWith('/layout.tsx'))
    .map((entry) => [entry, collect(readModule(entry).source).areas]),
);

/** 画面のまとまりごとに、ブラウザで動く部品が使う名前 */
function neededBy(area: string): string[] {
  const files = browserFiles(entries.filter((entry) => areaOf(entry) === area));
  return [...new Set(files.flatMap((file) => namespaces(readModule(file).source)))].toSorted();
}

const areas = Object.keys(CLIENT_MESSAGES) as MessageArea[];

describe('ブラウザへ配る文言', () => {
  it('どのまとまりも、使う名前とちょうど同じ', () => {
    expect(Object.fromEntries(areas.map((area) => [area, neededBy(area)]))).toEqual(
      Object.fromEntries(areas.map((area) => [area, [...CLIENT_MESSAGES[area]].toSorted()])),
    );
  });

  it('どの画面も、名前の表にあるまとまりに包まれている', () => {
    expect([...new Set(entries.map(areaOf))].toSorted()).toEqual([...areas].toSorted());
    // 1つの layout で包むのは1度だけ（2つあると、どちらが内側か読めない）
    expect([...areasByLayout].filter(([, found]) => found.length > 1)).toEqual([]);
  });

  // useTranslations のほかの読み方（useMessages・別名の読み込み）は、上の物差しが拾えない
  it('ブラウザで動く部品は、useTranslations をその名前のまま使う', () => {
    const odd = browserFiles(entries).flatMap((file) => {
      const { source } = readModule(file);
      const names = source.statements
        .filter(ts.isImportDeclaration)
        .filter((node) => node.moduleSpecifier.getText(source).includes('next-intl'))
        .flatMap(({ importClause }) =>
          importClause?.namedBindings && ts.isNamedImports(importClause.namedBindings)
            ? importClause.namedBindings.elements.map((element) => element.getText(source))
            : ['(まとめて読んでいる)'],
        );
      return names.filter((name) => !ALLOWED.includes(name)).map((name) => `${file}: ${name}`);
    });
    expect(odd).toEqual([]);
  });

  it('拾い方を先に疑う: 道筋・字でない名前・Server の部品', () => {
    const read = (code: string) =>
      namespaces(ts.createSourceFile('a.tsx', code, ts.ScriptTarget.Latest, true));
    expect(
      read(`useTranslations('errors.series'); useTranslations(name); useFormatter();`),
    ).toEqual(['errors', '(字で書いていない名前)']);
    // サーバーで描く LP の文だけに使う名前は、どこにも配られない
    expect(Object.keys(en)).toContain('landing');
    expect(areas.filter((area) => neededBy(area).includes('landing'))).toEqual([]);
  });
});
