import { AppError } from '@/lib/action-result';
import { isElectronDesktop } from './electron-mode';
import { bootstrapAdministrator } from './membership';

// The Electron launcher additionally authenticates each request from its own window.
export async function initializeDesktop(headers: Headers, password: string, confirmation: string) {
  const origin = process.env.FIREBIRD_CONSOLE_URL;
  if (!isElectronDesktop() || !origin || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)
    || headers.get('origin') !== origin || headers.get('sec-fetch-site') !== 'same-origin') {
    throw new AppError('FORBIDDEN', 'Abra o aplicativo instalado para configurar o Administrator.');
  }
  if (typeof password !== 'string' || password.trim().length < 12 || password.length > 128) {
    throw new AppError('VALIDATION', 'Use uma senha de 12 a 128 caracteres.');
  }
  if (password !== confirmation) throw new AppError('VALIDATION', 'As senhas não coincidem.');
  await bootstrapAdministrator(password);
}
