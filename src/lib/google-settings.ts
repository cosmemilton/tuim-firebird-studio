export type GoogleSettings = {
  enabled: boolean;
  clientId: string;
  hasClientSecret: boolean;
  redirectUri: string;
};

export type GoogleSettingsInput = {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  password: string;
};
