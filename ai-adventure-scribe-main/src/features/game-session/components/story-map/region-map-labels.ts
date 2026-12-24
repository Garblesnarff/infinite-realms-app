import { FULL_VIEW, MAP_H, MAP_W, type ViewBox } from './region-map-view';

import type { StoryMapPlaceView, StoryMapView } from './useStoryMap';

/** Zones are drawn this far (0..1 of the map) beyond their places. */
const ZONE_PAD = 0.07;
/** Label sizes in screen pixels (#2136). The layout turns them into map units with `unit`. */
export const PLACE_FONT = 12;
export const ZONE_FONT = 12;

/** Half the width of the square round a pin that no label may enter, in screen pixels. */
const PIN_CLEAR = 8;

export interface ZoneRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The box a zone covers in map space, from the places it holds (including unknown ones). */
export function zoneRect(bounds: {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}): ZoneRect {
  return {
    x: (bounds.minX - ZONE_PAD) * MAP_W,
    y: (bounds.minY - ZONE_PAD) * MAP_H,
    w: (bounds.maxX - bounds.minX + ZONE_PAD * 2) * MAP_W,
    h: (bounds.maxY - bounds.minY + ZONE_PAD * 2) * MAP_H,
  };
}

/** The part of a zone box that lies inside the map. */
export function clampRect(rect: ZoneRect): ZoneRect {
  const x1 = Math.max(0, rect.x);
  const y1 = Math.max(0, rect.y);
  const x2 = Math.min(MAP_W, rect.x + rect.w);
  const y2 = Math.min(MAP_H, rect.y + rect.h);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export type TextAnchor = 'start' | 'middle' | 'end';

/**
 * One text label: where its baseline starts and how it hangs from that point. `hidden` is set
 * when no candidate spot inside the map is free of route lines and other labels; the map then
 * draws nothing for it. The name stays in the place list and on the pin's accessible name.
 */
export interface MapLabel {
  x: number;
  y: number;
  anchor: TextAnchor;
  text: string;
  /** The text as it is drawn: one line, or two when a long name has no room in one. */
  lines: string[];
  hidden: boolean;
}

/** The space from one line's baseline to the next, in font sizes. */
export const LINE_HEIGHT = 1.05;

/** A name in `count` lines, the longest as short as its words allow; null with too few words. */
export function wrapLines(text: string, count: number): string[] | null {
  const words = text.split(' ');
  if (words.length < count) return null;
  if (count === 1) return [text];
  let best: string[] | null = null;
  for (let i = 1; i <= words.length - count + 1; i += 1) {
    const rest = wrapLines(words.slice(i).join(' '), count - 1);
    if (!rest) continue;
    const lines = [words.slice(0, i).join(' '), ...rest];
    if (!best || Math.max(...lines.map((l) => l.length)) < Math.max(...best.map((l) => l.length))) {
      best = lines;
    }
  }
  return best;
}

export interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * Advance widths of Cinzel 400 in em, measured in Chromium (rounded up). A name is never wider
 * than the sum of its letters: the font only kerns letters closer.
 */
const ADVANCES: ReadonlyArray<readonly [number, string]> = [
  [0.17, "'"],
  [0.18, '.:'],
  [0.19, ','],
  [0.2, '’'],
  [0.25, ' '],
  [0.31, 'j'],
  [0.33, 'J'],
  [0.34, '()Ii'],
  [0.35, '1'],
  [0.38, '-'],
  [0.47, 's'],
  [0.48, 'S'],
  [0.5, '5'],
  [0.51, '37'],
  [0.53, 'f'],
  [0.54, 'l'],
  [0.55, 'Fe'],
  [0.56, '2689p'],
  [0.57, 'Lb'],
  [0.58, 'EPt'],
  [0.59, '4B'],
  [0.6, '0'],
  [0.61, 'z'],
  [0.62, 'T'],
  [0.63, 'krx'],
  [0.64, 'y'],
  [0.65, '&'],
  [0.66, 'KZ'],
  [0.67, 'XYav'],
  [0.68, 'R'],
  [0.7, 'u'],
  [0.71, 'c'],
  [0.72, 'A'],
  [0.74, 'V'],
  [0.75, 'gh'],
  [0.76, 'Cd'],
  [0.78, 'noq'],
  [0.79, 'U'],
  [0.8, 'G'],
  [0.81, 'D'],
  [0.82, 'H'],
  [0.84, 'OQ'],
  [0.85, 'N'],
  [0.88, 'm'],
  [0.9, 'w'],
  [0.94, 'M'],
  [0.99, 'W'],
];
const ADVANCE = new Map(ADVANCES.flatMap(([em, letters]) => [...letters].map((c) => [c, em])));
/** The widest letter, for one the table does not hold. */
const WIDEST = 0.99;

/** A line's width in em. An accent does not change the width of its letter. */
export function textWidth(line: string): number {
  return [...line.normalize('NFD').replace(/\p{M}/gu, '')].reduce(
    (sum, letter) => sum + (ADVANCE.get(letter) ?? WIDEST),
    0,
  );
}

/** A label's box in map units: the measured width, 0.8 em above the baseline and 0.2 em below. */
function textBox(label: MapLabel, fontSize: number): Box {
  const w = Math.max(...label.lines.map(textWidth)) * fontSize;
  const x1 =
    label.anchor === 'start' ? label.x : label.anchor === 'end' ? label.x - w : label.x - w / 2;
  const last = label.y + (label.lines.length - 1) * fontSize * LINE_HEIGHT;
  return { x1, y1: label.y - fontSize * 0.8, x2: x1 + w, y2: last + fontSize * 0.2 };
}

const overlaps = (a: Box, b: Box): boolean =>
  a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;

const contains = (outer: Box, inner: Box): boolean =>
  inner.x1 >= outer.x1 && inner.y1 >= outer.y1 && inner.x2 <= outer.x2 && inner.y2 <= outer.y2;

function crosses(a: Segment, b: Segment): boolean {
  const side = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number =>
    Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  const d1 = side(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1);
  const d2 = side(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2);
  const d3 = side(b.x1, b.y1, b.x2, b.y2, a.x1, a.y1);
  const d4 = side(b.x1, b.y1, b.x2, b.y2, a.x2, a.y2);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** True when a route line passes through the box, by an end inside it or a crossing edge. */
export function routeHits(box: Box, routes: Segment[]): boolean {
  const edges: Segment[] = [
    { x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y1 },
    { x1: box.x2, y1: box.y1, x2: box.x2, y2: box.y2 },
    { x1: box.x2, y1: box.y2, x2: box.x1, y2: box.y2 },
    { x1: box.x1, y1: box.y2, x2: box.x1, y2: box.y1 },
  ];
  return routes.some(
    (route) =>
      (route.x1 >= box.x1 && route.x1 <= box.x2 && route.y1 >= box.y1 && route.y1 <= box.y2) ||
      (route.x2 >= box.x1 && route.x2 <= box.x2 && route.y2 >= box.y1 && route.y2 <= box.y2) ||
      edges.some((edge) => crosses(route, edge)),
  );
}

/** True when the box lies inside the whole map (every zoom shows a part of it). */
export function insideMap(box: Box): boolean {
  return box.x1 >= 0 && box.y1 >= 0 && box.x2 <= MAP_W && box.y2 <= MAP_H;
}

/**
 * The first candidate inside the map that covers no earlier label or pin and crosses no route
 * line. A label that the edge of the opening view would cut is not a candidate either (#2136).
 * With `mayCross` a name with no spot clear of the lines takes one a line runs under: a known
 * place keeps its name (#2136). With `keep` the name must be inside the opening view, on a spot
 * that `keep` accepts. When none qualifies the label is hidden.
 */
function pick(
  candidates: Spot[],
  text: string,
  fontSize: number,
  routes: Segment[],
  placed: Box[],
  home: Box,
  mayCross: boolean,
  pin?: Pins,
  keep?: (box: Box) => boolean,
): MapLabel {
  // Every spot on one line first. More lines grow downward, so a spot above its pin moves up.
  const options = [1, 2, 3, 4].flatMap((count) => {
    const lines = wrapLines(text, count);
    if (!lines) return [];
    return candidates.map((c) => ({
      x: c.x,
      y: c.above ? c.y - (count - 1) * fontSize * LINE_HEIGHT : c.y,
      anchor: c.anchor,
      text,
      lines,
      hidden: false,
    }));
  });
  const free = (option: MapLabel): boolean => {
    const box = textBox(option, fontSize);
    // A place the opening view shows has its name there too; otherwise a name may be outside
    // the view, but never cut by it.
    const inView = keep !== undefined || (pin ? contains(home, pin.own) : false);
    return (
      insideMap(box) &&
      (contains(home, box) || (!inView && !overlaps(home, box))) &&
      (!pin || readsAs(pin, box, fontSize / PLACE_FONT)) &&
      (!keep || keep(box)) &&
      !placed.some((other) => overlaps(box, other))
    );
  };
  const lines = (option: MapLabel): number => {
    const box = textBox(option, fontSize);
    return routes.filter((route) => routeHits(box, [route])).length;
  };
  // A spot that the edge of the opening view would cut may slide inside it, but not off its pin.
  const slid = options.flatMap((option) => {
    const box = textBox(option, fontSize);
    const dx = Math.max(home.x1 - box.x1, 0) || Math.min(home.x2 - box.x2, 0);
    return dx !== 0 && Math.abs(dx) < (box.x2 - box.x1) / 2
      ? [{ ...option, x: option.x + dx }]
      : [];
  });
  options.push(...slid);
  let clear = options.find((option) => free(option) && lines(option) === 0);
  if (!clear && mayCross) {
    // The fewest lines under the name; among equals, the spot nearest the pin (listed first).
    clear = options.filter(free).sort((a, b) => lines(a) - lines(b))[0];
  }
  if (!clear) return { ...options[0], hidden: true };
  placed.push(textBox(clear, fontSize));
  return clear;
}

/** The pin a name belongs to, and every other pin. */
interface Pins {
  own: Box;
  others: Box[];
}

const centreGap = (pin: Box, box: Box): number => {
  const x = (pin.x1 + pin.x2) / 2;
  const y = (pin.y1 + pin.y2) / 2;
  return Math.hypot(Math.max(box.x1 - x, 0, x - box.x2), Math.max(box.y1 - y, 0, y - box.y2));
};

/** A name this close to its pin's centre, in screen pixels, reads as that pin's name. */
const BESIDE = 16;

/** A name farther out must be nearer its own pin than any other, or it reads as another's. */
function readsAs({ own, others }: Pins, box: Box, unit: number): boolean {
  const gap = centreGap(own, box);
  return gap <= BESIDE * unit || others.every((other) => centreGap(other, box) > gap);
}

type Spot = Pick<MapLabel, 'x' | 'y' | 'anchor'> & { above?: boolean };

function placeCandidates(place: StoryMapPlaceView, unit: number): Spot[] {
  const at = (dx: number, dy: number, anchor: TextAnchor): Spot => ({
    x: place.x * MAP_W + dx * unit,
    y: place.y * MAP_H + dy * unit,
    anchor,
    above: dy < 0,
  });
  // Below and above the pin first; then beside it, level, lower and higher, so a pin on an
  // edge still has a spot inside the map. All clear the 12 px "you are here" ring.
  return [
    at(0, 23, 'middle'),
    at(0, -16, 'middle'),
    at(14, 4, 'start'),
    at(-14, 4, 'end'),
    at(14, 15, 'start'),
    at(-14, 15, 'end'),
    at(14, -6, 'start'),
    at(-14, -6, 'end'),
    at(6, 23, 'start'),
    at(-6, 23, 'end'),
    at(-10, 23, 'start'),
    at(10, 23, 'end'),
    at(6, -16, 'start'),
    at(-6, -16, 'end'),
    // Farther out, for a cluster of places that leaves no room beside the pin (#2136).
    at(0, 36, 'middle'),
    at(0, -30, 'middle'),
    at(26, 4, 'start'),
    at(-26, 4, 'end'),
    at(12, 34, 'start'),
    at(-12, 34, 'end'),
    at(12, -26, 'start'),
    at(-12, -26, 'end'),
    at(0, 50, 'middle'),
    at(0, -44, 'middle'),
    at(38, 4, 'start'),
    at(-38, 4, 'end'),
    at(20, 46, 'start'),
    at(-20, 46, 'end'),
    at(20, -38, 'start'),
    at(-20, -38, 'end'),
  ];
}

function zoneCandidates(rect: ZoneRect, known: boolean, unit: number): Spot[] {
  const left = rect.x + 8 * unit;
  const right = rect.x + rect.w - 8 * unit;
  const top = rect.y + 14 * unit;
  const bottom = rect.y + rect.h - 6 * unit;
  const corners: Spot[] = [
    { x: left, y: top, anchor: 'start' },
    { x: left, y: bottom, anchor: 'start' },
    { x: right, y: top, anchor: 'end' },
    { x: right, y: bottom, anchor: 'end' },
    { x: rect.x + rect.w / 2, y: top, anchor: 'middle' },
    { x: rect.x + rect.w / 2, y: bottom, anchor: 'middle' },
    // Just outside the area, when its places and routes leave no room inside.
    { x: left, y: rect.y - 4 * unit, anchor: 'start' },
    { x: right, y: rect.y - 4 * unit, anchor: 'end' },
    { x: left, y: rect.y + rect.h + 12 * unit, anchor: 'start' },
    { x: right, y: rect.y + rect.h + 12 * unit, anchor: 'end' },
  ];
  const centre: Spot = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, anchor: 'middle' };
  return known ? corners : [centre, ...corners];
}

/** How far past its area a zone's name may go to stay in the view, in screen pixels (#2137). */
const ZONE_REACH = 56;

/**
 * #2137: spots on and round the part of a zone that the opening view shows, for a zone whose
 * corners have no room. The nearest to the area come first.
 */
function nearCandidates(shown: ZoneRect, unit: number): Spot[] {
  const step = 8 * unit;
  const reach = ZONE_REACH * unit;
  const spots: Array<Spot & { gap: number }> = [];
  for (let y = shown.y - reach; y <= shown.y + shown.h + reach; y += step) {
    for (let x = shown.x - reach; x <= shown.x + shown.w + reach; x += step) {
      const gap = Math.hypot(
        Math.max(shown.x - x, 0, x - shown.x - shown.w),
        Math.max(shown.y - y, 0, y - shown.y - shown.h),
      );
      spots.push({ x, y, anchor: 'start', gap }, { x, y, anchor: 'end', gap });
    }
  }
  return spots.sort((a, b) => a.gap - b.gap);
}

const gapBetween = (area: ZoneRect, box: Box): number =>
  Math.hypot(
    Math.max(area.x - box.x2, 0, box.x1 - area.x - area.w),
    Math.max(area.y - box.y2, 0, box.y1 - area.y - area.h),
  );

/** #2137: a zone name off its area must be nearer it than any other drawn area. */
function readsAsArea(own: ZoneRect, others: ZoneRect[], unit: number): (box: Box) => boolean {
  return (box) => {
    const gap = gapBetween(own, box);
    return gap <= BESIDE * unit || others.every((other) => gapBetween(other, box) > gap);
  };
}

/** Layouts tried from each starting order. A map that is zoomed or panned lays out again. */
const MAX_TRIES = 3;

export interface MapLabels {
  zones: Map<string, MapLabel>;
  places: Map<string, MapLabel>;
}

/**
 * Where each zone and place label goes, keeping route lines off labels where there is room
 * (#1742). The name of the current place goes first, then the other labelled places, then the
 * zones (#2136: a place's name outranks a zone's), each avoiding the labels placed before it.
 * No label covers a pin.
 *
 * `unit` is the number of map units in one screen pixel, so a label is 12 px at every frame
 * width and zoom (#2136). `home` is the view the map opens with.
 */
export function layoutMapLabels(
  view: StoryMapView,
  isLabelled: (place: StoryMapPlaceView) => boolean,
  { unit = 1, home = FULL_VIEW }: { unit?: number; home?: ViewBox } = {},
): MapLabels {
  const routes: Segment[] = view.routes.map((route) => ({
    x1: route.from.x * MAP_W,
    y1: route.from.y * MAP_H,
    x2: route.to.x * MAP_W,
    y2: route.to.y * MAP_H,
  }));
  const homeBox: Box = { x1: home.x, y1: home.y, x2: home.x + home.w, y2: home.y + home.h };
  const pins: Box[] = view.places.map((place) => ({
    x1: place.x * MAP_W - PIN_CLEAR * unit,
    y1: place.y * MAP_H - PIN_CLEAR * unit,
    x2: place.x * MAP_W + PIN_CLEAR * unit,
    y2: place.y * MAP_H + PIN_CLEAR * unit,
  }));
  let placed: Box[] = [];
  const spot = (
    candidates: Spot[],
    text: string,
    font: number,
    mayCross: boolean,
    pin?: Pins,
    keep?: (box: Box) => boolean,
  ): MapLabel => pick(candidates, text, font * unit, routes, placed, homeBox, mayCross, pin, keep);
  const pinsOf = (place: StoryMapPlaceView): Pins => {
    const own = pins[view.places.indexOf(place)];
    return { own, others: pins.filter((other) => other !== own) };
  };
  const labelled = [
    ...view.places.filter((place) => place.isCurrent && isLabelled(place)),
    ...view.places.filter((place) => !place.isCurrent && isLabelled(place)),
  ];
  const layout = (order: StoryMapPlaceView[], reserved: Box[]): Map<string, MapLabel> => {
    placed = [...pins, ...reserved];
    return new Map(
      order.map((place) => [
        place.key,
        spot(placeCandidates(place, unit), place.name, PLACE_FONT, true, pinsOf(place)),
      ]),
    );
  };
  // #2136: names placed early can take the only spot of a later one. A name left without a spot
  // goes first in the next try, from two starting orders; the try with the fewest hidden wins.
  type Places = { places: Map<string, MapLabel>; placed: Box[]; hidden: number };
  const placePass = (reserved: Box[]): Places => {
    let best: Places | null = null;
    const longestFirst = [...labelled].sort((a, b) => textWidth(b.name) - textWidth(a.name));
    for (let order of [labelled, longestFirst]) {
      for (let attempt = 0; attempt < MAX_TRIES && best?.hidden !== 0; attempt += 1) {
        const places = layout(order, reserved);
        const hidden = order.filter((place) => places.get(place.key)!.hidden);
        if (!best || hidden.length < best.hidden) best = { places, placed, hidden: hidden.length };
        order = [...hidden, ...order.filter((place) => !hidden.includes(place))];
      }
    }
    return best!;
  };
  // #2137: a known zone with a place in the opening view has its name there too.
  const shownZone = (zone: StoryMapView['zones'][number]): boolean =>
    view.places.some((place, i) => place.zoneKey === zone.key && contains(homeBox, pins[i]));
  const zoneSpot = (zone: StoryMapView['zones'][number]): MapLabel | null => {
    if (!zone.bounds) return null;
    const known = zone.places.length > 0;
    const keep = shownZone(zone);
    // A zone box can run past the map edge; its label is placed inside the part that shows.
    const rect = clampRect(zoneRect(zone.bounds));
    let candidates = zoneCandidates(rect, known, unit);
    if (keep) {
      const x = Math.max(rect.x, homeBox.x1);
      const y = Math.max(rect.y, homeBox.y1);
      const shown = {
        x,
        y,
        w: Math.min(rect.x + rect.w, homeBox.x2) - x,
        h: Math.min(rect.y + rect.h, homeBox.y2) - y,
      };
      candidates = [
        ...candidates,
        ...zoneCandidates(shown, known, unit),
        ...nearCandidates(shown, unit),
      ];
    }
    const others = view.zones.flatMap((other) =>
      other !== zone && other.bounds && other.places.length > 0
        ? [clampRect(zoneRect(other.bounds))]
        : [],
    );
    const reads = keep ? readsAsArea(rect, others, unit) : undefined;
    return spot(candidates, zone.name, ZONE_FONT, keep, undefined, reads);
  };
  const zoneOrder = [...view.zones].sort((a, b) => Number(shownZone(b)) - Number(shownZone(a)));
  // The zones over the spots the places left; `first` are already placed, under `taken`.
  const zonePass = (taken: Box[], first = new Map<string, MapLabel>()) => {
    placed = [...taken];
    const zones = new Map(first);
    for (const zone of zoneOrder) {
      const label = zones.has(zone.key) ? null : zoneSpot(zone);
      if (label) zones.set(zone.key, label);
    }
    const missing = zoneOrder.filter((zone) => shownZone(zone) && zones.get(zone.key)!.hidden);
    return { zones, missing };
  };
  const first = placePass([]);
  let places = first.places;
  const { missing, ...taken } = zonePass(first.placed);
  let { zones } = taken;
  // #2137: a place name can take the only spot of a zone's name. That zone then goes first, and
  // the try counts only when no place loses its name.
  if (missing.length > 0) {
    // `pick` adds each label's box to `placed`, so the places below keep off these.
    placed = [...pins];
    const early = new Map(missing.map((zone) => [zone.key, zoneSpot(zone)!]));
    const again = placePass(placed.slice(pins.length));
    if (again.hidden <= first.hidden) {
      const retry = zonePass(again.placed, early);
      if (retry.missing.length < missing.length) {
        places = again.places;
        zones = retry.zones;
      }
    }
  }
  return { zones, places };
}

/** Exported for tests: the box a label covers, in map units. */
export function labelBox(label: MapLabel, fontSize: number): Box {
  return textBox(label, fontSize);
}
