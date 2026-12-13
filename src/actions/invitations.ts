'use server';

import type { ActionResult, InvitationDelivery, InvitationLink } from '@/lib/action-result';
import { acceptInvitation, createAndSendInvitation, createInvitation, getInvitationLink, revokeInvitation, sendInvitation } from '@/server/service';
import { runAction, textArgument } from './_run';

export async function createInvitationAction(
  email: string,
): Promise<ActionResult<InvitationLink>> {
  return runAction('invitation.create', () => createInvitation(textArgument(email)));
}

export async function createAndSendInvitationAction(email: string): Promise<ActionResult<InvitationDelivery>> {
  return runAction('invitation.create.send', () => createAndSendInvitation(textArgument(email)));
}

export async function sendInvitationAction(id: string, token?: string): Promise<ActionResult<InvitationDelivery>> {
  return runAction('invitation.send', () => sendInvitation(textArgument(id), token === undefined ? undefined : textArgument(token)));
}

export async function getInvitationLinkAction(id: string): Promise<ActionResult<InvitationLink>> {
  return runAction('invitation.link', () => getInvitationLink(textArgument(id)));
}

export async function revokeInvitationAction(id: string): Promise<ActionResult<null>> {
  return runAction('invitation.revoke', async () => {
    await revokeInvitation(textArgument(id));
    return null;
  });
}

export async function acceptInvitationAction(
  token: string,
  name: string,
  password: string,
): Promise<ActionResult<null>> {
  return runAction('invitation.accept', async () => {
    await acceptInvitation(textArgument(token), textArgument(name), textArgument(password));
    return null;
  });
}
