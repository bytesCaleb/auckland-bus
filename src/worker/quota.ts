// Auckland Transport's weekly quota: what AT means when it turns a call away, the week the calls are counted in, and
// what the maintainer is told. The counting itself is done by the Usage object (usage.ts).

import { local } from './time';

/** Calls a week on AT's Public Transport Dev product. */
export const WEEKLY = 35_000;
/** Past this share of the week the maintainer hears about it once; under the lower one the warning is armed again. */
export const WARN = 0.5;
export const REARM = 0.4;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface Refusal {
  /** quota: the week's calls are used up; rate: too many at once; key: the key itself is not accepted. */
  kind: 'quota' | 'rate' | 'key';
  /** When to ask AT again. */
  until: number;
}

/**
 * AT's gateway turning a call away: 403 "Out of call volume quota. Quota will be replenished in 2.10:31:59." once the
 * week's calls are used up, 429 "Rate limit is exceeded. Try again in 12 seconds." when they come too fast, and 401 or
 * another 403 for a key it does not accept. Null for any other answer.
 */
export function refusal(status: number, body: string, now: number): Refusal | null {
  if (status === 429) {
    const s = /try again in (\d+) seconds?/i.exec(body);
    return { kind: /quota/i.test(body) ? 'quota' : 'rate', until: now + held(replenish(body) ?? (s ? Number(s[1]) * SECOND : MINUTE)) };
  }
  if (status === 403 && /quota/i.test(body)) return { kind: 'quota', until: now + held(replenish(body) ?? 15 * MINUTE) };
  if (status === 401 || status === 403) return { kind: 'key', until: now + 30 * MINUTE };
  return null;
}

/** "replenished in 2.10:31:59" (days.hours:minutes:seconds, the days left out when none). */
function replenish(body: string): number | null {
  const m = /replenished in (?:(\d+)\.)?(\d{1,2}):(\d{2}):(\d{2})/i.exec(body);
  if (!m) return null;
  return Number(m[1] ?? 0) * DAY + Number(m[2]) * HOUR + Number(m[3]) * MINUTE + Number(m[4]) * SECOND;
}

/** Between ten seconds and the length of a week and a day, whatever the answer said. */
function held(ms: number): number {
  return Math.min(Math.max(ms, 10 * SECOND), 8 * DAY);
}

/** The seven Auckland dates ending with today's, newest first, counted by the calendar so a DST day is not skipped. */
export function lastWeek(now: number): string[] {
  const t = local(now);
  return Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(t.y, t.m - 1, t.d - i)).toISOString().slice(0, 10));
}

export function weekTotal(days: Record<string, number>, dates: string[]): number {
  return dates.reduce((sum, d) => sum + (days[d] ?? 0), 0);
}

/** Whether the week's total calls for the warning now, or lets it be armed again. */
export function warnStep(total: number, warned: boolean): 'warn' | 'rearm' | null {
  if (!warned && total >= WEEKLY * WARN) return 'warn';
  if (warned && total < WEEKLY * REARM) return 'rearm';
  return null;
}

/** The maintainer's messages, in Chinese. */
export function warnText(total: number): string {
  return (
    '奥克兰公交：最近 7 天向 AT 取数据约 ' + total.toLocaleString('en-NZ') + ' 次，已经过了每周额度 ' + WEEKLY.toLocaleString('en-NZ') +
    ' 次的一半。可以到 AT 后台的 Reports 看实际用量。'
  );
}

export function refusalText(r: Refusal): string {
  const t = local(r.until);
  const when = t.m + ' 月 ' + t.d + ' 日 ' + String(t.h).padStart(2, '0') + ':' + String(t.mi).padStart(2, '0');
  if (r.kind === 'key') return '奥克兰公交：AT 不接受网站的密钥了，实时数据已暂停，' + when + ' 再试。请到 AT 后台看看订阅和密钥。';
  return '奥克兰公交：AT 这周的数据额度用完了，网站已暂停实时数据，只按时刻表显示。AT 说 ' + when + ' 恢复，到时网站会自动再试。';
}
