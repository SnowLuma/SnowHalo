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
  totalMemoryMb?: number;
}

export interface ProxyEndpointSettings {
  enabled: boolean;
  type: 'socks5' | 'http';
  host: string;
  port: number;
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
  routing: RoutingSettings;
}

export interface ExtensionSettings {
  markdown_context_menu: boolean;
  context_display: boolean;
  hide_voice_buttons?: boolean;
  chinese_localization?: boolean;
}

export interface SnowHaloProxyConfig {
  proxy: ProxyEndpointSettings;
  timeout: TimeoutSettings;
  proxy_rules: ProxyRulesSettings;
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

export interface SandboxStatus {
  codeSandbox: CodeSandboxSettings;
  geminiConfigPath: string;
}

export interface UpdateMirrorProbe {
  id: string;
  name: string;
  verified: boolean;
  latencyMs: number;
  speedBytesPerSec: number;
  message: string;
  recommended: boolean;
}

export interface UpdateRelease {
  version: string;
  fileName: string;
  url: string;
  size: number;
  digest: string;
  signatureVerified?: boolean;
  recommendedMirrorId?: string | null;
  mirrors?: UpdateMirrorProbe[] | null;
}

export interface UpdateDownloadResult {
  path: string;
  mirrorId: string;
  mirrorName: string;
}

export interface UpdateApplyResult {
  mode: 'installer' | 'portable';
  path: string;
}

export interface Preferences {
  transparentBackground: boolean;
  backgroundTransparency: number;
  antigravityExecutable: string | null;
  autoStartPrompted: boolean;
  shortcutPrompted: boolean;
  restartOnSwitch: boolean;
  customBackground: string | null;
  autoCheckUpdates: boolean;
}

export interface ShortcutStatus {
  exists: boolean;
  needsRepair: boolean;
  path: string | null;
}

export type Appearance = Pick<Preferences, 'transparentBackground' | 'backgroundTransparency'>;

export interface TraceHop {
  name: string;
  detail: string;
  latencyMs: number;
  state: 'ok' | 'warn' | 'bad' | 'idle';
}

export interface NetworkTraceResult {
  ok: boolean;
  fromCache: boolean;
  cacheState: string;
  totalMs: number;
  exitIp: string | null;
  colo: string | null;
  country: string | null;
  checkedAt: string;
  hops: TraceHop[];
}

export interface TimeAnalyticsSnapshot {
  total24h: number;
  total7d: number;
  hourly24: number[];
  daily7: number[];
  updatedAt: string;
}

export interface State {
  app: { version: string; installed: boolean };
  client: { executable: string | null; error: string | null };
  shortcut: ShortcutStatus;
  running: Running;
  proxyConfig: SnowHaloProxyConfig;
  liveAccount: LiveAccount;
  accounts: AccountSummary[];
  sandbox: SandboxStatus;
  networkTrace: NetworkTraceResult | null;
  timeAnalytics: TimeAnalyticsSnapshot;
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
