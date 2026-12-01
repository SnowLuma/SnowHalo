import type { CodeSandboxSettings, SnowHaloProxyConfig, State } from '../model';
import { ActionButton } from './common/ActionButton';
import { PageHero } from './common/PageHero';
import { StatusPill } from './common/StatusPill';
import { CodeSandboxSection } from './sandbox/CodeSandboxSection';
import { OverlaySection } from './sandbox/OverlaySection';

interface Props {
  state: State;
  busy: string | null;
  onSaveProxyConfig(cfg: SnowHaloProxyConfig): Promise<void>;
  onSaveCodeSandbox(cs: CodeSandboxSettings): Promise<void>;
  onApplyUnrestrictedPreset(enabled: boolean): Promise<void>;
  onCreateShortcut(): Promise<void>;
  onRemoveShortcut(): Promise<void>;
  onCreateAgyHelper(): Promise<void>;
}

export function SandboxOverlayPage({
  state,
  busy,
  onSaveProxyConfig,
  onSaveCodeSandbox,
  onApplyUnrestrictedPreset,
  onCreateShortcut,
  onRemoveShortcut,
  onCreateAgyHelper
}: Props) {
  const { proxyConfig, sandbox, liveAccount } = state;
  const unrestricted = sandbox.codeSandbox.isFullyUnrestricted;

  return (
    <div className="page-wrap">
      <PageHero
        title="沙盒与浮窗"
        meta={
          <StatusPill
            tone={unrestricted ? 'live' : 'warn'}
            label={unrestricted ? '无限制模式' : '标准模式'}
          />
        }
        actions={
          <ActionButton
            variant={unrestricted ? 'default' : 'solid'}
            disabled={!!busy}
            loading={busy === 'apply-unrestricted-sandbox'}
            onClick={() => void onApplyUnrestrictedPreset(!unrestricted)}
          >
            {unrestricted ? '恢复默认' : '一键无限制'}
          </ActionButton>
        }
      />

      <CodeSandboxSection
        sandbox={sandbox}
        proxyConfig={proxyConfig}
        busy={busy}
        onSaveCodeSandbox={onSaveCodeSandbox}
        onSaveProxyConfig={onSaveProxyConfig}
        onCreateShortcut={onCreateShortcut}
        onRemoveShortcut={onRemoveShortcut}
        onCreateAgyHelper={onCreateAgyHelper}
      />

      <OverlaySection
        proxyConfig={proxyConfig}
        liveAccount={liveAccount}
        busy={busy}
        onSaveProxyConfig={onSaveProxyConfig}
      />
    </div>
  );
}
