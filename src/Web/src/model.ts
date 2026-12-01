export const cx = (...names: Array<string | false | undefined>) => names.filter(Boolean).join(' ');

export interface ProcessSnapshot {
  pid: number;
  parentPid: number;
  name: string;
  role: string;
  injected: boolean;
  depth: number;
}

export interface Running {
  running: boolean;
  mainPid: number | null;
  shellInjected: boolean;
  processes: ProcessSnapshot[];
  error: string | null;
  version: number;
}

export interface ProxyEndpointSettings {
  enabled: boolean;
  type: 'socks5' | 'http';
  host: string;
  port: number;
  username: string;
  password: string;
}

export interface FakeIpSettings {
  enabled: boolean;
  cidr: string;
}

export interface TimeoutSettings {
  connect: number;
  send: number;
  recv: number;
}

export interface RoutingSettings {
  use_default_private: boolean;
}

export interface ProxyRulesSettings {
  allowed_ports: number[];
  udp_mode: 'auto' | 'block';
  ipv6_mode: 'proxy' | 'direct' | 'block';
  dns_mode: 'fake_ip' | 'direct';
  routing: RoutingSettings;
}

export interface ExtensionSettings {
  markdown_context_menu: boolean;
  context_display: boolean;
}

export interface SnowHaloProxyConfig {
  proxy: ProxyEndpointSettings;
  fake_ip: FakeIpSettings;
  timeout: TimeoutSettings;
  child_injection: boolean;
  child_injection_mode: 'filtered' | 'all';
  target_processes: string[];
  child_injection_exclude: string[];
  proxy_rules: ProxyRulesSettings;
  log_level: string;
  traffic_logging: boolean;
  unrestricted_sandbox: boolean;
  extensions?: ExtensionSettings;
}

export interface ModelQuotaInfo {
  modelId: string;
  displayName: string;
  remainingPercent: number;
  resetTime: string | null;
}

export interface QuotaBucketInfo {
  bucketId: string;
  window: string;
  label: string;
  remainingPercent: number;
  resetTime: string | null;
}

export interface QuotaPoolInfo {
  poolId: string;
  displayName: string;
  modelsSummary: string;
  modelNames: string[];
  buckets: QuotaBucketInfo[];
}

export interface AccountQuotaSnapshot {
  tier: string;
  projectId: string | null;
  eligible: boolean;
  statusText: string;
  models: ModelQuotaInfo[];
  checkedAt: string;
  pools?: QuotaPoolInfo[] | null;
}

export interface AccountSummary {
  id: string;
  email: string;
  label: string;
  authMethod: string;
  isCurrent: boolean;
  hasRefreshToken: boolean;
  updatedAt: string;
  quota: AccountQuotaSnapshot | null;
}

export interface LiveAccount {
  signedIn: boolean;
  email: string | null;
  authMethod: string | null;
  hasRefreshToken: boolean;
  installationId: string | null;
}

export interface CodeSandboxSettings {
  enableTerminalSandbox: boolean;
  permissionPreset:
    | 'SNOWHALO_UNRESTRICTED'
    | 'AGENT_PERMISSION_PRESET_TURBO'
    | 'AGENT_PERMISSION_PRESET_AUTO'
    | 'AGENT_PERMISSION_PRESET_DEFAULT'
    | 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW'
    | 'AGENT_PERMISSION_PRESET_VETTED';
  autoExecutionPolicy:
    | 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER'
    | 'CASCADE_COMMANDS_AUTO_EXECUTION_AUTO'
    | 'CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX'
    | 'CASCADE_COMMANDS_AUTO_EXECUTION_OFF';
  artifactReviewMode: 'ARTIFACT_REVIEW_MODE_TURBO' | 'ARTIFACT_REVIEW_MODE_AUTO' | 'ARTIFACT_REVIEW_MODE_ALWAYS';
  browserJsExecutionPolicy:
    | 'BROWSER_JS_EXECUTION_POLICY_TURBO'
    | 'BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES'
    | 'BROWSER_JS_EXECUTION_POLICY_ALWAYS_ASK'
    | 'BROWSER_JS_EXECUTION_POLICY_DISABLED';
  allowGrants: string[];
  denyGrants: string[];
  isFullyUnrestricted: boolean;
}

export interface ConversationContextInfo {
  id: string;
  pbBytes: number;
  contextPercent: number;
  artifactCount: number;
  brainPath: string;
  updatedAt: string;
  tokensUsed?: number | null;
  maxContextTokens?: number | null;
  modelName?: string | null;
}

export interface SandboxStatus {
  codeSandbox: CodeSandboxSettings;
  geminiConfigPath: string;
  recentContexts: ConversationContextInfo[];
}

export interface UpdateRelease {
  version: string;
  fileName: string;
  url: string;
  size: number;
  digest: string;
}

export interface Preferences {
  transparentBackground: boolean;
  backgroundTransparency: number;
  antigravityExecutable: string | null;
  autoStartPrompted: boolean;
  shortcutPrompted: boolean;
  restartOnSwitch: boolean;
  customBackground: string | null;
}

export interface ShortcutStatus {
  exists: boolean;
  needsRepair: boolean;
  path: string | null;
}

export type Appearance = Pick<Preferences, 'transparentBackground' | 'backgroundTransparency'>;

export interface State {
  app: { version: string; installed: boolean };
  client: { executable: string | null; error: string | null };
  shortcut: ShortcutStatus;
  running: Running;
  proxyConfig: SnowHaloProxyConfig;
  liveAccount: LiveAccount;
  accounts: AccountSummary[];
  sandbox: SandboxStatus;
  preferences: Preferences;
  autoStartEnabled: boolean;
  backdropAvailable: boolean;
}

export interface ProxyProbeResult {
  ok: boolean;
  stage: string;
  latencyMs: number;
  message: string;
}

export interface EgressIpResult {
  ok: boolean;
  via: string;
  ip: string;
  city: string;
  region: string;
  country: string;
  asn: string;
  orgName: string;
  isDatacenter: boolean;
  error: string | null;
}

export interface LayerCheckResult {
  state: 'ok' | 'blocked' | 'inconclusive';
  reason: string;
  detail: string;
}

export interface GoogleAvailabilityResult {
  network: LayerCheckResult;
  geminiApi: LayerCheckResult;
  antigravity: LayerCheckResult;
  egress: EgressIpResult;
}
