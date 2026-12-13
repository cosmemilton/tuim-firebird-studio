import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import PostalMime from 'postal-mime';
import { SMTPServer } from 'smtp-server';

type Received = {recipient: string; from: string; link: string; subject: string};
const messages: Received[] = [];

/** An in-memory test mailbox. It only accepts local SMTP connections and never forwards mail. */
export async function startInvitationRelay(): Promise<() => Promise<void>> {
  messages.length = 0;
  const relay = new SMTPServer({
    name: 'relay.test',
    authOptional: true,
    disabledCommands: ['AUTH', 'STARTTLS'],
    hideSTARTTLS: true,
    disableReverseLookup: true,
    size: 100_000,
    onRcptTo(address, _session, done) {
      const recipient = address.address.toLowerCase();
      if (!recipient.endsWith('.test') || recipient.endsWith('@recusado.test')) {
        done(Object.assign(new Error('Mailbox unavailable'), {responseCode: 550}));
        return;
      }
      done();
    },
    onData(stream, session, done) {
      const collect = async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of stream) chunks.push(Buffer.from(chunk));
        if (stream.sizeExceeded) throw new Error('Message too large');
        const mail = await PostalMime.parse(Buffer.concat(chunks));
        const content = mail.text || mail.html || '';
        const link = content.match(/https?:\/\/[^\s<>"']+\/(?:convite|login\/redefinir)#[A-Za-z0-9_-]{43}/)?.[0];
        if (!mail.from?.address) throw new Error('Invalid invitation message');
        for (const recipient of session.envelope.rcptTo) {
          messages.push({recipient: recipient.address.toLowerCase(), from: mail.from.address, link: link ?? '', subject: mail.subject ?? ''});
        }
      };
      void collect().then(() => done(), () => done(new Error('Unable to accept test message')));
    },
  });
  await new Promise<void>((resolve, reject) => {
    relay.once('error', reject);
    relay.listen(0, '127.0.0.1', () => { relay.off('error', reject); resolve(); });
  });
  const port = (relay.server.address() as AddressInfo).port;
  process.env.E2E_SMTP_PORT = String(port);
  return async () => {
    delete process.env.E2E_SMTP_PORT;
    await new Promise<void>(resolve => relay.close(resolve));
    messages.length = 0;
  };
}

export async function waitForInvitationEmail(recipient: string): Promise<Received> {
  const until = Date.now() + 10_000;
  while (Date.now() < until) {
    const index = messages.findIndex(message => message.recipient === recipient.toLowerCase());
    if (index >= 0) return messages.splice(index, 1)[0];
    await delay(50);
  }
  throw new Error('A mensagem de convite não chegou à caixa de teste.');
}
