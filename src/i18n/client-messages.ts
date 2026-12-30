import type messages from '../../messages/en.json';

type Namespace = keyof typeof messages;

/**
 * ブラウザへ配る文言（messages/*.json のいちばん上の鍵）を、画面のまとまりごとに。全部を配ると、どの画面の HTML にも
 * 圧縮後 約 10KB が載る。ブラウザで動く部品（'use client' と、そこから読む部品）が useTranslations で使う名前だけを書く。
 * 足りないと画面に鍵の名前が出るので、test/client-messages.test.ts が読み込みのつながりをたどり、
 * 足りない名前と使われていない名前の両方で落とす。サーバーで描く部品の文言はここに要らない
 *
 * - root: src/app/layout.tsx。ほかのまとまりに入らない画面（規約・見つからない画面）と、外側の error.tsx
 * - ほか: 同じフォルダの layout.tsx が ClientMessages で配る
 */
export const CLIENT_MESSAGES = {
  root: ['errorPage', 'metadata'],
  app: [
    'admin',
    'aiConsent',
    'calendar',
    'comments',
    'compare',
    'compass',
    'competitions',
    'errorPage',
    'errors',
    'events',
    'genders',
    'grades',
    'home',
    'log',
    'meetImport',
    'menu',
    'metadata',
    'nav',
    'profile',
    'push',
    // 退会の画面が、ログインし直す Google のボタンを出す
    'signIn',
    'teams',
    'today',
    'units',
    'videos',
    'weather',
  ],
  landing: [
    'calendar',
    'competitions',
    'errors',
    'events',
    'home',
    'profile',
    'signIn',
    'today',
    'units',
    'videos',
  ],
  signIn: ['signIn'],
  welcome: ['errors', 'events', 'genders', 'grades', 'log', 'nav', 'profile', 'units'],
  join: ['aiConsent', 'errors', 'events', 'log', 'nav', 'profile', 'teams'],
  guardianConsent: ['errors', 'guardianConsent', 'teams'],
} as const satisfies Record<string, readonly Namespace[]>;

export type MessageArea = keyof typeof CLIENT_MESSAGES;
