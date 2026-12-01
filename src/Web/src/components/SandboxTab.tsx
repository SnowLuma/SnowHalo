import type { CodeSandboxSettings, SandboxStatus, SnowHaloProxyConfig } from '../model';
import { FilePathLink } from './common/FilePathLink';
import { PageHero } from './common/PageHero';
import { SectionBlock } from './common/SectionBlock';
import { SettingRow } from './common/SettingRow';
import { SwitchRow } from './common/SwitchRow';

interface Props {
  sandbox: SandboxStatus;
  proxyConfig: SnowHaloProxyConfig;
  busy: string | null;
  onSaveCodeSandbox(next: CodeSandboxSettings): Promise<void>;
  onSaveProxyConfig(next: SnowHaloProxyConfig): Promise<void>;
}

const LEVELS: Array<{
  id: CodeSandboxSettings['permissionPreset'];
  title: string;
  desc: string;
  terminalSandbox: boolean;
  autoExec: CodeSandboxSettings['autoExecutionPolicy'];
  review: CodeSandboxSettings['artifactReviewMode'];
  browserJs: CodeSandboxSettings['browserJsExecutionPolicy'];
}> = [
  {
    id: 'SNOWHALO_UNRESTRICTED',
    title: '无限制（完全不隔离）',
    desc: '直通当前桌面并关闭终端沙盒',
    terminalSandbox: false,
    autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER',
    review: 'ARTIFACT_REVIEW_MODE_TURBO',
    browserJs: 'BROWSER_JS_EXECUTION_POLICY_TURBO'
  },
  {
    id: 'AGENT_PERMISSION_PRESET_TURBO',
    title: 'Turbo',
    desc: '原生高权限预设',
    terminalSandbox: false,
    autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER',
    review: 'ARTIFACT_REVIEW_MODE_TURBO',
    browserJs: 'BROWSER_JS_EXECUTION_POLICY_TURBO'
  },
  {
    id: 'AGENT_PERMISSION_PRESET_AUTO',
    title: 'Auto',
    desc: '由模型自动判断',
    terminalSandbox: true,
    autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_AUTO',
    review: 'ARTIFACT_REVIEW_MODE_AUTO',
    browserJs: 'BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES'
  },
  {
    id: 'AGENT_PERMISSION_PRESET_DEFAULT',
    title: 'Default',
    desc: '原生默认沙盒隔离',
    terminalSandbox: true,
    autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX',
    review: 'ARTIFACT_REVIEW_MODE_AUTO',
    browserJs: 'BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES'
  },
  {
    id: 'AGENT_PERMISSION_PRESET_VETTED',
    title: 'Vetted',
    desc: '仅信任命令免确认',
    terminalSandbox: true,
    autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX',
    review: 'ARTIFACT_REVIEW_MODE_AUTO',
    browserJs: 'BROWSER_JS_EXECUTION_POLICY_ALWAYS_ASK'
  },
  {
    id: 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW',
    title: 'Request Review',
    desc: '命令与产物均需确认',
    terminalSandbox: false,
    autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_OFF',
    review: 'ARTIFACT_REVIEW_MODE_ALWAYS',
    browserJs: 'BROWSER_JS_EXECUTION_POLICY_ALWAYS_ASK'
  }
];

export function SandboxTab({
  sandbox,
  proxyConfig,
  busy,
  onSaveCodeSandbox,
  onSaveProxyConfig
}: Props) {
  const cs = sandbox.codeSandbox;
  const effectiveLevel =
    proxyConfig.unrestricted_sandbox && !cs.enableTerminalSandbox && cs.permissionPreset === 'AGENT_PERMISSION_PRESET_TURBO'
      ? 'SNOWHALO_UNRESTRICTED'
      : cs.permissionPreset;

  return (
    <div className="page-wrap">
      <PageHero title="沙箱" />

      <div className="split-sections">
        <SectionBlock title="隔离级别">
          {LEVELS.map((item) => {
            const active = effectiveLevel === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={active ? 'mode-row is-active' : 'mode-row'}
                disabled={!!busy}
                onClick={() =>
                  void onSaveCodeSandbox({
                    ...cs,
                    enableTerminalSandbox: item.terminalSandbox,
                    permissionPreset: item.id,
                    autoExecutionPolicy: item.autoExec,
                    artifactReviewMode: item.review,
                    browserJsExecutionPolicy: item.browserJs
                  })
                }
              >
                <span className="mode-row-main">
                  <strong>{item.title}</strong>
                  <small>{item.desc}</small>
                </span>
                {active && <span className="mode-mark">当前</span>}
              </button>
            );
          })}
        </SectionBlock>

        <SectionBlock title="选项">
          <SwitchRow
            label="旁路桌面隔离"
            checked={proxyConfig.unrestricted_sandbox}
            disabled={!!busy}
            onChange={(unrestricted_sandbox) => void onSaveProxyConfig({ ...proxyConfig, unrestricted_sandbox })}
          />
          <SwitchRow
            label="关闭终端沙盒"
            checked={!cs.enableTerminalSandbox}
            disabled={!!busy}
            onChange={(unrestricted) =>
              void onSaveCodeSandbox({ ...cs, enableTerminalSandbox: !unrestricted })
            }
          />
          <SettingRow label="配置文件">
            <FilePathLink path={sandbox.geminiConfigPath} />
          </SettingRow>
        </SectionBlock>
      </div>
    </div>
  );
}
