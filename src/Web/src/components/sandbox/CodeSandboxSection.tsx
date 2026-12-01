import { useEffect, useState } from 'react';
import type { CodeSandboxSettings, SandboxStatus, SnowHaloProxyConfig } from '../../model';
import { ActionButton } from '../common/ActionButton';
import { LineInput } from '../common/LineInput';
import { SectionBlock } from '../common/SectionBlock';
import { SettingRow } from '../common/SettingRow';
import { SwitchRow } from '../common/SwitchRow';

interface Props {
  sandbox: SandboxStatus;
  proxyConfig: SnowHaloProxyConfig;
  busy: string | null;
  onSaveCodeSandbox(next: CodeSandboxSettings): Promise<void>;
  onSaveProxyConfig(next: SnowHaloProxyConfig): Promise<void>;
  onCreateShortcut(): Promise<void>;
  onRemoveShortcut(): Promise<void>;
  onCreateAgyHelper(): Promise<void>;
}

export function CodeSandboxSection({
  sandbox,
  proxyConfig,
  busy,
  onSaveCodeSandbox,
  onSaveProxyConfig,
  onCreateShortcut,
  onRemoveShortcut,
  onCreateAgyHelper
}: Props) {
  const [cs, setCs] = useState<CodeSandboxSettings>(sandbox.codeSandbox);
  const [allowInput, setAllowInput] = useState(sandbox.codeSandbox.allowGrants.join('\n'));

  useEffect(() => {
    setCs(sandbox.codeSandbox);
    setAllowInput(sandbox.codeSandbox.allowGrants.join('\n'));
  }, [sandbox.codeSandbox]);

  const commitCodeSandbox = async (next: CodeSandboxSettings, allowText?: string) => {
    const grants = (allowText ?? allowInput)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    await onSaveCodeSandbox({ ...next, allowGrants: grants });
  };

  return (
    <>
      <SectionBlock title="代码执行沙盒">
        <SwitchRow
          label="关闭终端沙盒"
          checked={!cs.enableTerminalSandbox}
          disabled={!!busy}
          onChange={(unrestricted) => {
            const next = { ...cs, enableTerminalSandbox: !unrestricted };
            setCs(next);
            void commitCodeSandbox(next);
          }}
        />

        <SettingRow label="权限预设">
          <select
            disabled={!!busy}
            value={cs.permissionPreset}
            onChange={(e) => {
              const next = { ...cs, permissionPreset: e.currentTarget.value as CodeSandboxSettings['permissionPreset'] };
              setCs(next);
              void commitCodeSandbox(next);
            }}
          >
            <option value="AGENT_PERMISSION_PRESET_TURBO">Turbo（无限制）</option>
            <option value="AGENT_PERMISSION_PRESET_AUTO">Auto（沙盒自动）</option>
            <option value="AGENT_PERMISSION_PRESET_DEFAULT">Default（标准）</option>
            <option value="AGENT_PERMISSION_PRESET_VETTED">Vetted（仅核准）</option>
            <option value="AGENT_PERMISSION_PRESET_REQUEST_REVIEW">Request Review（每次确认）</option>
          </select>
        </SettingRow>

        <SettingRow label="命令自动执行">
          <select
            disabled={!!busy}
            value={cs.autoExecutionPolicy}
            onChange={(e) => {
              const next = { ...cs, autoExecutionPolicy: e.currentTarget.value as CodeSandboxSettings['autoExecutionPolicy'] };
              setCs(next);
              void commitCodeSandbox(next);
            }}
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
            onChange={(e) => {
              const next = { ...cs, artifactReviewMode: e.currentTarget.value as CodeSandboxSettings['artifactReviewMode'] };
              setCs(next);
              void commitCodeSandbox(next);
            }}
          >
            <option value="ARTIFACT_REVIEW_MODE_TURBO">Turbo（免确认）</option>
            <option value="ARTIFACT_REVIEW_MODE_AUTO">Auto</option>
            <option value="ARTIFACT_REVIEW_MODE_ALWAYS">Always</option>
          </select>
        </SettingRow>

        <SettingRow label="浏览器 JS">
          <select
            disabled={!!busy}
            value={cs.browserJsExecutionPolicy}
            onChange={(e) => {
              const next = {
                ...cs,
                browserJsExecutionPolicy: e.currentTarget.value as CodeSandboxSettings['browserJsExecutionPolicy']
              };
              setCs(next);
              void commitCodeSandbox(next);
            }}
          >
            <option value="BROWSER_JS_EXECUTION_POLICY_TURBO">Turbo（无限制）</option>
            <option value="BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES">Model Decides</option>
            <option value="BROWSER_JS_EXECUTION_POLICY_ALWAYS_ASK">Always Ask</option>
            <option value="BROWSER_JS_EXECUTION_POLICY_DISABLED">Disabled</option>
          </select>
        </SettingRow>

        <div className="field-row" style={{ alignItems: 'start' }}>
          <div className="field-label" style={{ paddingTop: 6 }}>
            <span>命令白名单</span>
            <small>每行一条</small>
          </div>
          <div style={{ display: 'grid', gap: 8 }}>
            <textarea
              rows={3}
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
                  void commitCodeSandbox(cs, nextText);
                }}
              >
                + command(*)
              </ActionButton>
              <ActionButton variant="primary" size="small" disabled={!!busy} loading={busy === 'save-code-sandbox'} onClick={() => void commitCodeSandbox(cs)}>
                保存
              </ActionButton>
            </div>
          </div>
        </div>

        <SettingRow label="配置文件">
          <span className="path" title={sandbox.geminiConfigPath}>{sandbox.geminiConfigPath}</span>
        </SettingRow>
      </SectionBlock>

      <SectionBlock title="启动与工具">
        <SwitchRow
          label="进程禁用沙盒"
          hint="--no-sandbox"
          checked={proxyConfig.unrestricted_sandbox}
          disabled={!!busy}
          onChange={(checked) => void onSaveProxyConfig({ ...proxyConfig, unrestricted_sandbox: checked })}
        />
        <SwitchRow
          label="子进程继承注入"
          checked={proxyConfig.child_injection}
          disabled={!!busy}
          onChange={(checked) => void onSaveProxyConfig({ ...proxyConfig, child_injection: checked })}
        />
        <SettingRow label="桌面快捷方式">
          <span className="path">{sandbox.shortcutExists ? sandbox.shortcutPath : '未创建'}</span>
          <div style={{ display: 'flex', gap: 4 }}>
            <ActionButton variant="primary" size="small" disabled={!!busy} onClick={() => void onCreateShortcut()}>
              {sandbox.shortcutExists ? '更新' : '创建'}
            </ActionButton>
            {sandbox.shortcutExists && (
              <ActionButton variant="danger" size="small" disabled={!!busy} onClick={() => void onRemoveShortcut()}>
                移除
              </ActionButton>
            )}
          </div>
        </SettingRow>
        <SettingRow label="agy 脚本">
          <LineInput mono readOnly value={sandbox.agyHelperExists ? sandbox.agyHelperPath : '未生成'} />
          <ActionButton size="small" disabled={!!busy} onClick={() => void onCreateAgyHelper()}>
            {sandbox.agyHelperExists ? '更新' : '生成'}
          </ActionButton>
        </SettingRow>
      </SectionBlock>
    </>
  );
}
