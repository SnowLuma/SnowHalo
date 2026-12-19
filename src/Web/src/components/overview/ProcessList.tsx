import { useState, type CSSProperties } from 'react';
import type { ProcessSnapshot } from '../../model';
import { SectionBlock } from '../common/SectionBlock';
import { StatusPill } from '../common/StatusPill';

interface Props {
  processes: ProcessSnapshot[];
}

export function ProcessList({ processes }: Props) {
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});

  // Hide descendants of collapsed nodes and compute hasChildren in one O(n) pass
  const visible: Array<{ proc: ProcessSnapshot; hasChildren: boolean }> = [];
  let hiddenDepth = Number.POSITIVE_INFINITY;
  for (let i = 0; i < processes.length; i++) {
    const p = processes[i];
    if (p.depth <= hiddenDepth) hiddenDepth = Number.POSITIVE_INFINITY;
    if (p.depth > hiddenDepth) continue;
    visible.push({
      proc: p,
      hasChildren: i + 1 < processes.length && processes[i + 1].depth > p.depth
    });
    if (collapsed[p.pid]) hiddenDepth = p.depth;
  }

  const injectedCount = processes.filter((p) => p.injected).length;

  return (
    <SectionBlock title={`进程树${processes.length > 0 ? ` (${injectedCount}/${processes.length})` : ''}`}>
      {processes.length === 0 ? (
        <div className="field-row">
          <span className="field-label">状态</span>
          <span className="muted-note">未运行</span>
        </div>
      ) : (
        <div className="proc-tree">
          {visible.map(({ proc: p, hasChildren: parentCapable }) => {
            const isCollapsed = !!collapsed[p.pid];
            return (
              <div className="proc-node" key={p.pid} style={{ '--depth': p.depth } as CSSProperties}>
                <div className="proc-node-left">
                  {p.depth > 0 && <span className="proc-branch" aria-hidden="true" />}
                  {parentCapable ? (
                    <button
                      type="button"
                      className="proc-toggle"
                      title={isCollapsed ? '展开子进程' : '折叠子进程'}
                      onClick={() => setCollapsed((prev) => ({ ...prev, [p.pid]: !prev[p.pid] }))}
                    >
                      {isCollapsed ? '▸' : '▾'}
                    </button>
                  ) : (
                    p.depth === 0 && <span className="proc-toggle" aria-hidden="true" />
                  )}
                  <span className="mono">{p.name}</span>
                  <span className="proc-role">{p.role}</span>
                </div>
                <div className="proc-node-right">
                  <span className="mono muted-note">PID {p.pid}</span>
                  <StatusPill tone={p.injected ? 'live' : 'warn'} label={p.injected ? '已注入' : '未注入'} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </SectionBlock>
  );
}
