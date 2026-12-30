import { ClientMessages } from '@/components/client-messages';

/** ログインの画面。ブラウザで動く部品の文言だけを配る */
export default function SignInLayout({ children }: LayoutProps<'/sign-in'>) {
  return <ClientMessages area="signIn">{children}</ClientMessages>;
}
