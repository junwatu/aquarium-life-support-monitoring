import { BellOff, Power, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  EQUIPMENT_LABEL, MAINTENANCE, MAINTENANCE_LABEL, METRICS, METRIC_META,
  fmtAgo, fmtMetric, fmtRange, metricTone, range,
} from '@/lib/aquarium';

const toneText = { ok: 'text-ok', warn: 'text-warn', late: 'text-late', muted: 'text-muted-foreground' };
const toneBorder = { ok: 'border-border', warn: 'border-warn/50', late: 'border-late/60 bg-late-soft', muted: 'border-border' };

// One metric over the last hour, with the tank's safe range as a shaded band.
function MetricChart({ points, metric, profile }) {
  if (points.length < 2) return <p className="py-6 text-center text-xs text-muted-foreground">Not enough readings yet. Start the simulator to stream telemetry.</p>;
  const W = 320, H = 96, pad = 4;
  const [low, high] = range(profile, metric);
  const values = points.map(p => p[metric]);
  const bounds = [low, high].filter(v => v !== null);
  let lo = Math.min(...values, ...bounds);
  let hi = Math.max(...values, ...bounds);
  const span = hi - lo || Math.abs(hi) || 1;
  lo -= span * 0.15;
  hi += span * 0.15;
  const t0 = new Date(points[0].timestamp).getTime();
  const t1 = new Date(points.at(-1).timestamp).getTime();
  const x = t => pad + ((new Date(t).getTime() - t0) / Math.max(1, t1 - t0)) * (W - 2 * pad);
  const y = v => H - pad - ((v - lo) / (hi - lo)) * (H - 2 * pad);
  const bandTop = y(high ?? hi);
  const bandBottom = y(low ?? lo);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.timestamp).toFixed(1)},${y(p[metric]).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-24 w-full" role="img" aria-label={`${METRIC_META[metric].long} over the last hour`}>
      <rect x={pad} width={W - 2 * pad} y={bandTop} height={Math.max(0, bandBottom - bandTop)} className="fill-ok-soft" />
      <path d={line} fill="none" className="stroke-primary" strokeWidth="1.75" strokeLinejoin="round" />
    </svg>
  );
}

export function TankDetail({ tank, profile, telemetry, now, onAck, onEquipment, onMaintenance, busyKeys }) {
  const [metric, setMetric] = useState('temperature');
  if (!tank) {
    return <section className="grid place-items-center rounded-lg border bg-card p-6 text-sm text-muted-foreground">Select a tank.</section>;
  }
  const history = telemetry?.tankId === tank.id ? telemetry : null;
  const summary = history?.summary?.[metric];
  return (
    <section aria-label={`Tank ${tank.id}`} className="scroll-thin flex min-h-0 flex-col gap-3 overflow-auto rounded-lg border bg-card p-3">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="font-mono text-base font-semibold">{tank.id} <span className="font-sans text-sm font-normal text-muted-foreground">· {tank.name} · {profile?.name} profile</span></h2>
          <p className="text-xs text-muted-foreground">{tank.lastSeen ? `Last reading ${fmtAgo(tank.lastSeen, now)}` : 'No readings yet'}</p>
        </div>
      </header>

      <div className="grid grid-cols-5 gap-1.5" role="tablist" aria-label="Metric">
        {METRICS.map(m => {
          const tone = metricTone(profile, m, tank.reading?.[m]);
          return (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={metric === m}
              onClick={() => setMetric(m)}
              className={cn('rounded-md border px-2 py-1.5 text-left transition-colors hover:bg-muted/50', toneBorder[tone], metric === m && 'ring-2 ring-primary/40')}
            >
              <span className="block text-[10px] text-muted-foreground">{METRIC_META[m].label}</span>
              <span className={cn('block font-mono text-sm font-semibold tabular-nums', toneText[tone])}>{fmtMetric(m, tank.reading?.[m], false)}</span>
              <span className="block text-[10px] text-muted-foreground">{fmtRange(profile, m)}</span>
            </button>
          );
        })}
      </div>

      <div>
        <MetricChart points={history?.points ?? []} metric={metric} profile={profile} />
        {summary && (
          <p className="text-right text-[11px] text-muted-foreground">
            {METRIC_META[metric].long}, last hour: min {fmtMetric(metric, summary.min)} · avg {fmtMetric(metric, summary.avg)} · max {fmtMetric(metric, summary.max)}
          </p>
        )}
      </div>

      {tank.alerts.length > 0 && (
        <div>
          <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Active alerts</h3>
          <ul className="divide-y rounded-md border border-late/40">
            {tank.alerts.map(a => (
              <li key={a.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="font-medium">{METRIC_META[a.metric].long}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {fmtMetric(a.metric, a.value)} at open · limit {fmtMetric(a.metric, a.threshold)} · {fmtAgo(a.openedAt, now)}
                </span>
                {a.acknowledged
                  ? <span className="text-xs font-semibold text-muted-foreground">Acknowledged</span>
                  : (
                    <Button size="sm" variant="outline" disabled={busyKeys.has(`ack:${a.id}`)} onClick={() => onAck(a)}>
                      <BellOff /> Ack
                    </Button>
                  )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Equipment</h3>
        <ul className="divide-y rounded-md border">
          {tank.equipment.map(e => {
            const next = e.state === 'on' ? 'off' : 'on';
            return (
              <li key={e.id} className="flex items-center gap-3 px-3 py-2">
                <span className={cn('size-2.5 rounded-full', e.state === 'on' ? 'bg-ok' : e.state === 'fault' ? 'animate-pulse bg-late' : 'bg-muted-foreground/40')} aria-hidden />
                <span className="flex-1 text-sm">{EQUIPMENT_LABEL[e.kind]}</span>
                <span className={cn('text-xs font-semibold uppercase', e.state === 'fault' ? 'text-late' : 'text-muted-foreground')}>{e.state}</span>
                <Button
                  size="sm"
                  variant={e.state === 'fault' ? 'default' : 'outline'}
                  disabled={busyKeys.has(`equipment:${e.id}`)}
                  onClick={() => onEquipment(e, next)}
                  aria-label={`${e.state === 'fault' ? 'Reset' : next === 'on' ? 'Turn on' : 'Turn off'} ${EQUIPMENT_LABEL[e.kind]}`}
                >
                  {e.state === 'fault' ? <><RotateCcw /> Reset</> : <><Power /> {next === 'on' ? 'Turn on' : 'Turn off'}</>}
                </Button>
              </li>
            );
          })}
        </ul>
      </div>

      <div>
        <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Maintenance</h3>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          {MAINTENANCE.map(m => (
            <Button key={m.kind} size="sm" variant="secondary" disabled={busyKeys.has(`maintenance:${tank.id}:${m.kind}`)} onClick={() => onMaintenance(tank, m.kind)}>
              {m.label}
            </Button>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-muted-foreground">
          {tank.lastMaintenance ? `Last: ${MAINTENANCE_LABEL[tank.lastMaintenance.kind]} ${fmtAgo(tank.lastMaintenance.timestamp, now)}` : 'No maintenance logged yet.'}
        </p>
      </div>
    </section>
  );
}
