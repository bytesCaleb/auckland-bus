// What is kept at the top of the home page (收藏): a stop, or one line at a stop, its number and where it goes.

export interface Fav {
  code: string;
  /** The stop's name when it was kept, for the home page before the stop list is in. */
  name: string;
  route?: string;
  dest?: string;
  color?: string | null;
}

export const MAX_FAVS = 8;

export function sameFav(a: Fav, b: Fav): boolean {
  return a.code === b.code && (a.route ?? '') === (b.route ?? '') && (a.dest ?? '') === (b.dest ?? '');
}

/** Keeps one, or lets it go when it is kept already: the list it makes, and what happened. */
export function toggleFav(list: Fav[], f: Fav): { list: Fav[]; did: 'added' | 'removed' | 'full' } {
  if (list.some((x) => sameFav(x, f))) return { list: list.filter((x) => !sameFav(x, f)), did: 'removed' };
  if (list.length >= MAX_FAVS) return { list, did: 'full' };
  return { list: [...list, f], did: 'added' };
}

/** The list as stored on the phone, leaving out anything that is not a favourite and any second copy. */
export function parseFavs(v: unknown): Fav[] {
  const out: Fav[] = [];
  if (!Array.isArray(v)) return out;
  for (const x of v as Array<Record<string, unknown>>) {
    if (!x || typeof x.code !== 'string' || !/^\d{1,6}$/.test(x.code) || typeof x.name !== 'string') continue;
    const f: Fav = { code: x.code, name: x.name };
    if (typeof x.route === 'string' && x.route && typeof x.dest === 'string') {
      f.route = x.route;
      f.dest = x.dest;
      f.color = typeof x.color === 'string' ? x.color : null;
    }
    if (!out.some((y) => sameFav(y, f)) && out.length < MAX_FAVS) out.push(f);
  }
  return out;
}

/**
 * The line at a stop that a kept one stands for: the same number and destination, or when the destination's words
 * have changed since, the stop's only line with that number.
 */
export function favLine<L extends { route: string; dest: string }>(f: Fav, lines: L[]): L | undefined {
  const same = lines.filter((l) => l.route === f.route);
  return same.find((l) => l.dest === f.dest) ?? (same.length === 1 ? same[0] : undefined);
}
