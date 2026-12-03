// Auckland time for GTFS: service dates, and times that may run past 24:00.

const parts = new Intl.DateTimeFormat('en-NZ', {
  timeZone: 'Pacific/Auckland',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export interface Local {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

export function local(ms: number): Local {
  const p: Record<string, number> = {};
  for (const x of parts.formatToParts(new Date(ms))) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return { y: p.year, m: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}

export function ymd(t: Local): string {
  return t.y + '-' + String(t.m).padStart(2, '0') + '-' + String(t.d).padStart(2, '0');
}

function offset(ms: number): number {
  const t = local(ms);
  return Date.UTC(t.y, t.m - 1, t.d, t.h, t.mi, t.s) - Math.floor(ms / 1000) * 1000;
}

/** The instant of a GTFS time on a service date. GTFS counts from noon minus 12 hours, which keeps DST days right. */
export function serviceTime(date: string, hms: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const noonAsUtc = Date.UTC(y, m - 1, d, 12);
  const noon = noonAsUtc - offset(noonAsUtc - 12 * 3_600_000);
  const [h, mi, s] = hms.split(':').map(Number);
  return noon - 12 * 3_600_000 + ((h * 60 + mi) * 60 + (s || 0)) * 1000;
}
