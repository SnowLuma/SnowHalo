import { useEffect, useRef, useState } from 'react';
import { windowAction } from '../bridge';
import type { Appearance, Preferences, State, UpdateRelease } from '../model';
import { FilePathLink } from './common/FilePathLink';

interface Props {
  app: State['app'];
  preferences: Preferences;
  autoStartEnabled: boolean;
  client: State['client'];
  available: boolean;
  update: UpdateRelease | null | undefined;
  updatePercent: number;
  downloaded: boolean;
  busy: string | null;
  back(): void;
  changeClient(action: 'pick-antigravity-path' | 'reset-antigravity-path'): void;
  changeAutoStart(enabled: boolean): void;
  changeRestartOnSwitch(enabled: boolean): void;
  changeAutoCheckUpdates(enabled: boolean): void;
  changeAppearance(value: Appearance): Promise<void>;
  changeBackground(action: 'pick-background' | 'reset-background'): void;
  checkUpdate(): void;
  probeUpdateMirrors(): void;
  downloadUpdate(mirrorId?: string): void;
  openDataDir(): void;
}

export function PreferencesPage({
  app,
  preferences,
  autoStartEnabled,
  client,
  available,
  update,
  updatePercent,
  downloaded,
  busy,
  back,
  changeClient,
  changeAutoStart,
  changeRestartOnSwitch,
  changeAutoCheckUpdates,
  changeAppearance,
  changeBackground,
  checkUpdate,
  probeUpdateMirrors,
  downloadUpdate,
  openDataDir
}: Props) {
  const { transparentBackground, backgroundTransparency, customBackground } = preferences;
  const clientPath = preferences.antigravityExecutable ?? client.executable;
  const [selectedMirrorId, setSelectedMirrorId] = useState<string | undefined>(undefined);

  useEffect(() => {
    setSelectedMirrorId(update?.recommendedMirrorId ?? undefined);
  }, [update?.version, update?.recommendedMirrorId]);

  useEffect(() => () => {
    document.documentElement.style.removeProperty('--preview-transparency');
    windowAction('window-end-preview');
  }, []);

  const canDownload = !!update?.signatureVerified && !!update?.mirrors?.some((m) => m.id === (selectedMirrorId ?? update.recommendedMirrorId) && m.verified);

  return (
    <article className="preferences-page">
      <button className="back-link" data-back disabled={!!busy} onClick={back}>
        <i aria-hidden="true" />
        返回
      </button>
      <h1>设置</h1>

      <section className="preference-section">
        <h2>客户端</h2>
        <div className="preference-options">
          <div className="preference-row client-location">
            <span>Antigravity 路径</span>
            <div className="client-actions">
              {preferences.antigravityExecutable && (
                <button disabled={!!busy} onClick={() => changeClient('reset-antigravity-path')}>恢复自动检测</button>
              )}
              <button disabled={!!busy} onClick={() => changeClient('pick-antigravity-path')}>选择文件</button>
            </div>
            {clientPath && <div style={{ gridColumn: '1 / -1', minWidth: 0 }}><FilePathLink path={clientPath} /></div>}
            {(client.error || !clientPath) && (
              <p className="preference-note">{client.error || '未检测到 Antigravity.exe'}</p>
            )}
          </div>
          <label className="preference-row">
            <span>切换账号后自动重启客户端</span>
            <input
              className="switch"
              type="checkbox"
              role="switch"
              disabled={!!busy}
              checked={preferences.restartOnSwitch}
              onChange={(e) => changeRestartOnSwitch(e.currentTarget.checked)}
            />
          </label>
          <label className="preference-row">
            <span>开机自启动</span>
            <input
              className="switch"
              type="checkbox"
              role="switch"
              disabled={!!busy}
              checked={autoStartEnabled}
              onChange={(e) => changeAutoStart(e.currentTarget.checked)}
            />
          </label>
          <div className="preference-row">
            <span>数据目录</span>
            <div className="client-actions">
              <button disabled={!!busy} onClick={openDataDir}>打开</button>
            </div>
          </div>
        </div>
      </section>

      <section className="preference-section">
        <h2>外观</h2>
        <div className="preference-options">
          <div className="preference-row">
            <span>背景图片</span>
            <div className="client-actions">
              {customBackground && (
                <button type="button" disabled={!!busy} onClick={() => changeBackground('reset-background')}>恢复默认</button>
              )}
              <button type="button" disabled={!!busy} onClick={() => changeBackground('pick-background')}>选择图片</button>
            </div>
          </div>
          <label className="preference-row">
            <span>半透明背景</span>
            <input
              className="switch"
              type="checkbox"
              role="switch"
              disabled={!!busy || !available}
              checked={transparentBackground}
              onChange={(e) => void changeAppearance({ transparentBackground: e.currentTarget.checked, backgroundTransparency })}
            />
          </label>
          {(customBackground || (available && transparentBackground)) && (
            <TransparencySlider
              saved={backgroundTransparency}
              disabled={!!busy && busy !== 'appearance'}
              commit={(value) => changeAppearance({ transparentBackground, backgroundTransparency: value })}
            />
          )}
          {!available && <p className="preference-note">当前系统未开启透明效果</p>}
        </div>
      </section>

      <section className="preference-section">
        <h2>软件更新</h2>
        <div className="preference-options">
          <label className="preference-row">
            <span>启动时自动检查更新</span>
            <input
              className="switch"
              type="checkbox"
              role="switch"
              disabled={!!busy}
              checked={preferences.autoCheckUpdates}
              onChange={(e) => changeAutoCheckUpdates(e.currentTarget.checked)}
            />
          </label>
          <div className="preference-row">
            <span>SnowHalo v{app.version} · {app.installed ? '安装版' : '便携版'}</span>
            <div className="client-actions">
              <button disabled={!!busy} onClick={checkUpdate}>{busy === 'check-update' ? '正在检查…' : '检查更新'}</button>
            </div>
          </div>
          {update === null && <p className="preference-note" role="status">已是最新版本</p>}
          {update && (
            <>
              <div className="preference-row">
                <span>
                  新版本 {update.version} · {(update.size / 1024 / 1024).toFixed(1)} MB
                </span>
                <div className="client-actions">
                  <button disabled={!!busy} onClick={probeUpdateMirrors}>
                    {busy === 'probe-update-mirrors' ? '正在测速…' : '重新测速'}
                  </button>
                  <button disabled={!!busy || !canDownload} onClick={() => downloadUpdate(selectedMirrorId)}>
                    {busy === 'download-update'
                      ? `正在下载 ${updatePercent}%`
                      : app.installed
                        ? '关闭并安装'
                        : downloaded ? '重启并更新' : '下载并重启'}
                  </button>
                </div>
              </div>
              {update.mirrors && update.mirrors.length > 0 && (
                <div className="mirror-panel">
                  <p className="preference-note">
                    {(() => {
                      const verifiedCount = update.mirrors.filter((m) => m.verified).length;
                      return verifiedCount > 0
                        ? `已验证 ${verifiedCount}/${update.mirrors.length} 个镜像`
                        : '暂无可用镜像，请检查网络或代理后重试';
                    })()}
                  </p>
                  <div className="mirror-list" role="radiogroup" aria-label="更新镜像源">
                    {update.mirrors.map((mirror) => {
                      const checked = (selectedMirrorId ?? update.recommendedMirrorId) === mirror.id;
                      return (
                        <label
                          key={mirror.id}
                          className={`mirror-item${mirror.verified ? ' is-ok' : ' is-fail'}${checked ? ' is-selected' : ''}`}
                        >
                          <input
                            type="radio"
                            name="update-mirror"
                            value={mirror.id}
                            disabled={!!busy || !mirror.verified}
                            checked={checked}
                            onChange={() => setSelectedMirrorId(mirror.id)}
                          />
                          <span className="mirror-name">{mirror.name}</span>
                          {mirror.recommended && <span className="mirror-badge is-best">自动优选</span>}
                          {!mirror.recommended && mirror.verified && <span className="mirror-badge is-valid">已验证</span>}
                          {!mirror.verified && <span className="mirror-badge is-err">不可用</span>}
                          <span className="mirror-stat">{mirror.message}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </article>
  );
}

function TransparencySlider({ saved, disabled, commit }: {
  saved: number; disabled: boolean; commit(value: number): Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const gesture = useRef(0);
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const [draft, setDraft] = useState<number | null>(null);
  const percent = draft ?? saved;

  useEffect(() => {
    const range = input.current!;
    const finish = async () => {
      const current = ++gesture.current;
      await commitRef.current(range.valueAsNumber);
      if (gesture.current === current) {
        setDraft(null);
        document.documentElement.style.removeProperty('--preview-transparency');
      }
    };
    range.addEventListener('change', finish);
    return () => range.removeEventListener('change', finish);
  }, []);

  return (
    <label className="preference-row">
      <span>透明度</span>
      <span className="range-control">
        <input
          ref={input}
          type="range"
          min="0"
          max="100"
          value={percent}
          disabled={disabled}
          onInput={(event) => {
            const value = event.currentTarget.valueAsNumber;
            gesture.current++;
            setDraft(value);
            document.documentElement.style.setProperty('--preview-transparency', String(value));
            windowAction('window-preview-transparency', { backgroundTransparency: value });
          }}
        />
        <output>{percent}%</output>
      </span>
    </label>
  );
}
