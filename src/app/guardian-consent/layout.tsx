import { ClientMessages } from '@/components/client-messages';

/** 保護者の同意の画面。ブラウザで動く部品の文言だけを配る */
export default function GuardianConsentLayout({ children }: LayoutProps<'/guardian-consent'>) {
  return <ClientMessages area="guardianConsent">{children}</ClientMessages>;
}
