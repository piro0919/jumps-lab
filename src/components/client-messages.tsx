import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import type { ReactNode } from 'react';
import { CLIENT_MESSAGES, type MessageArea } from '@/i18n/client-messages';

/**
 * area の画面で、ブラウザで動く部品が使う文言だけを配る（src/i18n/client-messages.ts）。
 * 内側に置くと、外側の文言に足すのではなく置き換わる
 */
export async function ClientMessages({
  area,
  children,
}: {
  area: MessageArea;
  children: ReactNode;
}) {
  const messages = await getMessages();
  return (
    <NextIntlClientProvider
      messages={Object.fromEntries(CLIENT_MESSAGES[area].map((name) => [name, messages[name]]))}
    >
      {children}
    </NextIntlClientProvider>
  );
}
