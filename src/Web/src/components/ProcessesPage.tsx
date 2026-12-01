import type { Running } from '../model';
import { ActionButton } from './common/ActionButton';
import { PageHero } from './common/PageHero';
import { ProcessList } from './overview/ProcessList';

interface Props {
  running: Running;
  busy: string | null;
  onRefresh(): void;
}

export function ProcessesPage({ running, busy, onRefresh }: Props) {
  return (
    <div className="page-wrap">
      <PageHero
        title="进程"
        actions={
          <ActionButton size="small" disabled={!!busy} loading={busy === 'refresh'} onClick={onRefresh}>
            刷新进程树
          </ActionButton>
        }
      />

      <ProcessList processes={running.processes} />
    </div>
  );
}
