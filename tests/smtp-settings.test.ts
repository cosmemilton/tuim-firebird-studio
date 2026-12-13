import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { SmtpSettingsInput } from '../src/lib/smtp-settings';
import { temporaryConsole } from './temporary-console';
import { ADMIN_EMAIL, acceptInvitation, bootstrapAdministrator, issueInvitation } from '../src/server/membership';
import { currentSession } from '../src/server/mfa';
import { decryptSetting, settingsKey } from '../src/server/settings-crypto';
import { getSmtpSettings, getSmtpTransportConfig, isSmtpEnabled, saveSmtpSettings } from '../src/server/smtp-settings';

test('credencial Google gravada no formato original continua legível com a mesma instalação e Client ID', () => {
  const oldEnvelope = 'v1.BwcHBwcHBwcHBwcH.rjRmQf7iMv4P-YQ66BgUxg.kWM76FCO4QxZgV2gmMu8Q9jtZtyT';
  const client = 'fixture.apps.googleusercontent.com';
  const key = settingsKey('example-installation-key', 'google-client-secret');
  assert.equal(decryptSetting(oldEnvelope, client, key), 'example-client-secret');
  assert.throws(() => decryptSetting(oldEnvelope, 'outro-client', key));
  assert.throws(() => decryptSetting(oldEnvelope, client, settingsKey('example-installation-key', 'smtp-password')));
});

test('configuração SMTP no catálogo local', async t => {
  const { db, auth } = await temporaryConsole(t, 'firebird-console-smtp-settings-');
  const password = randomUUID();
  await bootstrapAdministrator(password);
  async function login(email: string) {
    const signed = await auth.api.signInEmail({ body: {email, password}, asResponse: true });
    return new Headers({ cookie: signed.headers.getSetCookie().map(c => c.split(';', 1)[0]).join('; ') });
  }
  const administrator = await login(ADMIN_EMAIL);
  const id = await currentSession(administrator);
  const invitation = await issueInvitation(id.userId, 'support@example.test', id.sessionId);
  await acceptInvitation(invitation.token, 'Pessoa de suporte', password);
  const support = await login('support@example.test');
  const smtpPassword = randomUUID();
  const input: SmtpSettingsInput = { enabled: true, host: 'Mail.Example.Test', port: 587, security: 'starttls',
    username: 'mailer', smtpPassword, senderName: 'Equipe de suporte', senderEmail: 'suporte@example.test', password };
  const readCipher = () => String(db.prepare('SELECT password_ciphertext AS data FROM console_smtp_settings').get()!.data);

  await t.test('vem desligado e os campos privados exigem administrador autenticado e senha atual ao salvar', async () => {
    assert.equal(await isSmtpEnabled(), false);
    assert.equal(await getSmtpTransportConfig(), null);
    assert.equal((await getSmtpSettings(administrator)).security, 'starttls');
    await assert.rejects(getSmtpSettings(new Headers()), { code: 'UNAUTHENTICATED' });
    await assert.rejects(getSmtpSettings(support), { code: 'FORBIDDEN' });
    await assert.rejects(saveSmtpSettings(support, input), { code: 'FORBIDDEN' });
    await assert.rejects(saveSmtpSettings(administrator, { ...input, password: randomUUID() }), { code: 'INVALID_CREDENTIALS' });
    assert.equal(await isSmtpEnabled(), false);
    for (const fields of [{ host: 'https://mail.example.test' }, { port: 0 }, { port: 65536 }, { senderEmail: 'invalid' }, { senderName: 'Nome\r\nBcc: extraviado@example.test' }]) {
      await assert.rejects(saveSmtpSettings(administrator, { ...input, ...fields }), { code: 'VALIDATION' });
    }
  });
  await t.test('segredo cifrado só acompanha o mesmo destino; é preservado no desligamento e na reativação', async () => {
    const result = await saveSmtpSettings(administrator, input);
    assert.equal(result.hasPassword, true);
    assert.equal(result.host, 'mail.example.test');
    assert.ok(!JSON.stringify(result).includes(smtpPassword) && !('smtpPassword' in result));
    const encrypted = readCipher();
    assert.ok(encrypted.startsWith('v1.') && !encrypted.includes(smtpPassword));
    const keep = { ...input, smtpPassword: '' };
    await saveSmtpSettings(administrator, { ...keep, enabled: false });
    assert.equal(await getSmtpTransportConfig(), null);
    await saveSmtpSettings(administrator, { ...keep, senderName: 'Atendimento' });
    assert.ok((await getSmtpTransportConfig())?.smtpPassword === smtpPassword);
    assert.equal(readCipher(), encrypted);
    for (const fields of [{ host: 'other.example.test' }, { port: 465 }, { username: 'other' }, { security: 'tls' as const }]) {
      await assert.rejects(saveSmtpSettings(administrator, { ...keep, ...fields }), { code: 'VALIDATION' });
    }
    db.prepare('UPDATE console_smtp_settings SET username=?').run('changed');
    await assert.rejects(getSmtpTransportConfig());
    db.prepare('UPDATE console_smtp_settings SET username=?').run(input.username);
    const replacement = randomUUID();
    await saveSmtpSettings(administrator, { ...input, smtpPassword: replacement, host: 'other.example.test', port: 465, security: 'tls' });
    assert.ok((await getSmtpTransportConfig())?.smtpPassword === replacement);
  });
  await t.test('relay sem TLS exige escolha explícita e elimina a credencial; política MFA também protege os ajustes', async () => {
    await assert.rejects(saveSmtpSettings(administrator, { ...input, security: 'plain' }), { code: 'VALIDATION' });
    await assert.rejects(saveSmtpSettings(administrator, { ...input, username: '' }), { code: 'VALIDATION' });
    const relay = await saveSmtpSettings(administrator, { ...input, port: 25, security: 'plain', username: '', smtpPassword: '' });
    assert.equal(relay.hasPassword, false);
    assert.equal(readCipher(), '');
    const transport = await getSmtpTransportConfig();
    assert.ok(transport && transport.security === 'plain' && !transport.username && !transport.smtpPassword);
    db.exec('UPDATE console_mfa_policy SET required=1 WHERE id=1');
    await assert.rejects(getSmtpSettings(administrator), { code: 'MFA_REQUIRED' });
    await assert.rejects(saveSmtpSettings(administrator, input), { code: 'MFA_REQUIRED' });
  });
});
