import { ClientMessages } from '@/components/client-messages';

/** チームの招待の画面。ブラウザで動く部品の文言だけを配る */
export default function JoinLayout({ children }: LayoutProps<'/join'>) {
  return <ClientMessages area="join">{children}</ClientMessages>;
}
