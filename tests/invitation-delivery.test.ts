import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getContext } from '../src/server/auth';
import { sendPendingInvitation } from '../src/server/invitation-mail';
import { invitationTokenHash, pendingInvitationForToken } from '../src/server/invitation-link';
import { acceptInvitation, ADMIN_EMAIL, bootstrapAdministrator, issueInvitation, linkForInvitation, listFor, revokeFor } from '../src/server/membership';
import { currentSession } from '../src/server/mfa';

test('entrega e reenvio mantêm um único convite com links válidos e destinatário cadastrado', async (t) => {
  const previousData = process.env.FIREBIRD_CONSOLE_DATA_DIR;
  const previousUrl = process.env.FIREBIRD_CONSOLE_URL;
  const directory = mkdtempDisposableSync(path.join(tmpdir(), 'firebird-invitation-mail-'));
  process.env.FIREBIRD_CONSOLE_DATA_DIR = directory.path;
  process.env.FIREBIRD_CONSOLE_URL = 'https://console.example.test';
  try {
    const { db, auth } = await getContext();
    try {
      const password = randomUUID();
      await bootstrapAdministrator(password);
      const signIn = async (email: string, localPassword: string) => {
        const response = await auth.api.signInEmail({ body: { email, password: localPassword }, asResponse: true });
        assert.equal(response.status, 200);
        const cookie = response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');
        return currentSession(new Headers({ cookie }));
      };
      const admin = await signIn(ADMIN_EMAIL, password);
      const issue = (address: string) => issueInvitation(admin.userId, address, admin.sessionId);
      const email = 'pessoa@example.test';
      const invite = await issue(email);
      const history = async () => (await listFor(admin.userId, admin.sessionId)).find(row => row.id === invite.id);
      assert.equal(invite.url, 'https://console.example.test/convite#' + invite.token);
      assert.equal((await history())?.lastSentAt, null);

      // No SMTP is configured. Existing and newly returned links both remain usable for private delivery.
      const initial = await sendPendingInvitation(admin.userId, admin.sessionId, invite.id, invite.token);
      assert.equal(initial.delivery, 'failed');
      assert.equal(initial.url, invite.url);

      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const sending = sendPendingInvitation(admin.userId, admin.sessionId, invite.id, undefined, async () => {
        started.resolve();
        await release.promise;
        throw new Error('Retorno SMTP sintético');
      });
      await started.promise;
      try {
        db.prepare('UPDATE console_invitation_delivery SET started_at=0 WHERE invitation_id=?').run(invite.id);
        await assert.rejects(sendPendingInvitation(admin.userId, admin.sessionId, invite.id), { code: 'CONFLICT' });
      } finally { release.resolve(); }
      const failed = await sending;
      assert.equal(failed.delivery, 'failed');
      assert.notEqual(failed.token, invite.token);
      const aliases = db.prepare('SELECT token_hash FROM console_invitation_alias WHERE invitation_id=?').all(invite.id);
      assert.deepEqual(aliases.map(row => row.token_hash), [invitationTokenHash(failed.token)]);
      assert.equal(pendingInvitationForToken(db, failed.token)?.id, invite.id);
      assert.equal(pendingInvitationForToken(db, invite.token)?.id, invite.id);

      const unrelated = await issue('outra@example.test');
      const historical = (await listFor(admin.userId, admin.sessionId)).find(item => item.email === 'outra@example.test');
      assert.ok(historical);
      const copied = await linkForInvitation(admin.userId, historical.id, admin.sessionId);
      assert.equal(copied.url, 'https://console.example.test/convite#' + copied.token);
      assert.equal(pendingInvitationForToken(db, copied.token)?.id, unrelated.id);
      assert.deepEqual(await linkForInvitation(admin.userId, historical.id, admin.sessionId), copied);
      assert.equal(pendingInvitationForToken(db, unrelated.token)?.id, unrelated.id);
      assert.equal(db.prepare('SELECT 1 FROM console_invitation_delivery WHERE invitation_id=?').get(unrelated.id), undefined);
      await assert.rejects(sendPendingInvitation(admin.userId, admin.sessionId, invite.id, unrelated.token), { code: 'INVALID_INVITE' });
      db.prepare('UPDATE console_invitation_delivery SET attempts=12 WHERE invitation_id=?').run(invite.id);
      await assert.rejects(sendPendingInvitation(admin.userId, admin.sessionId, invite.id, failed.token), { code: 'RATE_LIMITED' });
      db.prepare('UPDATE console_invitation_delivery SET completed_at=0 WHERE invitation_id=?').run(invite.id);
      let envelope: { email: string; url: string } | undefined;
      const sent = await sendPendingInvitation(admin.userId, admin.sessionId, invite.id, failed.token, async mail => {
        envelope = { email: mail.email, url: mail.url };
        return true;
      });
      assert.deepEqual(envelope, { email, url: failed.url });
      assert.equal(sent.delivery, 'sent');
      assert.equal(sent.token, failed.token);
      assert.ok((await history())?.lastSentAt);
      await assert.rejects(sendPendingInvitation(admin.userId, admin.sessionId, invite.id, invite.token), { code: 'RATE_LIMITED' });

      const supportPassword = randomUUID();
      const historyLink = await linkForInvitation(admin.userId, invite.id, admin.sessionId);
      const results = await Promise.allSettled([invite.token, failed.token, historyLink.token]
        .map(token => acceptInvitation(token, 'Pessoa Convidada', supportPassword)));
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
      assert.equal(results.filter(result => result.status === 'rejected' && result.reason.code === 'INVALID_INVITE').length, 2);
      assert.equal((await history())?.status, 'used');
      await assert.rejects(linkForInvitation(admin.userId, invite.id, admin.sessionId), { code: 'CONFLICT' });
      await assert.rejects(sendPendingInvitation(admin.userId, admin.sessionId, invite.id), { code: 'CONFLICT' });

      const support = await signIn(email, supportPassword);
      await assert.rejects(linkForInvitation(support.userId, unrelated.id, support.sessionId), { code: 'FORBIDDEN' });
      await assert.rejects(sendPendingInvitation(support.userId, support.sessionId, unrelated.id), { code: 'FORBIDDEN' });
      for (const status of ['revogado', 'expirado']) {
        await t.test('o link original e o alias perdem a validade quando o convite é ' + status, async () => {
          const item = await issue(status + '@example.test');
          const copiedLink = await linkForInvitation(admin.userId, item.id, admin.sessionId);
          const alias = await sendPendingInvitation(admin.userId, admin.sessionId, item.id, undefined, async () => true);
          if (status === 'revogado') await revokeFor(admin.userId, item.id, admin.sessionId);
          else db.prepare('UPDATE console_invitation SET expires_at=0 WHERE id=?').run(item.id);
          for (const token of [item.token, alias.token, copiedLink.token]) {
            await assert.rejects(acceptInvitation(token, 'Outra Pessoa', randomUUID()), { code: 'INVALID_INVITE' });
          }
          await assert.rejects(linkForInvitation(admin.userId, item.id, admin.sessionId), { code: 'CONFLICT' });
          await assert.rejects(sendPendingInvitation(admin.userId, admin.sessionId, item.id), { code: 'CONFLICT' });
        });
      }
      db.prepare('UPDATE console_mfa_policy SET required=1 WHERE id=1').run();
      await assert.rejects(linkForInvitation(admin.userId, unrelated.id, admin.sessionId), { code: 'MFA_REQUIRED' });
      await assert.rejects(sendPendingInvitation(admin.userId, admin.sessionId, unrelated.id), { code: 'MFA_REQUIRED' });
    } finally { db.close(); }
  } finally {
    if (previousData === undefined) delete process.env.FIREBIRD_CONSOLE_DATA_DIR;
    else process.env.FIREBIRD_CONSOLE_DATA_DIR = previousData;
    if (previousUrl === undefined) delete process.env.FIREBIRD_CONSOLE_URL;
    else process.env.FIREBIRD_CONSOLE_URL = previousUrl;
    directory.remove();
  }
});
