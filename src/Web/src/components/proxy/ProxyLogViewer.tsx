import { useState } from 'react';
import { ActionButton } from '../common/ActionButton';
import { LineInput } from '../common/LineInput';
import { SectionBlock } from '../common/SectionBlock';

interface Props {
  logs: string[];
  busy: string | null;
  onRefresh(): void;
  onClear(): void;
}

export function ProxyLogViewer({ logs, busy, onRefresh, onClear }: Props) {
  const [levelFilter, setLevelFilter] = useState('ALL');
  const [keyword, setKeyword] = useState('');

  const filtered = logs.filter((line) => {
    if (levelFilter !== 'ALL' && !line.includes(`[${levelFilter}]`)) return false;
    if (keyword && !line.toLowerCase().includes(keyword.toLowerCase())) return false;
    return true;
  });

  return (
    <SectionBlock title="日志">
      <div className="log-toolbar">
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flex: 1, minWidth: 220 }}>
          <select style={{ width: 92, marginTop: 0 }} value={levelFilter} onChange={(e) => setLevelFilter(e.currentTarget.value)}>
            <option value="ALL">全部</option>
            <option value="INFO">INFO</option>
            <option value="WARN">WARN</option>
            <option value="ERROR">ERROR</option>
            <option value="DEBUG">DEBUG</option>
          </select>
          <LineInput
            style={{ maxWidth: 240 }}
            placeholder="过滤…"
            value={keyword}
            onChange={(e) => setKeyword(e.currentTarget.value)}
          />
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          <ActionButton size="small" disabled={!!busy} onClick={onRefresh}>刷新</ActionButton>
          <ActionButton variant="danger" size="small" disabled={!!busy} onClick={onClear}>清空</ActionButton>
        </div>
      </div>

      <div className="log-box">
        {filtered.length > 0 ? filtered.join('\n') : '暂无日志'}
      </div>
    </SectionBlock>
  );
}
