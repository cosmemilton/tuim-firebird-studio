import { redirect } from 'next/navigation';
import { passwordRecoveryAvailableAction } from '@/actions/mail';
import { ResetPasswordPanel } from '@/components/panels/password-recovery';
export const dynamic = 'force-dynamic';
export const metadata = { referrer: 'no-referrer', robots: { index: false, follow: false } } as const;
export default async function ResetPage() {
  const state = await passwordRecoveryAvailableAction();
  if (!state.ok || !state.data) redirect('/login');
  return <ResetPasswordPanel />;
}
