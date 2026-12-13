export type ConnectionFields = {
  scope: 'personal' | 'shared';
  name: string;
  environment: string;
  host: string;
  port: number;
  database: string;
  role: string;
  charset: string;
  clientKey: string;
};

export type FirebirdLogin = { username: string; password: string };
export type ConnectionCredentials = FirebirdLogin & { clearPassword?: boolean };

export type ConnectionInput = ConnectionFields & {
  id?: string;
  revision?: number;
  shareUserIds: string[];
  credentials?: ConnectionCredentials;
};

export type FirebirdConnection = ConnectionFields & {
  id: string;
  revision: number;
  canManage: boolean;
  shareUserIds: string[];
  username: string;
  hasPassword: boolean;
};

export type FirebirdExplorerState = {
  connections: FirebirdConnection[];
  users: { id: string; name: string; email: string }[];
};
