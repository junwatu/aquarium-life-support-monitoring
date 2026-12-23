import { cn } from '@/lib/utils';

const toneText = { ok: 'text-ok', warn: 'text-warn', late: 'text-late', muted: '' };

function Stat({ label, value, tone = 'muted' }) {
  return (
    <div className="flex items-baseline gap-2 px-4 py-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={cn('font-mono text-sm font-semibold tabular-nums', toneText[tone])}>{value}</span>
    </div>
  );
}

// One compact summary row: everything here comes from /api/facility stats.
export function KpiStrip({ facility }) {
  const s = facility?.stats;
  const dash = '—';
  return (
    <section aria-label="Facility summary" className="flex flex-wrap divide-x rounded-lg border bg-card">
      <Stat label="Reporting" value={s ? `${s.reporting}/${s.tanks}` : dash} tone={s && s.reporting < s.tanks ? 'warn' : 'muted'} />
      <Stat label="Tanks in alert" value={s ? s.tanksInAlert : dash} tone={s?.tanksInAlert ? 'late' : 'ok'} />
      <Stat label="Active alerts" value={s ? s.activeAlerts : dash} tone={s?.activeAlerts ? 'late' : 'muted'} />
      <Stat label="Unacknowledged" value={s ? s.unacknowledged : dash} tone={s?.unacknowledged ? 'warn' : 'muted'} />
      <Stat label="Equipment faults" value={s ? s.equipmentFaults : dash} tone={s?.equipmentFaults ? 'late' : 'muted'} />
      <Stat label="Switched off" value={s ? s.equipmentOff : dash} tone={s?.equipmentOff ? 'warn' : 'muted'} />
    </section>
  );
}
