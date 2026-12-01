import { useEffect, useState } from 'react';
import type { CodeSandboxSettings, SandboxStatus, SnowHaloProxyConfig } from '../../model';
import { ActionButton } from '../common/ActionButton';
import { FilePathLink } from '../common/FilePathLink';
import { SectionBlock } from '../common/SectionBlock';
import { SettingRow } from '../common/SettingRow';
import { SubPage } from '../common/SubPage';
import { SwitchRow } from '../common/SwitchRow';

interface Props {
  sandbox: SandboxStatus;
  proxyConfig: SnowHaloProxyConfig;
  busy: string | null;
  onBack(): void;
  onSaveCodeSandbox(next: CodeSandboxSettings): Promise<void>;
  onSaveProxyConfig(next: SnowHaloProxyConfig): Promise<void>;
}

export function SandboxConfigPage({
  sandbox,
  proxyConfig,
  busy,
  onBack,
  onSaveCodeSandbox,
  onSaveProxyConfig
}: Props) {
  const [cs, setCs] = useState<CodeSandboxSettings>(sandbox.codeSandbox);
  const [allowInput, setAllowInput] = useState(sandbox.codeSandbox.allowGrants.join('\n'));
  const [bypass, setBypass] = useState(proxyConfig.unrestricted_sandbox);

  useEffect(() => {
    setCs(sandbox.codeSandbox);
    setAllowInput(sandbox.codeSandbox.allowGrants.join('\n'));
  }, [sandbox.codeSandbox]);

  useEffect(() => {
    setBypass(proxyConfig.unrestricted_sandbox);
  }, [proxyConfig.unrestricted_sandbox]);

  const effectiveLevel =
    bypass && !cs.enableTerminalSandbox && cs.permissionPreset === 'AGENT_PERMISSION_PRESET_TURBO'
      ? 'SNOWHALO_UNRESTRICTED'
      : cs.permissionPreset;

  const saveAll = async () => {
    const allowGrants = allowInput
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (bypass !== proxyConfig.unrestricted_sandbox) {
      await onSaveProxyConfig({ ...proxyConfig, unrestricted_sandbox: bypass });
    }
    await onSaveCodeSandbox({ ...cs, allowGrants });
  };

  return (
    <SubPage
      title="代码沙盒设置"
      backLabel="返回概览"
      onBack={onBack}
      actions={
        <ActionButton
          variant="primary"
          disabled={!!busy}
          loading={busy === 'save-code-sandbox' || busy === 'save-proxy-config'}
          onClick={() => void saveAll()}
        >
          保存配置
        </ActionButton>
      }
    >
      <div className="split-sections">
        <SectionBlock title="沙盒与隔离">
          <SettingRow label="沙盒等级">
            <select
              disabled={!!busy}
              value={effectiveLevel}
              onChange={(e) => {
                const val = e.currentTarget.value as CodeSandboxSettings['permissionPreset'];
                if (val === 'SNOWHALO_UNRESTRICTED') {
                  setBypass(true);
                  setCs({
                    ...cs,
                    enableTerminalSandbox: false,
                    permissionPreset: 'SNOWHALO_UNRESTRICTED',
                    autoExecutionPolicy: 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER',
                    artifactReviewMode: 'ARTIFACT_REVIEW_MODE_TURBO',
                    browserJsExecutionPolicy: 'BROWSER_JS_EXECUTION_POLICY_TURBO'
                  });
                } else {
                  setCs({
                    ...cs,
                    enableTerminalSandbox: val !== 'AGENT_PERMISSION_PRESET_TURBO' && val !== 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW',
                    permissionPreset: val
                  });
                }
              }}
            >
              <option value="SNOWHALO_UNRESTRICTED">无限制（直通当前桌面）</option>
              <option value="AGENT_PERMISSION_PRESET_TURBO">Turbo（原生）</option>
              <option value="AGENT_PERMISSION_PRESET_AUTO">Auto</option>
              <option value="AGENT_PERMISSION_PRESET_DEFAULT">Default</option>
              <option value="AGENT_PERMISSION_PRESET_VETTED">Vetted</option>
              <option value="AGENT_PERMISSION_PRESET_REQUEST_REVIEW">Request Review</option>
            </select>
          </SettingRow>

          <SwitchRow
            label="旁路隔离"
            hint="不隔离桌面窗口"
            checked={bypass}
            disabled={!!busy}
            onChange={setBypass}
          />

          <SwitchRow
            label="关闭终端沙盒"
            checked={!cs.enableTerminalSandbox}
            disabled={!!busy}
            onChange={(unrestricted) => setCs({ ...cs, enableTerminalSandbox: !unrestricted })}
          />
        </SectionBlock>

        <SectionBlock title="执行与审查策略">
          <SettingRow label="命令自动执行">
            <select
              disabled={!!busy}
              value={cs.autoExecutionPolicy}
              onChange={(e) =>
                setCs({ ...cs, autoExecutionPolicy: e.currentTarget.value as CodeSandboxSettings['autoExecutionPolicy'] })
              }
            >
              <option value="CASCADE_COMMANDS_AUTO_EXECUTION_EAGER">始终放行</option>
              <option value="CASCADE_COMMANDS_AUTO_EXECUTION_AUTO">智能判断</option>
              <option value="CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX">仅沙盒内放行</option>
              <option value="CASCADE_COMMANDS_AUTO_EXECUTION_OFF">关闭</option>
            </select>
          </SettingRow>

          <SettingRow label="产物审查">
            <select
              disabled={!!busy}
              value={cs.artifactReviewMode}
              onChange={(e) =>
                setCs({ ...cs, artifactReviewMode: e.currentTarget.value as CodeSandboxSettings['artifactReviewMode'] })
              }
            >
              <option value="ARTIFACT_REVIEW_MODE_TURBO">Turbo</option>
              <option value="ARTIFACT_REVIEW_MODE_AUTO">Auto</option>
              <option value="ARTIFACT_REVIEW_MODE_ALWAYS">Always</option>
            </select>
          </SettingRow>

          <SettingRow label="浏览器 JS">
            <select
              disabled={!!busy}
              value={cs.browserJsExecutionPolicy}
              onChange={(e) =>
                setCs({ ...cs, browserJsExecutionPolicy: e.currentTarget.value as CodeSandboxSettings['browserJsExecutionPolicy'] })
              }
            >
              <option value="BROWSER_JS_EXECUTION_POLICY_TURBO">Turbo</option>
              <option value="BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES">Model Decides</option>
              <option value="BROWSER_JS_EXECUTION_POLICY_ALWAYS_ASK">Always Ask</option>
              <option value="BROWSER_JS_EXECUTION_POLICY_DISABLED">Disabled</option>
            </select>
          </SettingRow>
        </SectionBlock>
      </div>

      <SectionBlock title="命令白名单与配置文件">
        <div className="field-row" style={{ alignItems: 'start' }}>
          <div className="field-label" style={{ paddingTop: 6 }}>
            <span>命令白名单</span>
            <small>每行一条</small>
          </div>
          <div style={{ display: 'grid', gap: 8 }}>
            <textarea
              rows={5}
              className="mono"
              value={allowInput}
              onChange={(e) => setAllowInput(e.currentTarget.value)}
              placeholder="command(*)"
            />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <ActionButton
                size="small"
                disabled={!!busy}
                onClick={() => {
                  const nextText = allowInput.includes('command(*)')
                    ? allowInput
                    : ['command(*)', ...allowInput.split(/\r?\n/).filter(Boolean)].join('\n');
                  setAllowInput(nextText);
                }}
              >
                + command(*)
              </ActionButton>
            </div>
          </div>
        </div>

        <SettingRow label="配置文件">
          <FilePathLink path={sandbox.geminiConfigPath} />
        </SettingRow>
      </SectionBlock>
    </SubPage>
  );
}
