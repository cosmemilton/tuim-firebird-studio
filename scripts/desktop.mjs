import { once } from 'node:events';
import { prepareWindowsPicker, usePersonalInstallation } from './desktop-windows.mjs';

async function open() {
  const problem = usePersonalInstallation();
  if (problem) {
    console.error(problem);
    return 1;
  }
  const picker = await prepareWindowsPicker();
  try {
    const { startDesktop } = await import('./desktop-server.mjs');
    const app = await startDesktop({
      provider: picker.provider,
      launchOptions: { headless: false, channel: 'msedge', chromiumSandbox: true },
    });
    try {
      console.log('Janela pessoal aberta. Feche a janela para encerrar.');
      await Promise.race([once(app.page, 'close'), once(app.page, 'crash'), once(process, 'SIGINT'), once(process, 'SIGTERM')]);
    } finally { await app.close(); }
    return 0;
  } finally { picker.dispose(); }
}

open().then(code => process.exit(code)).catch(() => {
  console.error('Janela pessoal indisponível. Confira a sessão local sem elevação, o Edge e o .NET Framework do Windows x64. O modo web continua disponível.');
  process.exit(1);
});
