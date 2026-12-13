import { isAPIError } from 'better-auth/api';
import { AppError } from '@/lib/action-result';
import { getContext } from './auth';
import { clearLoginFailures, reserveLogin } from './login-limit';

export async function confirmCurrentPassword(headers: Headers, userId: string, password: string) {
  if (typeof password !== 'string' || !password || password.length > 128) {
    throw new AppError('VALIDATION', 'Informe sua senha atual.');
  }
  const { auth, db } = await getContext();
  const bucket = 'confirm-password:' + userId;
  reserveLogin(db, bucket);
  try {
    await auth.api.verifyPassword({ headers, body: { password } });
  } catch (cause) {
    if (isAPIError(cause) && cause.body?.code === 'INVALID_PASSWORD') {
      throw new AppError('INVALID_CREDENTIALS', 'A senha atual está incorreta.');
    }
    throw cause;
  }
  clearLoginFailures(db, bucket);
}
