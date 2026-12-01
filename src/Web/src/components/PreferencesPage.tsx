import { useEffect, useRef, useState } from 'react';
import { windowAction } from '../bridge';
import type { Appearance, Preferences, State } from '../model';

interface Props {
  app: State['app'];
  preferences: Preferences;
  autoStartEnabled: boolean;
  client: State['client'];
  available: boolean;
  busy: string | null;
  back(): void;
  changeClient(action: 'pick-antigravity-path' | 'reset-antigravity-path'): void;
  changeAutoStart(enabled: boolean): void;
  changeAppearance(value: Appearance): Promise<void>;
  changeBackground(action: 'pick-background' | 'reset-background'): void;
  openDataDir(): void;
}

export function PreferencesPage({
  app,
  preferences,
  autoStartEnabled,
  client,
  available,
  busy,
  back,
  changeClient,
  changeAutoStart,
  changeAppearance,
  changeBackground,
  openDataDir
}: Props) {
  const { transparentBackground, backgroundTransparency, customBackground } = preferences;
  const clientPath = preferences.antigravityExecutable ?? client.executable;

  useEffect(() => () => {
    document.documentElement.style.removeProperty('--preview-transparency');
    windowAction('window-end-preview');
  }, []);

  return (
    <article className="preferences-page">
      <button className="back-link" disabled={!!busy} onClick={back}>
        <i aria-hidden="true" />
        返回工作台
      </button>
      <h1>设置</h1>

      <section className="preference-section">
        <h2>客户端与启动</h2>
        <div className="preference-options">
          <div className="preference-row client-location">
            <span>Antigravity 客户端路径</span>
            <div className="client-actions">
              {preferences.antigravityExecutable && (
                <button disabled={!!busy} onClick={() => changeClient('reset-antigravity-path')}>恢复自动检测</button>
              )}
              <button disabled={!!busy} onClick={() => changeClient('pick-antigravity-path')}>选择文件</button>
            </div>
            {clientPath && <p className="path" title={clientPath}>{clientPath}</p>}
            {(client.error || !clientPath) && (
              <p className="preference-note">{client.error || '未自动检测到 Antigravity.exe。'}</p>
            )}
          </div>
          <label className="preference-row">
            <span>开机自启动 SnowHalo</span>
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
            <span>SnowHalo 数据与日志目录</span>
            <div className="client-actions">
              <button disabled={!!busy} onClick={openDataDir}>打开目录</button>
            </div>
          </div>
        </div>
      </section>

      <section className="preference-section">
        <h2>外观材质</h2>
        <div className="preference-options">
          <div className="preference-row">
            <span>自定义背景图片</span>
            <div className="client-actions">
              {customBackground && (
                <button type="button" disabled={!!busy} onClick={() => changeBackground('reset-background')}>恢复默认</button>
              )}
              <button type="button" disabled={!!busy} onClick={() => changeBackground('pick-background')}>选择图片</button>
            </div>
          </div>
          <label className="preference-row">
            <span>Acrylic 半透明背景</span>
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
          {!available && <p className="preference-note">当前 Windows 设置不支持 Acrylic 透明效果。</p>}
        </div>
      </section>

      <section className="preference-section">
        <h2>关于</h2>
        <div className="preference-options">
          <div className="preference-row">
            <span>SnowHalo v{app.version} · C++20 启动器/注入引擎 + .NET 9 WebView2</span>
          </div>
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
      <span>背景透明度</span>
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
