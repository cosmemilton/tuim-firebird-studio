import { AppError } from '@/lib/action-result';

const desktop = Symbol.for('firebird-console.electron');

// Only Electron's private server process sets this marker before loading Next.
export function isElectronDesktop(): boolean {
  return (process as NodeJS.Process & { [desktop]?: boolean })[desktop] === true;
}

export function requireWebConsole() {
  if (isElectronDesktop()) throw new AppError('FORBIDDEN', 'Este recurso está disponível apenas no console web.');
}
