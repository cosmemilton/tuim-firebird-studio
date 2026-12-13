const sentTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' });

export function formatMailTimeUtc(isoTime: string) {
  return sentTime.format(new Date(isoTime));
}

export const mailTypes = {
  invite: 'Convite', reset: 'Recuperação de senha', password_changed: 'Senha alterada',
} as const;
export const mailStatuses = {
  pending: 'Em andamento', accepted: 'Aceito pelo SMTP', failed: 'Falhou', uncertain: 'Sem confirmação',
} as const;
export const mailReasons = {
  disabled: 'Envio desativado', config: 'Configuração indisponível', rejected: 'Recusado pelo servidor',
  connection: 'Não conectou ao servidor', unconfirmed: 'Aceite não confirmado',
} as const;
export type MailKind = keyof typeof mailTypes;
export type MailStatus = keyof typeof mailStatuses;
export type MailReason = keyof typeof mailReasons;
export type MailEntry = {
  id: string; kind: MailKind; status: MailStatus; reason: MailReason | null;
  recipient: string; at: string; retryable: boolean;
};
