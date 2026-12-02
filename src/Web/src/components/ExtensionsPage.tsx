import type { SnowHaloProxyConfig } from '../model';
import { PageHero } from './common/PageHero';
import { SectionBlock } from './common/SectionBlock';
import { SwitchRow } from './common/SwitchRow';

interface Props {
  proxyConfig: SnowHaloProxyConfig;
  busy: string | null;
  onSaveProxyConfig(next: SnowHaloProxyConfig): Promise<void>;
}

export function ExtensionsPage({
  proxyConfig,
  busy,
  onSaveProxyConfig
}: Props) {
  const ext = proxyConfig.extensions ?? { markdown_context_menu: true, context_display: true, hide_voice_buttons: true };

  const updateExt = (patch: Partial<typeof ext>) => {
    void onSaveProxyConfig({ ...proxyConfig, extensions: { ...ext, ...patch } });
  };

  return (
    <div className="page-wrap">
      <PageHero title="扩展" />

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
        <SwitchRow
          label="界面汉化（JSX 实验性）"
          hint="通过 AST 注入 React JSX 工厂汉化客户端界面，开启后新开或刷新页面生效"
          checked={ext.chinese_localization === true}
          disabled={!!busy}
          onChange={(chinese_localization) => updateExt({ chinese_localization })}
        />
      </SectionBlock>
    </div>
  );
}
