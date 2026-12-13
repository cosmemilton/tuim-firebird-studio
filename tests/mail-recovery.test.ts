import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SMTPServer } from 'smtp-server';
import { getContext } from '../src/server/auth';
import { isMailHistoryAvailable, readMailHistory } from '../src/server/mail-history';
import { retryFailedMail, sendPendingInvitation } from '../src/server/invitation-mail';
import { acceptInvitation, ADMIN_EMAIL, bootstrapAdministrator, issueInvitation } from '../src/server/membership';
import { queuePasswordRecovery, recoveryAvailable, replaceRecoveredPassword } from '../src/server/password-recovery';
import { beginSetup, confirmSetup, currentSession } from '../src/server/mfa';
import { authenticatorCode } from '../e2e/totp';

test('relay local: convite comprova e-mail, recuperação de suporte, histórico protegido e reenvio seguro', async () => {
  const local = mkdtempDisposableSync(join(tmpdir(), 'console-mail-'));
  process.env.FIREBIRD_CONSOLE_DATA_DIR = local.path;
  process.env.FIREBIRD_CONSOLE_URL = 'https://console.example.test';
  const mail: string[] = [];
  let rejectOne = true;
  const relay = new SMTPServer({
    authOptional: true, disabledCommands: ['AUTH', 'STARTTLS'],
    onRcptTo(addr, _session, done) {
      done(addr.address === 'reenvio@example.test' && rejectOne
        ? Object.assign(new Error('Resposta privada foo'), { responseCode: 451 }) : undefined);
    },
    onData(stream, _session, done) {
      let body = '';
      stream.on('data', bytes => { body += bytes.toString(); });
      stream.once('end', () => { mail.push(body.replace(/=\r?\n/g, '')); done(); });
    },
  });
  await new Promise<void>(done => relay.listen(0, '127.0.0.1', done));
  const socket = (relay as unknown as { server: { address(): { port: number } } }).server.address();
  const { auth, db } = await getContext();
  async function signIn(email: string, password: string) {
    const response = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
    assert.equal(response.status, 200);
    return new Headers({ cookie: response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ') });
  }
  const work = async (email: string) => { await (await queuePasswordRecovery(email))?.(); };
  const linkToken = (row: string, path: string) => {
    const match = row.match(new RegExp(path + '#([A-Za-z0-9_-]{43})'));
    assert.ok(match); return match[1];
  };
  try {
    const adminPass = randomUUID() + 'pass';
    await bootstrapAdministrator(adminPass);
    const adminHeaders = await signIn(ADMIN_EMAIL, adminPass);
    const admin = await currentSession(adminHeaders);
    const issue = (email: string) => issueInvitation(admin.userId, email, admin.sessionId);
    const send = (id: string, token?: string) => sendPendingInvitation(admin.userId, admin.sessionId, id, token);
    assert.equal(await recoveryAvailable(), false);
    assert.equal(await queuePasswordRecovery(ADMIN_EMAIL), null);
    await assert.rejects(readMailHistory(new Headers(), 0), { code:'UNAUTHENTICATED' });
    assert.equal(await isMailHistoryAvailable(), false);
    db.prepare(`UPDATE console_smtp_settings SET enabled=1,host='127.0.0.1',port=?,security='plain',sender_email='console@example.test' WHERE id=1`).run(socket.port);
    assert.equal(await recoveryAvailable(), true);
    assert.equal(await isMailHistoryAvailable(), false);
    await assert.rejects(readMailHistory(adminHeaders, 0), { code:'FORBIDDEN' });
    await assert.rejects(retryFailedMail(adminHeaders, randomUUID()), { code:'FORBIDDEN' });
    const existingPass = randomUUID() + 'pass';
    const manual = await issue('manual@example.test');
    await acceptInvitation(manual.token, 'Suporte manual', existingPass);
    for (const email of ['manual@example.test', ADMIN_EMAIL, 'unknown@example.test']) await work(email);
    assert.equal(mail.length, 0);
    // A reset tied to the built-in account must also be rejected at confirmation,
    // even if legacy/imported state somehow created this otherwise well-formed record.
    const adminToken = randomBytes(32).toString('base64url');
    const adminTokenHash = createHash('sha256').update(adminToken).digest('hex');
    db.prepare('INSERT INTO console_password_reset(hash,user_id,email,expires_at) VALUES (?,?,?,?)')
      .run(adminTokenHash, admin.userId, ADMIN_EMAIL, Date.now() + 20_000);
    await assert.rejects(replaceRecoveredPassword(adminToken, randomUUID()), { code:'VALIDATION' });
    db.prepare('DELETE FROM console_password_reset WHERE hash=?').run(adminTokenHash);
    assert.ok(await signIn(ADMIN_EMAIL, adminPass));

    const invite = await issue('verified@example.test');
    const delivered = await send(invite.id, invite.token);
    assert.equal(delivered.delivery, 'sent');
    assert.equal(await isMailHistoryAvailable(), true);
    const privateInvite = linkToken(mail[0], '/convite');
    assert.notEqual(privateInvite, delivered.token);
    await acceptInvitation(privateInvite, 'Suporte verificado', existingPass);
    const supportHeaders = await signIn('verified@example.test', existingPass);
    await assert.rejects(readMailHistory(supportHeaders, 0), { code:'FORBIDDEN' });
    await assert.rejects(readMailHistory(supportHeaders, -1), { code:'FORBIDDEN' });
    await assert.rejects(retryFailedMail(supportHeaders, randomUUID()), { code:'FORBIDDEN' });

    await work('  VERIFIED@example.test  ');
    const first = linkToken(mail[1], '/login/redefinir');
    const record = db.prepare('SELECT hash FROM console_password_reset').get();
    assert.ok(record && record.hash !== first);
    await work('verified@example.test');
    assert.equal(mail.length, 2, 'pedidos imediatamente repetidos não reenviam');
    db.prepare('UPDATE console_password_reset SET expires_at=0').run();
    const newPassword = randomUUID() + 'pass';
    await assert.rejects(replaceRecoveredPassword(first, newPassword), { code:'VALIDATION' });
    await work('verified@example.test');
    const reset = linkToken(mail[2], '/login/redefinir');
    const support = await currentSession(supportHeaders);
    const enrollment = await beginSetup(supportHeaders, existingPass);
    const secret = new URL(enrollment.totpURI).searchParams.get('secret');
    assert.ok(secret);
    await confirmSetup(supportHeaders, authenticatorCode(secret), enrollment.enrollmentId);
    await (await replaceRecoveredPassword(reset, newPassword))();
    assert.equal(mail.length, 4);
    assert.equal(db.prepare('SELECT count(*) AS n FROM "session" WHERE userId=?').get(support.userId)?.n, 0);
    const challenged = await auth.api.signInEmail({ body: { email:'verified@example.test', password:newPassword }, asResponse:true });
    assert.equal(challenged.status, 200);
    assert.equal((await challenged.json()).twoFactorRedirect, true);
    await assert.rejects(replaceRecoveredPassword(reset, existingPass), { code:'VALIDATION' });

    const rejected = await issue('reenvio@example.test');
    assert.equal((await send(rejected.id)).delivery, 'failed');
    db.prepare("UPDATE console_mail_log SET at=at-31000 WHERE invitation_id=?").run(rejected.id);
    const read = () => readMailHistory(adminHeaders, 0);
    for (const page of [-1, 0.5, '0', 1001]) {
      await assert.rejects(readMailHistory(adminHeaders, page), { code:'VALIDATION' });
    }
    assert.deepEqual(await readMailHistory(adminHeaders, 1000), { entries: [], hasNext: false });
    const failed = (await read()).entries.find(row => row.retryable);
    assert.ok(failed);
    assert.equal(failed.reason, 'rejected');
    db.exec('UPDATE console_smtp_settings SET enabled=0 WHERE id=1');
    assert.equal(await isMailHistoryAvailable(), false);
    await assert.rejects(readMailHistory(adminHeaders, 0), { code:'FORBIDDEN' });
    await assert.rejects(retryFailedMail(adminHeaders, failed.id), { code:'FORBIDDEN' });
    db.exec('UPDATE console_smtp_settings SET enabled=1 WHERE id=1');
    assert.equal(await isMailHistoryAvailable(), true);
    rejectOne = false;
    assert.equal(await retryFailedMail(adminHeaders, failed.id), 'sent');
    await assert.rejects(retryFailedMail(adminHeaders, failed.id), { code:'CONFLICT' });
    const history = await read();
    assert.equal(history.entries.filter(r => r.kind === 'reset' && r.status === 'accepted').length, 2);
    assert.equal(history.entries.filter(r => r.kind === 'password_changed' && r.status === 'accepted').length, 1);
    assert.equal(history.entries.some(r => r.recipient.includes('verified')), false);
    for (const hidden of [first, reset, privateInvite, 'Resposta privada', 'https://', 'verified@example.test']) {
      assert.equal(JSON.stringify(history).includes(hidden), false);
    }
    db.exec('UPDATE console_mail_log SET at=0');
    assert.deepEqual(await read(), { entries: [], hasNext: false });
    assert.equal(await isMailHistoryAvailable(), true);
    db.prepare(`UPDATE console_mfa_policy SET required=1 WHERE id=1`).run();
    await assert.rejects(readMailHistory(adminHeaders, 0), { code:'MFA_REQUIRED' });
    await assert.rejects(retryFailedMail(adminHeaders, failed.id), { code:'MFA_REQUIRED' });
    db.prepare(`UPDATE console_smtp_settings SET enabled=0 WHERE id=1`).run();
    assert.equal(await recoveryAvailable(), false);
  } finally {
    db.close();
    await new Promise<void>(done => relay.close(done));
    local.remove();
  }
});
