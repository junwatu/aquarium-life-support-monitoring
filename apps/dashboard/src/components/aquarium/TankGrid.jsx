import { cn } from '@/lib/utils';
import { METRIC_META, ZONES, fmtMetric, metricTone } from '@/lib/aquarium';

const toneText = { ok: 'text-ok', warn: 'text-warn', late: 'text-late', muted: 'text-muted-foreground' };
const stateDot = { on: 'bg-ok', off: 'bg-muted-foreground/40', fault: 'bg-late animate-pulse' };
const TILE_METRICS = ['temperature', 'ph', 'oxygen', 'ammonia'];

function TankTile({ tank, profile, selected, onSelect }) {
  const unacked = tank.alerts.filter(a => !a.acknowledged).length;
  return (
    <button
      type="button"
      onClick={() => onSelect(tank.id)}
      aria-pressed={selected}
      className={cn(
        'animate-tile-in flex flex-col gap-2 rounded-lg border bg-card p-3 text-left transition-colors hover:border-primary/50',
        selected && 'border-primary ring-2 ring-primary/30',
        tank.status === 'alert' && 'border-late/60 bg-late-soft',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-sm font-semibold">{tank.id}</span>
        <span className="flex gap-1" aria-label="Equipment">
          {tank.equipment.map(e => <span key={e.id} title={`${e.kind}: ${e.state}`} className={cn('size-2 rounded-full', stateDot[e.state])} />)}
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-x-2 gap-y-1">
        {TILE_METRICS.map(m => (
          <div key={m} className="min-w-0">
            <dt className="text-[10px] leading-none text-muted-foreground">{METRIC_META[m].label}</dt>
            <dd className={cn('font-mono text-xs font-semibold tabular-nums', toneText[metricTone(profile, m, tank.reading?.[m])])}>{fmtMetric(m, tank.reading?.[m], false)}</dd>
          </div>
        ))}
      </dl>
      <div className="flex min-h-5 flex-wrap gap-1 text-[11px] font-semibold">
        {tank.status === 'offline' && <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">No data</span>}
        {tank.alerts.length > 0 && (
          <span className={cn('rounded px-1.5 py-0.5', unacked ? 'bg-late text-destructive-foreground' : 'bg-late-soft text-late')}>
            {tank.alerts.length} alert{tank.alerts.length > 1 ? 's' : ''}{unacked ? '' : ' · ack'}
          </span>
        )}
        {tank.status === 'ok' && <span className="rounded bg-ok-soft px-1.5 py-0.5 text-ok">Stable</span>}
      </div>
    </button>
  );
}

export function TankGrid({ tanks, profiles, selectedId, onSelect }) {
  return (
    <section aria-label="Tanks" className="scroll-thin flex min-h-0 flex-col gap-3 overflow-auto rounded-lg border bg-card p-3">
      {ZONES.map(zone => {
        const list = tanks.filter(t => t.zone === zone);
        if (!list.length) return null;
        return (
          <div key={zone}>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{zone}</h2>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {list.map(t => <TankTile key={t.id} tank={t} profile={profiles?.[t.profileId]} selected={t.id === selectedId} onSelect={onSelect} />)}
            </div>
          </div>
        );
      })}
      {!tanks.length && <p className="p-6 text-center text-sm text-muted-foreground">Waiting for facility data…</p>}
    </section>
  );
}
