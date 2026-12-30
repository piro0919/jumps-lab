import { ClientMessages } from '@/components/client-messages';

/** LP。ブラウザで動く部品の文言だけを配る */
export default function LandingLayout({ children }: LayoutProps<'/'>) {
  return <ClientMessages area="landing">{children}</ClientMessages>;
}
