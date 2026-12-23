import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { EQUIPMENT_LABEL, EVENT_LABEL, MAINTENANCE_LABEL, METRIC_META, fmtAgo } from '@/lib/aquarium';

const tone = {
  alert_open: 'bg-late text-destructive-foreground',
  alert_close: 'bg-ok-soft text-ok',
  alert_ack: 'bg-muted text-muted-foreground',
  equipment: 'bg-info-soft text-info',
  maintenance: 'bg-primary-soft text-primary',
};

function describe(e) {
  if (e.type.startsWith('alert_')) {
    const label = METRIC_META[e.subject]?.long ?? e.subject;
    return e.type === 'alert_ack' ? label : `${label} ${e.detail}`;
  }
  if (e.type === 'equipment') {
    const kind = e.subject.split('-')[1];
    return `${EQUIPMENT_LABEL[kind] ?? e.subject} → ${e.detail}`;
  }
  if (e.type === 'maintenance') return [MAINTENANCE_LABEL[e.subject] ?? e.subject, e.detail].filter(Boolean).join(' · ');
  return e.detail;
}

export function EventFeed({ events, now, onSelect, open, onToggle }) {
  const latest = events[0];
  return (
    <section aria-label="Recent events" className="flex min-h-0 flex-col rounded-lg border bg-card">
      <h2>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls="recent-events-list"
          className={cn('flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted/40', open && 'border-b')}
        >
          <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', !open && '-rotate-90')} />
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Recent events</span>
          {/* Collapsed: keep the newest event in sight so nothing goes unnoticed. */}
          {!open && latest && (
            <span className="flex min-w-0 flex-1 items-center gap-2 text-xs">
              <span className={cn('shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold', tone[latest.type] ?? 'bg-muted')}>{EVENT_LABEL[latest.type] ?? latest.type}</span>
              <span className="font-mono font-semibold">{latest.tankId}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{describe(latest)}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">{fmtAgo(latest.timestamp, now)}</span>
            </span>
          )}
          {open && <span className="ml-auto text-[11px] text-muted-foreground">{events.length}</span>}
        </button>
      </h2>
      <ul id="recent-events-list" hidden={!open} className="scroll-thin min-h-0 flex-1 divide-y overflow-auto">
        {events.map(e => (
          <li key={e.id}>
            <button type="button" onClick={() => onSelect(e.tankId)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-muted/50">
              <span className={cn('w-24 shrink-0 rounded px-1.5 py-0.5 text-center text-[11px] font-semibold', tone[e.type] ?? 'bg-muted')}>{EVENT_LABEL[e.type] ?? e.type}</span>
              <span className="font-mono font-semibold">{e.tankId}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{describe(e)}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">{fmtAgo(e.timestamp, now)}</span>
            </button>
          </li>
        ))}
        {!events.length && <li className="p-6 text-center text-xs text-muted-foreground">No events yet.</li>}
      </ul>
    </section>
  );
}
