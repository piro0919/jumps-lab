import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';

/**
 * src/ の読み込みのつながりをたどり、ブラウザへ配られるファイルを出す（テストの物差し）。
 * 'use client' のファイルと、そこから読むファイルがブラウザへ配られる。型だけの読み込みは消え、
 * 'use server' のファイルは呼び出しの口だけになるので、どちらもその先をたどらない
 */

const SRC = join(import.meta.dirname, '..', 'src');

type Module = {
  directive: 'client' | 'server' | null;
  /** 読み込む src/ の中のファイル（SRC からの道筋） */
  files: string[];
  /** 読み込むパッケージ */
  packages: string[];
  source: ts.SourceFile;
};

const cache = new Map<string, Module>();

/** src/ の中のファイルなら SRC からの道筋。パッケージや ts でないもの（css・json）は null */
function resolve(from: string, specifier: string): string | null {
  const base = specifier.startsWith('@/')
    ? join(SRC, specifier.slice(2))
    : specifier.startsWith('.')
      ? join(SRC, dirname(from), specifier)
      : null;
  if (base === null) return null;
  const hit = ['.ts', '.tsx', '/index.ts', '/index.tsx']
    .map((end) => base + end)
    .find((path) => existsSync(path));
  return hit ? relative(SRC, hit) : null;
}

/** 実行時に残る読み込みか（型だけのものはコンパイルで消える） */
function isRuntime(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(node)) return !node.isTypeOnly;
  const clause = node.importClause;
  if (!clause) return true;
  if (clause.isTypeOnly) return false;
  if (clause.name || !clause.namedBindings || ts.isNamespaceImport(clause.namedBindings)) {
    return true;
  }
  return clause.namedBindings.elements.some((element) => !element.isTypeOnly);
}

export function readModule(path: string): Module {
  const known = cache.get(path);
  if (known) return known;
  const source = ts.createSourceFile(
    path,
    readFileSync(join(SRC, path), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const first = source.statements[0];
  const text =
    first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression)
      ? first.expression.text
      : '';
  const specifiers: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      isRuntime(node)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    }
    // import('...')
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [target] = node.arguments;
      if (target && ts.isStringLiteral(target)) specifiers.push(target.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const found: Module = {
    directive: text === 'use client' ? 'client' : text === 'use server' ? 'server' : null,
    files: specifiers.map((s) => resolve(path, s)).filter((s) => s !== null),
    packages: specifiers.filter((s) => !s.startsWith('.') && !s.startsWith('@/')),
    source,
  };
  cache.set(path, found);
  return found;
}

/** entries から読まれるもののうち、ブラウザへ配られるファイル */
export function browserFiles(entries: string[]): string[] {
  const seen = { server: new Set<string>(), client: new Set<string>() };
  const walk = (path: string, parent: 'server' | 'client') => {
    const { directive, files } = readModule(path);
    if (parent === 'client' && directive === 'server') return;
    const side = parent === 'client' || directive === 'client' ? 'client' : 'server';
    if (seen[side].has(path)) return;
    seen[side].add(path);
    files.forEach((file) => walk(file, side));
  };
  entries.forEach((entry) => walk(entry, 'server'));
  return [...seen.client].toSorted();
}

/** src/app/ の画面と枠のファイル（page・layout・error など）。SRC からの道筋 */
export function appEntries(): string[] {
  return readdirSync(join(SRC, 'app'), { recursive: true, encoding: 'utf8' })
    .filter((file) =>
      /(^|\/)(page|layout|template|error|not-found|loading|global-error)\.tsx$/.test(file),
    )
    .map((file) => join('app', file));
}
