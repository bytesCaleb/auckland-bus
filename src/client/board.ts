// A stop's board as people read it: one row per line with its next departures, where a stop's buses mostly go, and
// the notices' titles and kinds said the same way each time.

import { list, t } from './i18n';

/** What a departure needs to be put in a line. */
export interface Dep {
  route: string;
  dest: string;
  via: string | null;
  at: number;
  cancelled: boolean;
}

export interface Line<T extends Dep> {
  key: string;
  route: string;
  dest: string;
  via: string | null;
  /** Its departures in time order; the row shows the first. */
  deps: T[];
}

/** What a notice needs to be named. */
export interface NoticeText {
  effect: string;
  en: { title: string };
  zh: { title: string } | null;
  lines?: Array<{ route: string; type: number }>;
}

/** Where a vehicle goes and the way it takes: train signs say "Swanson via City Centre" in one. */
export function sign(dest: string, via: string | null): { dest: string; via: string | null } {
  const m = /^(.+?)\s+via\s+(.+)$/i.exec(dest.trim());
  return m ? { dest: m[1], via: via ?? m[2] } : { dest, via };
}

/** Departures as one line per route and destination, the line whose next departure comes first first. */
export function byLine<T extends Dep>(list: T[]): Array<Line<T>> {
  const lines = new Map<string, Line<T>>();
  for (const d of [...list].sort((a, b) => a.at - b.at)) {
    const s = sign(d.dest, d.via);
    const key = d.route + '|' + s.dest;
    const line = lines.get(key);
    if (line) line.deps.push(d);
    else lines.set(key, { key, route: d.route, dest: s.dest, via: s.via, deps: [d] });
  }
  return [...lines.values()];
}

/** The departure after the first that is still running: the one shown small under it. */
export function following<T extends Dep>(line: Line<T>): T | null {
  return line.deps.slice(1).find((d) => !d.cancelled) ?? null;
}

/** Where a stop's departures mostly go, the sooner of two as common; empty when none is running. */
export function heading(list: Dep[]): string {
  const count = new Map<string, number>();
  for (const d of [...list].sort((a, b) => a.at - b.at)) {
    if (d.cancelled) continue;
    const dest = sign(d.dest, d.via).dest;
    count.set(dest, (count.get(dest) ?? 0) + 1);
  }
  let best = '';
  let most = 0;
  count.forEach((n, dest) => {
    if (n > most) {
      best = dest;
      most = n;
    }
  });
  return best;
}

/** The kinds of notice AT names at the start of its English titles, each with one Chinese label. */
const KINDS: Array<[RegExp, string]> = [
  [/^stops? skipped\b/i, '跳过站点'],
  [/^stations? closed\b/i, '车站关闭'],
  [/^(?:permanent )?(?:bus )?stops? clos(?:ed|ure)\b/i, '站点关闭'],
  [/^(?:bus )?stops? (?:moved|relocated)\b/i, '站点迁移'],
  [/^detours?\b/i, '绕行'],
  [/^night works\b/i, '夜间施工'],
  [/\bdelays?\b/i, '延误'],
];

/** Labels DeepL has given the same kinds in other words. */
const SAME: Record<string, string> = {
  跳过的站点: '跳过站点',
  站点跳过: '跳过站点',
  车站封闭: '车站关闭',
  站点封闭: '站点关闭',
  车站迁移: '站点迁移',
  站点搬迁: '站点迁移',
  改道: '绕行',
  绕道: '绕行',
};

/** For a notice whose title names no kind. */
const BY_EFFECT: Record<string, string> = {
  NO_SERVICE: '停运',
  REDUCED_SERVICE: '班次减少',
  SIGNIFICANT_DELAYS: '延误',
  DETOUR: '绕行',
  ADDITIONAL_SERVICE: '加开班次',
  MODIFIED_SERVICE: '服务调整',
  STOP_MOVED: '站点迁移',
  ACCESSIBILITY_ISSUE: '无障碍设施',
};

const SEP = /\s*(?:：|:|—+|\s[–-]\s)\s*/;
const DASH = /\s*(?:—+|\s[–-]\s)\s*/g;
const LABEL = /^[\u3400-\u9fff]{2,10}$/;

function kindIn(en: string): string {
  return KINDS.find((k) => k[0].test(en))?.[1] ?? '';
}

/** What kind of notice it is in a word or two (站点迁移, 绕行, 延误), from AT's English title or else its effect. */
export function noticeKind(n: NoticeText): string {
  return t(kindIn(n.en.title) || BY_EFFECT[n.effect] || '通知');
}

/** A Chinese title said one way: one label for each kind, a colon after it, and " · " where DeepL put dashes. */
export function tidyTitle(zh: string, en = ''): string {
  const title = zh.trim();
  const m = SEP.exec(title);
  const head = m ? title.slice(0, m.index) : '';
  if (!m || !LABEL.test(head)) return title.replace(DASH, ' · ');
  const label = kindIn(en.split(SEP)[0] ?? '') || SAME[head] || head;
  return label + '：' + title.slice(m.index + m[0].length).replace(DASH, ' · ');
}

/** The kinds of notice naming each line, for the tag on that line's row: at most two, the first notice first. */
export function lineTags(notices: NoticeText[]): Map<string, string> {
  const kinds = new Map<string, string[]>();
  for (const n of notices) {
    const kind = noticeKind(n);
    for (const l of n.lines ?? []) {
      const list = kinds.get(l.route) ?? [];
      if (!list.includes(kind)) list.push(kind);
      kinds.set(l.route, list);
    }
  }
  return new Map([...kinds].map((e): [string, string] => [e[0], list(e[1].slice(0, 2))]));
}

/** A notice in a few words for the line under a stop's name: "35、351 路站点迁移", or its kind alone. */
export function gist(n: NoticeText): string {
  const kind = noticeKind(n);
  const lines = n.lines ?? [];
  if (!lines.length || lines.length > 2 || lines.some((l) => l.type !== lines[0].type)) return kind;
  const routes = list(lines.map((l) => l.route));
  return t(lines[0].type === 2 ? '{lines} 线{kind}' : lines[0].type === 4 ? '{lines} 渡轮{kind}' : '{lines} 路{kind}', { lines: routes, kind });
}
