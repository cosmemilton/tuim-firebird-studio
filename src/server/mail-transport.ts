import nodemailer from 'nodemailer';
import { getSmtpTransportConfig } from './smtp-settings';
import type { Outcome } from './mail-history';

export async function deliverConsoleMail(message: { email: string; subject: string; text: string }): Promise<Outcome> {
  let config: Awaited<ReturnType<typeof getSmtpTransportConfig>>;
  try { config = await getSmtpTransportConfig(); }
  catch { return { status: 'failed', reason: 'config' }; }
  if (!config) return { status: 'failed', reason: 'disabled' };
  const transport = nodemailer.createTransport({
    host: config.host, port: config.port, secure: config.security === 'tls',
    requireTLS: config.security === 'starttls', ignoreTLS: config.security === 'plain',
    auth: config.security !== 'plain' && config.username ? { user: config.username, pass: config.smtpPassword } : undefined,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000, dnsTimeout: 10_000,
    disableFileAccess: true, disableUrlAccess: true, logger: false, debug: false,
  });
  try {
    const result = await transport.sendMail({
      from: { name: config.senderName, address: config.senderEmail }, to: { name: '', address: message.email },
      envelope: { from: config.senderEmail, to: [message.email] }, subject: message.subject, text: message.text,
    });
    return result.accepted.length === 1 ? { status: 'accepted' } : { status: 'failed', reason: 'rejected' };
  } catch (cause) {
    const e = cause as { responseCode?: number; code?: string } | null;
    if (e?.responseCode && e.responseCode >= 400 && e.responseCode < 600) return { status: 'failed', reason: 'rejected' };
    if (e?.code === 'EDNS' || e?.code === 'ECONNREFUSED') return { status: 'failed', reason: 'connection' };
    return { status: 'uncertain', reason: 'unconfirmed' };
  } finally { transport.close(); }
}
