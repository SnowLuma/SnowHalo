import type { ProcessSnapshot } from '../../model';
import { SectionBlock } from '../common/SectionBlock';
import { StatusPill } from '../common/StatusPill';

interface Props {
  processes: ProcessSnapshot[];
}

export function ProcessList({ processes }: Props) {
  return (
    <SectionBlock title="进程">
      {processes.length === 0 ? (
        <div className="field-row">
          <span className="field-label">状态</span>
          <span className="card-sub">未运行</span>
        </div>
      ) : (
        processes.map((p) => (
          <div className="field-row" key={p.pid}>
            <span className="field-label mono">{p.name}</span>
            <div className="field-control">
              <span className="mono" style={{ fontSize: 12.5, color: 'var(--muted)' }}>PID {p.pid}</span>
              <StatusPill tone={p.injected ? 'live' : 'warn'} label={p.injected ? '已注入' : '未注入'} />
            </div>
          </div>
        ))
      )}
    </SectionBlock>
  );
}
