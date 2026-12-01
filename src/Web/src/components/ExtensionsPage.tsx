import type { ConversationContextInfo, SnowHaloProxyConfig } from '../model';
import { ActionButton } from './common/ActionButton';
import { FilePathLink } from './common/FilePathLink';
import { PageHero } from './common/PageHero';
import { SectionBlock } from './common/SectionBlock';
import { SwitchRow } from './common/SwitchRow';

interface Props {
  proxyConfig: SnowHaloProxyConfig;
  contexts: ConversationContextInfo[];
  busy: string | null;
  onSaveProxyConfig(next: SnowHaloProxyConfig): Promise<void>;
  onRefreshContexts(): Promise<void>;
}

function formatBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatTokens(n: number) {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1000000) return `${(n / 1000000).toFixed(2).replace(/\.00$/, '')}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(n));
}

function formatTime(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false });
}

export function ExtensionsPage({
  proxyConfig,
  contexts,
  busy,
  onSaveProxyConfig,
  onRefreshContexts
}: Props) {
  const ext = proxyConfig.extensions ?? { markdown_context_menu: true, context_display: true, hide_voice_buttons: true };
  const radius = 12;
  const circumference = 2 * Math.PI * radius;

  const updateExt = (patch: Partial<typeof ext>) => {
    void onSaveProxyConfig({ ...proxyConfig, extensions: { ...ext, ...patch } });
  };

  return (
    <div className="page-wrap">
      <PageHero
        title="扩展"
        actions={
          <ActionButton size="small" disabled={!!busy} onClick={() => void onRefreshContexts()}>
            刷新上下文
          </ActionButton>
        }
      />

      <SectionBlock title="内置扩展">
        <SwitchRow
          label="Markdown 右键打开文件"
          checked={ext.markdown_context_menu}
          disabled={!!busy}
          onChange={(markdown_context_menu) => updateExt({ markdown_context_menu })}
        />
        <SwitchRow
          label="会话上下文追踪"
          checked={ext.context_display}
          disabled={!!busy}
          onChange={(context_display) => updateExt({ context_display })}
        />
        <SwitchRow
          label="隐藏输入框语音按钮"
          checked={ext.hide_voice_buttons !== false}
          disabled={!!busy}
          onChange={(hide_voice_buttons) => updateExt({ hide_voice_buttons })}
        />
      </SectionBlock>

      {ext.context_display && (
        <SectionBlock title={`上下文显示 (${contexts.length})`}>
          {contexts.length === 0 ? (
            <div className="field-row">
              <span className="field-label">记录</span>
              <span className="muted-note">暂无 Antigravity 会话记录</span>
            </div>
          ) : (
            contexts.map((item) => {
              const offset = circumference * (1 - Math.min(100, Math.max(0, item.contextPercent)) / 100);
              return (
                <div className="ctx-row" key={item.id}>
                  <div className="ctx-main">
                    <svg className="ctx-ring" viewBox="0 0 32 32" aria-label={`上下文占比 ${item.contextPercent}%`}>
                      <circle className="ctx-ring-track" cx="16" cy="16" r={radius} />
                      <circle
                        className="ctx-ring-fill"
                        cx="16"
                        cy="16"
                        r={radius}
                        strokeDasharray={circumference}
                        strokeDashoffset={offset}
                      />
                    </svg>
                    <div className="ctx-info">
                      <div className="ctx-title">
                        <span className="mono">{item.id.slice(0, 8)}</span>
                        {item.maxContextTokens ? (
                          <span className="mono muted-note">
                            {formatTokens(item.tokensUsed ?? 0)} / {formatTokens(item.maxContextTokens)} · {item.contextPercent.toFixed(0)}%
                          </span>
                        ) : (
                          <span className="mono muted-note">{formatBytes(item.pbBytes)} · {item.contextPercent.toFixed(0)}%</span>
                        )}
                      </div>
                      <div className="ctx-meta">
                        {item.modelName && <span>{item.modelName}</span>}
                        <span>产物 {item.artifactCount} 项</span>
                        <span>{formatTime(item.updatedAt)}</span>
                      </div>
                    </div>
                  </div>
                  <div style={{ minWidth: 0, maxWidth: '42%' }}>
                    <FilePathLink path={item.brainPath} />
                  </div>
                </div>
              );
            })
          )}
        </SectionBlock>
      )}
    </div>
  );
}
