import { useEffect, useRef, useState } from 'react';
import { ActionButton } from './common/ActionButton';
import { LineInput } from './common/LineInput';
import { PageHero } from './common/PageHero';
import { StatusPill } from './common/StatusPill';

interface Props {
  logs: string[];
  busy: string | null;
  onRefresh(): Promise<void>;
  onClear(): Promise<void>;
}

const LEVELS = ['ALL', 'INFO', 'WARN', 'ERROR', 'DEBUG'] as const;

export function LogsPage({ logs, busy, onRefresh, onClear }: Props) {
  const [levelFilter, setLevelFilter] = useState<(typeof LEVELS)[number]>('ALL');
  const [keyword, setKeyword] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void onRefresh();
  }, []);

  const filtered = logs.filter((line) => {
    if (levelFilter !== 'ALL' && !line.includes(`[${levelFilter}]`)) return false;
    if (keyword && !line.toLowerCase().includes(keyword.toLowerCase())) return false;
    return true;
  });

  return (
    <div className="logs-page">
      <div className="logs-head">
        <PageHero
          title="日志"
          meta={
            <>
              <StatusPill tone={logs.length > 0 ? 'live' : 'idle'} label={`共 ${logs.length} 条`} />
              {(levelFilter !== 'ALL' || keyword) && <span className="muted-note">已筛选 {filtered.length} 条</span>}
            </>
          }
          actions={
            <>
              <ActionButton
                size="small"
                onClick={() => {
                  if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
                }}
              >
                滚到底部
              </ActionButton>
              <ActionButton size="small" disabled={!!busy} onClick={() => void onRefresh()}>
                刷新
              </ActionButton>
              <ActionButton variant="danger" size="small" disabled={!!busy} onClick={() => void onClear()}>
                清空
              </ActionButton>
            </>
          }
        />

        <div className="tab-toolbar">
          <div className="filter-pills" role="group" aria-label="日志级别">
            {LEVELS.map((lvl) => (
              <button
                key={lvl}
                type="button"
                className={`button small ${levelFilter === lvl ? 'is-active' : ''}`}
                onClick={() => setLevelFilter(lvl)}
              >
                {lvl === 'ALL' ? '全部' : lvl}
              </button>
            ))}
          </div>
          <LineInput
            style={{ maxWidth: 320 }}
            placeholder="搜索关键字…"
            value={keyword}
            onChange={(e) => setKeyword(e.currentTarget.value)}
          />
        </div>
      </div>

      <div className="log-box is-full" ref={boxRef}>
        {filtered.length > 0 ? filtered.join('\n') : '暂无符合条件的日志'}
      </div>
    </div>
  );
}
