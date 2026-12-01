import { useEffect, useState } from 'react';
import icon from '../../../../assets/brand/icon-mark.svg';
import { subscribe, windowAction } from '../bridge';

export function TitleBar({ settingsOpen, disabled, settings }: { settingsOpen: boolean; disabled: boolean; settings(): void }) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const unsubscribe = subscribe((event) => {
      if (event.type === 'window-state') setMaximized(event.maximized);
    });
    windowAction('window-ready');
    return unsubscribe;
  }, []);

  const controls = [
    ['minimize', 'minimize', '最小化'],
    ['toggle-maximize', 'maximize' + (maximized ? ' is-maximized' : ''), maximized ? '还原' : '最大化'],
    ['close', 'close', '关闭']
  ];

  return (
    <header className="topbar">
      <div className="brand">
        <img className="brand-icon" src={icon} width="22" height="22" alt="" />
        <span>SnowHalo</span>
      </div>
      <button id="app-settings" className="settings-link" type="button" aria-pressed={settingsOpen} disabled={disabled} onClick={settings}>
        <span aria-hidden="true">&#xE713;</span>设置
      </button>
      <div className="window-controls" role="group" aria-label="窗口控制">
        {controls.map(([action, style, title]) => (
          <button
            className={'caption-button caption-' + style}
            id={'window-' + action}
            key={action}
            type="button"
            aria-label={title}
            title={title}
            onClick={() => windowAction('window-' + action)}
          >
            <span aria-hidden="true" />
          </button>
        ))}
      </div>
    </header>
  );
}
