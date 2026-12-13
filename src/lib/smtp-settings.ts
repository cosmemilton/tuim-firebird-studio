export type SmtpSecurity = 'starttls' | 'tls' | 'plain';

export type SmtpSettings = {
  enabled: boolean;
  host: string;
  port: number;
  security: SmtpSecurity;
  senderName: string;
  senderEmail: string;
  username: string;
  hasPassword: boolean;
};

export type SmtpSettingsInput = Omit<SmtpSettings, 'hasPassword'> & {
  smtpPassword: string;
  password: string;
};
