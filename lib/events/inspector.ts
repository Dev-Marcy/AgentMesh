import type { CoordinationEvent } from "@/lib/types";

/**
 * Pure helpers behind the coordination event inspector. Keeping filtering,
 * selection, deep-link and windowing logic here lets the UI stay small and
 * lets the behavior be tested without a DOM.
 */

export const ALL_FILTER = "all";
export const DEFAULT_WINDOW_SIZE = 100;
export const EVENT_HASH_PREFIX = "#event-";

export type Facet = "layer" | "agent" | "type";

export type EventFilters = {
  layer: string;
  agent: string;
  type: string;
};

export const DEFAULT_FILTERS: EventFilters = {
  layer: ALL_FILTER,
  agent: ALL_FILTER,
  type: ALL_FILTER,
};

export type FacetOption = {
  value: string;
  label: string;
  count: number;
};

export function eventAgents(event: CoordinationEvent): string[] {
  const agents = new Set<string>();
  if (event.fromAgent) agents.add(event.fromAgent);
  if (event.toAgent) agents.add(event.toAgent);
  return [...agents];
}

export function matchesFilters(
  event: CoordinationEvent,
  filters: EventFilters,
  skip?: Facet
): boolean {
  if (skip !== "layer" && filters.layer !== ALL_FILTER && event.layer !== filters.layer) {
    return false;
  }
  if (skip !== "type" && filters.type !== ALL_FILTER && event.type !== filters.type) {
    return false;
  }
  if (
    skip !== "agent" &&
    filters.agent !== ALL_FILTER &&
    !eventAgents(event).includes(filters.agent)
  ) {
    return false;
  }
  return true;
}

export function filterEvents(
  events: CoordinationEvent[],
  filters: EventFilters
): CoordinationEvent[] {
  return events.filter((event) => matchesFilters(event, filters));
}

function facetValues(event: CoordinationEvent, facet: Facet): string[] {
  if (facet === "layer") return [event.layer];
  if (facet === "type") return [event.type];
  return eventAgents(event);
}

/**
 * Counts for one facet, computed against the other active facets so the numbers
 * describe what selecting each value would show.
 */
export function facetOptions(
  events: CoordinationEvent[],
  filters: EventFilters,
  facet: Facet
): FacetOption[] {
  const counts = new Map<string, number>();
  for (const event of events) {
    if (!matchesFilters(event, filters, facet)) continue;
    for (const value of facetValues(event, facet)) {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([value, count]) => ({ value, label: value, count }));
}

/** Events matching the other facets; the count shown for the "All" option. */
export function facetTotal(
  events: CoordinationEvent[],
  filters: EventFilters,
  facet: Facet
): number {
  return events.reduce(
    (total, event) => (matchesFilters(event, filters, facet) ? total + 1 : total),
    0
  );
}

/**
 * Prepends the "All" option and keeps the currently selected value listed even
 * when the other facets leave it at zero matches.
 */
export function ensureOption(
  options: FacetOption[],
  value: string,
  allLabel = "All",
  allCount = 0
): FacetOption[] {
  const withAll: FacetOption[] = [
    { value: ALL_FILTER, label: allLabel, count: allCount },
    ...options.filter((option) => option.value !== ALL_FILTER),
  ];
  if (value === ALL_FILTER || withAll.some((option) => option.value === value)) {
    return withAll;
  }
  return [...withAll, { value, label: value, count: 0 }];
}

/** Appends unseen events, preserving the existing order and reference. */
export function mergeEvents(
  current: CoordinationEvent[],
  incoming: CoordinationEvent[]
): CoordinationEvent[] {
  const known = new Set(current.map((event) => event.id));
  const additions: CoordinationEvent[] = [];
  for (const event of incoming) {
    if (known.has(event.id)) continue;
    known.add(event.id);
    additions.push(event);
  }
  return additions.length === 0 ? current : [...current, ...additions];
}

export function findEventById(
  events: CoordinationEvent[],
  id: string
): CoordinationEvent | null {
  return events.find((event) => event.id === id) ?? null;
}

export type SelectionResult = {
  selected: CoordinationEvent | null;
  notice: string | null;
};

/** Resolves a selected id, explaining when it no longer exists. */
export function resolveSelection(
  events: CoordinationEvent[],
  selectedId: string | null
): SelectionResult {
  if (!selectedId) return { selected: null, notice: null };
  const selected = findEventById(events, selectedId);
  if (!selected) {
    return {
      selected: null,
      notice: "The selected event is no longer part of this run.",
    };
  }
  return { selected, notice: null };
}

export function buildEventHash(id: string): string {
  return `${EVENT_HASH_PREFIX}${encodeURIComponent(id)}`;
}

export function parseEventHash(hash: string): string | null {
  if (!hash.startsWith(EVENT_HASH_PREFIX)) return null;
  const raw = hash.slice(EVENT_HASH_PREFIX.length);
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Builds an absolute in-page link for a single event. */
export function buildEventLink(path: string, id: string): string {
  const base = path.split("#")[0] || "";
  return `${base}${buildEventHash(id)}`;
}

export type DeepLinkResult = {
  id: string | null;
  selected: CoordinationEvent | null;
  notice: string | null;
};

/** Resolves a `#event-<id>` deep link against the current event list. */
export function resolveDeepLink(
  events: CoordinationEvent[],
  hash: string
): DeepLinkResult {
  const id = parseEventHash(hash);
  if (!id) return { id: null, selected: null, notice: null };
  const selected = findEventById(events, id);
  if (!selected) {
    return {
      id,
      selected: null,
      notice: "The linked event is not part of this run.",
    };
  }
  return { id, selected, notice: null };
}

export type NavigationDirection = "next" | "previous" | "first" | "last";

/** Resolves the id to focus for an arrow/Home/End key press. */
export function nextEventId(
  visible: CoordinationEvent[],
  currentId: string | null,
  direction: NavigationDirection
): string | null {
  if (visible.length === 0) return null;
  if (direction === "first") return visible[0].id;
  if (direction === "last") return visible[visible.length - 1].id;

  const index = currentId
    ? visible.findIndex((event) => event.id === currentId)
    : -1;

  if (direction === "next") {
    if (index < 0) return visible[0].id;
    return visible[Math.min(index + 1, visible.length - 1)].id;
  }

  if (index < 0) return visible[visible.length - 1].id;
  return visible[Math.max(index - 1, 0)].id;
}

export type EventWindow = {
  visible: CoordinationEvent[];
  start: number;
  hiddenCount: number;
  newerCount: number;
  total: number;
};

/**
 * Bounds how many events render. When `pinnedStart` is set the window stays
 * anchored so incoming events do not move the scroll position; new events are
 * reported through `newerCount` instead of being appended to the DOM.
 */
export function windowEvents(
  events: CoordinationEvent[],
  size: number = DEFAULT_WINDOW_SIZE,
  pinnedStart: number | null = null
): EventWindow {
  const limit = Math.max(1, Math.floor(size));
  const total = events.length;
  if (total === 0) {
    return { visible: [], start: 0, hiddenCount: 0, newerCount: 0, total: 0 };
  }

  const followStart = Math.max(0, total - limit);
  let start = followStart;
  if (pinnedStart !== null && Number.isFinite(pinnedStart)) {
    start = Math.min(Math.max(0, Math.floor(pinnedStart)), followStart);
  }
  const end = Math.min(total, start + limit);

  return {
    visible: events.slice(start, end),
    start,
    hiddenCount: start,
    newerCount: total - end,
    total,
  };
}
