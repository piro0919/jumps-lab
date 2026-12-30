import { ClientMessages } from '@/components/client-messages';

/** ようこその画面。ブラウザで動く部品の文言だけを配る */
export default function WelcomeLayout({ children }: LayoutProps<'/welcome'>) {
  return <ClientMessages area="welcome">{children}</ClientMessages>;
}
