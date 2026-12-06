// The one object (a Durable Object) that counts the site's calls to Auckland Transport, day by day in Auckland time,
// and tells the maintainer on Telegram when the last seven days pass half the weekly quota, or when AT turns the
// site's calls away. It keeps only the seven daily totals and when it last spoke; nothing about the people using it.

import { lastWeek, refusalText, warnStep, warnText, weekTotal, type Refusal } from './quota';

export interface UsageReport {
  calls: number;
  refusal?: Refusal | null;
}

/** The parts of a Durable Object's storage used here. */
export interface UsageStorage {
  get(key: string): Promise<unknown>;
  get(keys: string[]): Promise<Map<string, unknown>>;
  put(key: string, value: unknown): Promise<void>;
  delete(keys: string[]): Promise<number>;
  list(options: { prefix: string }): Promise<Map<string, unknown>>;
}

interface UsageEnv {
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
}

const HOUR = 3_600_000;

export class Usage {
  /** The daily totals of the last seven days, by Auckland date, once read from storage. */
  private days: Record<string, number> | null = null;

  constructor(
    private readonly state: { storage: UsageStorage },
    private readonly env: UsageEnv,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const report = (await request.json().catch(() => null)) as UsageReport | null;
    if (!report || typeof report.calls !== 'number') return new Response('bad request', { status: 400 });
    const week = await this.add(report);
    // Seen only while someone runs `wrangler tail`; the worker keeps no logs.
    console.log('AT calls', report.calls, 'last 7 days', week);
    return new Response(JSON.stringify({ week }), { headers: { 'content-type': 'application/json' } });
  }

  /** Adds a worker's calls to today's total, says what needs saying, and gives the last seven days' total. */
  async add(report: UsageReport, now = Date.now()): Promise<number> {
    const storage = this.state.storage;
    const dates = lastWeek(now);
    if (!this.days) {
      this.days = {};
      for (const [k, v] of await storage.get(dates.map((d) => 'd:' + d))) this.days[k.slice(2)] = Number(v) || 0;
    }
    const calls = Math.max(0, Math.floor(report.calls));
    if (calls) {
      const today = dates[0];
      const newDay = !(today in this.days);
      this.days[today] = (this.days[today] ?? 0) + calls;
      await storage.put('d:' + today, this.days[today]);
      if (newDay) await this.prune(dates);
    }
    const week = weekTotal(this.days, dates);
    const step = warnStep(week, (await storage.get('warned')) === true);
    if (step === 'warn' && (await this.tell(warnText(week)))) await storage.put('warned', true);
    if (step === 'rearm') await storage.put('warned', false);
    // Too many at once passes by itself; a used-up week or a refused key is said once in six hours.
    const r = report.refusal;
    if (r && r.kind !== 'rate' && now - (Number(await storage.get('refusedAt')) || 0) > 6 * HOUR && (await this.tell(refusalText(r)))) {
      await storage.put('refusedAt', now);
    }
    return week;
  }

  /** Forgets the days before the last seven. */
  private async prune(dates: string[]): Promise<void> {
    const keep = new Set(dates.map((d) => 'd:' + d));
    const old = [...(await this.state.storage.list({ prefix: 'd:' })).keys()].filter((k) => !keep.has(k));
    if (old.length) await this.state.storage.delete(old);
    for (const d of Object.keys(this.days ?? {})) if (!dates.includes(d)) delete this.days?.[d];
  }

  /** A message to the maintainer; false when it could not go (no bot set up, or Telegram did not take it). */
  private async tell(text: string): Promise<boolean> {
    const token = this.env.TELEGRAM_BOT_TOKEN;
    const chat = this.env.TELEGRAM_CHAT_ID;
    if (!token || !chat) {
      console.log('no Telegram bot set up; not sent:', text);
      return false;
    }
    try {
      const res = await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text }),
        signal: AbortSignal.timeout(10_000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}
