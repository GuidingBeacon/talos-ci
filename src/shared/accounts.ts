export interface Workspace {
  id: string;
  name: string;
  owner: string;
  createdAt: string;
}

export interface GitHubConfigurationStatus {
  oauthConfigured: boolean;
  appConfigured: boolean;
  appId: string;
  appSlug: string;
  clientId: string;
  clientSecretConfigured: boolean;
  privateKeyConfigured: boolean;
  webhookSecretConfigured: boolean;
  canConfigureLocally: boolean;
  callbackUrl: string;
  webhookUrl: string;
  webhooksReachable: boolean;
  installUrl: string | null;
}

export interface GitHubRepository {
  id: number;
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  defaultBranch: string;
  installationId: number;
  connected: boolean;
}

export interface GitHubInstallation {
  id: number;
  account: string;
  repositorySelection: string;
  permissions: Record<string, unknown>;
  manageUrl: string;
  suspended: boolean;
}

export interface GitHubAccess {
  repositories: GitHubRepository[];
  installations: GitHubInstallation[];
  installUrl: string | null;
  truncated: boolean;
}
