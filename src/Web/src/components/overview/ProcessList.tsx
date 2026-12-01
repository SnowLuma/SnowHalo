import type { ProcessSnapshot } from '../../model';
import { SectionBlock } from '../common/SectionBlock';
import { StatusPill } from '../common/StatusPill';

interface Props {
  processes: ProcessSnapshot[];
}

export function ProcessList({ processes }: Props) {
  return (
    <SectionBlock title={`进程${processes.length > 0 ? ` (${processes.length})` : ''}`}>
      {processes.length === 0 ? (
        <div className="field-row">
          <span className="field-label">状态</span>
          <span className="muted-note">未运行</span>
        </div>
      ) : (
        <div className="process-grid">
          {processes.map((p) => (
            <div className="process-item" key={p.pid}>
              <div className="process-item-meta">
                <span className="field-label mono">{p.name}</span>
                <span className="mono muted-note">PID {p.pid}</span>
              </div>
              <StatusPill tone={p.injected ? 'live' : 'warn'} label={p.injected ? '已注入' : '未注入'} />
            </div>
          ))}
        </div>
      )}
    </SectionBlock>
  );
}
