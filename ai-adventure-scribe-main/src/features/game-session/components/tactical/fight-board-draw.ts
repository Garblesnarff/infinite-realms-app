/** Cell under a pointer, using the same frame the canvas draws. */
export function cellAtPoint(
  rect: { left: number; top: number; width: number; height: number },
  map: { width: number; height: number },
  view: { x: number; y: number; zoom: number },
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  const frame = gridFrame(rect, map, view);
  if (frame.size <= 0) return null;
  const x = Math.floor((clientX - rect.left - frame.x) / frame.size);
  const y = Math.floor((clientY - rect.top - frame.y) / frame.size);
  return x >= 0 && y >= 0 && x < map.width && y < map.height ? { x, y } : null;
}

/** Where the square-cell grid sits in the canvas. Pan is view.x / view.y on top of centering. */
export function gridFrame(
  rect: { width: number; height: number },
  map: { width: number; height: number },
  view: { x: number; y: number; zoom: number },
): { x: number; y: number; size: number } {
  const size = Math.min(rect.width / map.width, rect.height / map.height) * view.zoom;
  return {
    size,
    x: (rect.width - map.width * size) / 2 + view.x,
    y: (rect.height - map.height * size) / 2 + view.y,
  };
}

const ARTICLES = new Set(['a', 'an', 'the']);

/**
 * Token letters. Skip a leading article. A trailing number becomes that
 * number after the first letter (The Gaunt Figure 1 → G1). Otherwise up to
 * two initials, or two letters of a single word. A duplicate gets a suffix.
 */
export function fightTokenLabel(name: string, taken: ReadonlySet<string>): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  while (words.length > 1 && ARTICLES.has(words[0].toLowerCase().replace(/[^a-z]/g, ''))) {
    words.shift();
  }
  const last = words[words.length - 1] ?? '';
  const number = /^(\d+)$/.exec(last);
  let label: string;
  if (number && words.length > 1) {
    const stem = words[0].replace(/[^A-Za-z]/g, '');
    label = `${(stem[0] ?? 'X').toUpperCase()}${number[1]}`;
  } else if (words.length >= 2) {
    label = words
      .slice(0, 2)
      .map((word) => (word.replace(/[^A-Za-z]/g, '')[0] ?? '').toUpperCase())
      .join('');
  } else {
    const letters = (words[0] ?? name).replace(/[^A-Za-z]/g, '');
    label = (letters.slice(0, 2) || 'X').toUpperCase();
  }
  if (!taken.has(label)) return label;
  const numbered = /^([A-Za-z]+)(\d+)$/.exec(label);
  if (numbered) {
    let next = Number(numbered[2]) + 1;
    while (taken.has(`${numbered[1]}${next}`)) next += 1;
    return `${numbered[1]}${next}`;
  }
  let suffix = 2;
  while (taken.has(`${label}${suffix}`)) suffix += 1;
  return `${label}${suffix}`;
}

export function fightTokenLabels(names: string[]): string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    const label = fightTokenLabel(name, taken);
    taken.add(label);
    return label;
  });
}
