import { redirect } from 'next/navigation';
import { passwordRecoveryAvailableAction } from '@/actions/mail';
import { PasswordRecoveryPanel } from '@/components/panels/password-recovery';
export const dynamic = 'force-dynamic';
export default async function RecoveryPage() {
  const state = await passwordRecoveryAvailableAction();
  if (!state.ok || !state.data) redirect('/login');
  return <PasswordRecoveryPanel />;
}
