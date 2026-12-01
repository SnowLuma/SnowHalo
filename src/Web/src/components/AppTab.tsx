import type { State } from '../model';
import { ActionButton } from './common/ActionButton';
import { FilePathLink } from './common/FilePathLink';
import { PageHero } from './common/PageHero';
import { SectionBlock } from './common/SectionBlock';
import { SettingRow } from './common/SettingRow';
import { StatusPill } from './common/StatusPill';

interface Props {
  state: State;
  busy: string | null;
  onLaunch(): void;
  onRestart(): void;
  onStop(): void;
  onChangeClient(action: 'pick-antigravity-path' | 'reset-antigravity-path'): void;
  onCreateShortcut(): void;
  onLocateShortcut(): void;
  onRemoveShortcut(): void;
}

export function AppTab({
  state,
  busy,
  onLaunch,
  onRestart,
  onStop,
  onChangeClient,
  onCreateShortcut,
  onLocateShortcut,
  onRemoveShortcut
}: Props) {
  const { running, client, preferences, shortcut } = state;
  const clientPath = preferences.antigravityExecutable ?? client.executable;

  const shortcutTone = !shortcut.exists ? 'idle' : shortcut.needsRepair ? 'warn' : 'live';
  const shortcutLabel = !shortcut.exists ? '未创建' : shortcut.needsRepair ? '需要修复' : '正常';

  return (
    <div className="page-wrap">
      <PageHero
        title="应用"
        actions={
          !running.running ? (
            <ActionButton variant="primary" disabled={!!busy} loading={busy === 'launch'} onClick={onLaunch}>
              启动
            </ActionButton>
          ) : (
            <>
              <ActionButton variant="primary" disabled={!!busy} onClick={onLaunch}>激活</ActionButton>
              <ActionButton disabled={!!busy} loading={busy === 'restart'} onClick={onRestart}>重启</ActionButton>
              <ActionButton variant="danger" disabled={!!busy} onClick={onStop}>关闭</ActionButton>
            </>
          )
        }
      />

      <div className="split-sections">
        <SectionBlock title="Antigravity 客户端">
          <SettingRow label="可执行文件">
            {clientPath ? <FilePathLink path={clientPath} /> : <span className="muted-note">{client.error || '未检测到'}</span>}
          </SettingRow>
          <SettingRow label="位置调整">
            <span />
            <div className="hero-actions">
              {preferences.antigravityExecutable && (
                <ActionButton size="small" disabled={!!busy} onClick={() => onChangeClient('reset-antigravity-path')}>
                  恢复自动检测
                </ActionButton>
              )}
              <ActionButton variant="primary" size="small" disabled={!!busy} onClick={() => onChangeClient('pick-antigravity-path')}>
                选择文件
              </ActionButton>
            </div>
          </SettingRow>
        </SectionBlock>

        <SectionBlock title="桌面快捷方式">
          <SettingRow label="当前状态">
            <StatusPill tone={shortcutTone} label={shortcutLabel} />
            <div className="hero-actions">
              <ActionButton
                variant="primary"
                size="small"
                disabled={!!busy}
                loading={busy === 'shortcut'}
                onClick={onCreateShortcut}
              >
                {shortcut.exists ? (shortcut.needsRepair ? '修复快捷方式' : '更新快捷方式') : '创建快捷方式'}
              </ActionButton>
              {shortcut.exists && (
                <>
                  <ActionButton size="small" disabled={!!busy} onClick={onLocateShortcut}>
                    桌面定位
                  </ActionButton>
                  <ActionButton variant="danger" size="small" disabled={!!busy} onClick={onRemoveShortcut}>
                    删除
                  </ActionButton>
                </>
              )}
            </div>
          </SettingRow>
          {shortcut.path && (
            <SettingRow label="链接文件">
              <FilePathLink path={shortcut.path} />
            </SettingRow>
          )}
        </SectionBlock>
      </div>
    </div>
  );
}
