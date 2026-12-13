export type ErrorCode =
  | 'VALIDATION'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'STALE_ROW'
  | 'FIREBIRD_DENIED'
  | 'CONNECTION_FAILED'
  | 'NOT_FOUND'
  | 'INVALID_INVITE'
  | 'INVALID_CREDENTIALS'
  | 'MFA_REQUIRED'
  | 'INVALID_MFA_CODE'
  | 'RATE_LIMITED'
  | 'NOT_INSTALLED'
  | 'INTERNAL';

/** Use mensagens destinadas à pessoa que utiliza o console. */
export class AppError extends Error {
  constructor(public readonly code: ErrorCode, message: string) {
    super(message);
    this.name = 'AppError';
  }
}

export type ActionFailure = {
  code: ErrorCode;
  message: string;
  reference?: string;
};

export type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ActionFailure };

export type LoginResult = { challengeRequired: boolean };
export type MfaMethod = 'totp' | 'recovery';
export type MfaState = { required: boolean; enabled: boolean };

export type Viewer = {
  id: string;
  name: string;
  role: 'admin' | 'support';
};

export type InvitationSummary = {
  id: string;
  email: string;
  status: 'pending' | 'used' | 'expired' | 'revoked';
  expiresAt: string;
  lastSentAt: string | null;
};

export type InvitationLink = { id: string; token: string; url: string };
export type InvitationDelivery = InvitationLink & { delivery: 'sent' | 'failed' };

export type ConsoleState = {
  desktop?: boolean;
  installed: boolean;
  mfaEnabled: boolean;
  googleEnabled: boolean;
  smtpEnabled: boolean;
  mailHistoryAvailable: boolean;
  viewer: Viewer | null;
  requiresMfaSetup: boolean;
  hasPendingRecoveryCodes: boolean;
  invitations: InvitationSummary[];
};
