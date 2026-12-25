"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronUp,
  CircleDot,
  Copy,
  Link2,
  Network,
  Orbit,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn, formatTimestamp, shorten } from "@/lib/utils";
import { redactJson, redactText } from "@/lib/redact";
import {
  DEFAULT_FILTERS,
  DEFAULT_WINDOW_SIZE,
  buildEventHash,
  buildEventLink,
  ensureOption,
  facetOptions,
  facetTotal,
  filterEvents,
  matchesFilters,
  nextEventId,
  resolveDeepLink,
  windowEvents,
  type EventFilters,
  type FacetOption,
  type NavigationDirection,
} from "@/lib/events/inspector";
import type { CoordinationEvent } from "@/lib/types";

const LAYER_META = {
  stellar: { Icon: Orbit, color: "text-stellar", border: "border-stellar/30" },
  gensyn: { Icon: Network, color: "text-gensyn", border: "border-gensyn/30" },
  system: {
    Icon: CircleDot,
    color: "text-foreground-muted",
    border: "border-border",
  },
} as const;

const TYPE_ICON: Partial<
  Record<CoordinationEvent["type"], React.ComponentType<{ className?: string }>>
> = {
  "execution.confirmed": CheckCircle2,
  "task.completed": CheckCircle2,
  "execution.failed": XCircle,
  "audit.recorded": Sparkles,
};

const KEY_DIRECTIONS: Record<string, NavigationDirection> = {
  ArrowDown: "next",
  ArrowUp: "previous",
  Home: "first",
  End: "last",
};

const HASH_CHANGE_EVENT = "agentmesh:hashchange";

type PinnedWindow = {
  start: number;
  layer: string;
  agent: string;
  type: string;
};

function subscribeToHash(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  window.addEventListener(HASH_CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener(HASH_CHANGE_EVENT, onChange);
  };
}

function readHash(): string {
  return window.location.hash;
}

function readServerHash(): string {
  return "";
}

/** Replaces the in-page hash without adding history entries. */
function writeHash(hash: string): void {
  const url = `${window.location.pathname}${window.location.search}${hash}`;
  window.history.replaceState(null, "", url);
  window.dispatchEvent(new Event(HASH_CHANGE_EVENT));
}

function FilterSelect({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: FacetOption[];
  onChange: (value: string) => void;
}) {
  return (
    <label htmlFor={id} className="flex min-w-0 flex-col gap-1">
      <span className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim">
        {label}
      </span>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-md border border-border bg-card px-2 py-1.5 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label} ({option.count})
          </option>
        ))}
      </select>
    </label>
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim">
        {label}
      </dt>
      <dd className="mt-0.5 break-words font-mono text-xs text-foreground">{children}</dd>
    </div>
  );
}

export function CoordinationTimeline({
  events,
  emptyMessage = "Waiting for the orchestrator to dispatch the task…",
}: {
  events: CoordinationEvent[];
  emptyMessage?: string;
}) {
  const [filters, setFilters] = useState<EventFilters>(DEFAULT_FILTERS);
  const [pinned, setPinned] = useState<PinnedWindow | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");

  const panelRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());
  const windowStartRef = useRef(0);

  /* The URL hash is the single source of truth for the selected event, so a
     deep link survives re-renders and incoming events. */
  const hash = useSyncExternalStore(subscribeToHash, readHash, readServerHash);

  const filtered = useMemo(() => filterEvents(events, filters), [events, filters]);

  const pinnedStart =
    pinned &&
    pinned.layer === filters.layer &&
    pinned.agent === filters.agent &&
    pinned.type === filters.type
      ? pinned.start
      : null;

  const eventWindow = useMemo(
    () => windowEvents(filtered, DEFAULT_WINDOW_SIZE, pinnedStart),
    [filtered, pinnedStart]
  );

  useEffect(() => {
    windowStartRef.current = eventWindow.start;
  }, [eventWindow.start]);

  const deepLink = useMemo(() => resolveDeepLink(events, hash), [events, hash]);
  const selected = deepLink.selected;
  const notice = deepLink.notice;
  const selectedHiddenByFilters = Boolean(
    selected && !matchesFilters(selected, filters)
  );

  const layerOptions = useMemo(
    () =>
      ensureOption(
        facetOptions(events, filters, "layer"),
        filters.layer,
        "All layers",
        facetTotal(events, filters, "layer")
      ),
    [events, filters]
  );
  const agentOptions = useMemo(
    () =>
      ensureOption(
        facetOptions(events, filters, "agent"),
        filters.agent,
        "All agents",
        facetTotal(events, filters, "agent")
      ),
    [events, filters]
  );
  const typeOptions = useMemo(
    () =>
      ensureOption(
        facetOptions(events, filters, "type"),
        filters.type,
        "All event types",
        facetTotal(events, filters, "type")
      ),
    [events, filters]
  );

  const selectEvent = useCallback(
    (id: string, options: { focusPanel?: boolean } = {}) => {
      writeHash(buildEventHash(id));
      if (options.focusPanel) {
        requestAnimationFrame(() => panelRef.current?.focus());
      }
    },
    []
  );

  const clearSelection = useCallback(() => {
    writeHash("");
  }, []);

  const pinEarlier = useCallback(() => {
    setPinned((current) => ({
      start: Math.max(0, (current?.start ?? windowStartRef.current) - DEFAULT_WINDOW_SIZE),
      layer: filters.layer,
      agent: filters.agent,
      type: filters.type,
    }));
  }, [filters.layer, filters.agent, filters.type]);

  const jumpToLatest = useCallback(() => {
    setPinned(null);
  }, []);

  /* Pin the window when the reader scrolls away from the newest events so
     incoming events neither move the viewport nor grow the DOM. */
  useEffect(() => {
    const onScroll = () => {
      const distance =
        document.documentElement.scrollHeight - window.scrollY - window.innerHeight;
      if (distance > 240) {
        setPinned((current) =>
          current ?? {
            start: windowStartRef.current,
            layer: filters.layer,
            agent: filters.agent,
            type: filters.type,
          }
        );
      } else if (distance < 80) {
        setPinned(null);
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [filters.layer, filters.agent, filters.type]);

  const activeFilters =
    filters.layer !== "all" || filters.agent !== "all" || filters.type !== "all";

  const copyLink = useCallback(async (id: string) => {
    if (typeof window === "undefined" || !navigator.clipboard) {
      setCopyState("error");
      return;
    }
    const link = `${window.location.origin}${buildEventLink(
      `${window.location.pathname}${window.location.search}`,
      id
    )}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
  }, []);

  useEffect(() => {
    if (copyState === "idle") return;
    const timer = setTimeout(() => setCopyState("idle"), 2500);
    return () => clearTimeout(timer);
  }, [copyState]);

  function handleKeyDown(event: React.KeyboardEvent<HTMLOListElement>) {
    const direction = KEY_DIRECTIONS[event.key];
    if (!direction) return;
    const nextId = nextEventId(eventWindow.visible, selected?.id ?? null, direction);
    if (!nextId) return;
    event.preventDefault();
    selectEvent(nextId);
    itemRefs.current.get(nextId)?.focus();
  }

  if (events.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card-elevated/30 px-6 py-16 text-center">
        <div className="font-mono text-xs text-foreground-dim">{emptyMessage}</div>
        <div className="cursor-blink mt-2 text-foreground-muted" />
      </div>
    );
  }

  return (
    <div>
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <FilterSelect
          id="timeline-layer-filter"
          label="Layer"
          value={filters.layer}
          options={layerOptions}
          onChange={(value) => setFilters((current) => ({ ...current, layer: value }))}
        />
        <FilterSelect
          id="timeline-agent-filter"
          label="Agent"
          value={filters.agent}
          options={agentOptions}
          onChange={(value) => setFilters((current) => ({ ...current, agent: value }))}
        />
        <FilterSelect
          id="timeline-type-filter"
          label="Event type"
          value={filters.type}
          options={typeOptions}
          onChange={(value) => setFilters((current) => ({ ...current, type: value }))}
        />
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="font-mono text-[11px] text-foreground-dim" aria-live="polite">
          Showing {eventWindow.visible.length} of {filtered.length} matching events
          {eventWindow.hiddenCount > 0
            ? ` · ${eventWindow.hiddenCount} older hidden`
            : ""}
        </p>
        {activeFilters && (
          <Button variant="ghost" size="sm" onClick={() => setFilters(DEFAULT_FILTERS)}>
            Clear filters
          </Button>
        )}
      </div>

      {notice && (
        <p
          role="status"
          className="mb-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
        >
          {notice}
        </p>
      )}

      {selected && (
        <div
          ref={panelRef}
          id="event-detail-panel"
          role="region"
          aria-label="Selected event details"
          tabIndex={-1}
          className="mb-4 rounded-xl border border-gensyn/40 bg-card p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gensyn/60"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-foreground">{selected.type}</span>
              <Badge variant={selected.layer === "system" ? "default" : selected.layer}>
                {selected.layer}
              </Badge>
              <span className="font-mono text-[10px] text-foreground-dim">
                {formatTimestamp(selected.timestamp)}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => copyLink(selected.id)}
                aria-label="Copy link to this event"
              >
                <Copy className="h-3.5 w-3.5" aria-hidden />
                <span className="hidden sm:inline">
                  {copyState === "copied" ? "Copied" : "Copy link"}
                </span>
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={clearSelection}
                aria-label="Close selected event"
              >
                <X className="h-4 w-4" aria-hidden />
              </Button>
            </div>
          </div>

          {selectedHiddenByFilters && (
            <p className="mt-2 text-[11px] text-foreground-dim">
              This event is hidden by the current filters.
            </p>
          )}

          <dl className="mt-3 grid gap-3 sm:grid-cols-2">
            <DetailRow label="event id">{selected.id}</DetailRow>
            <DetailRow label="skill">{selected.skill ?? "—"}</DetailRow>
            <DetailRow label="from">{selected.fromAgent ?? "—"}</DetailRow>
            <DetailRow label="to">{selected.toAgent ?? "—"}</DetailRow>
          </dl>

          {selected.payloadPreview && (
            <div className="mt-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim">
                summary
              </div>
              <p className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] text-foreground-muted">
                {redactText(selected.payloadPreview)}
              </p>
            </div>
          )}

          {selected.data && (
            <div className="mt-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim">
                response data (redacted)
              </div>
              <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background/60 p-3 font-mono text-[11px] text-foreground-muted">
                {redactJson(selected.data)}
              </pre>
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <a
              href={buildEventHash(selected.id)}
              className="inline-flex items-center gap-1.5 font-mono text-[11px] text-gensyn hover:underline"
            >
              <Link2 className="h-3 w-3" aria-hidden />
              Permanent link to this event
            </a>
            <span
              role="status"
              aria-live="polite"
              className="font-mono text-[10px] text-foreground-dim"
            >
              {copyState === "copied"
                ? "Link copied to the clipboard."
                : copyState === "error"
                  ? "Copy failed; use the permanent link."
                  : ""}
            </span>
          </div>
        </div>
      )}

      {eventWindow.hiddenCount > 0 && (
        <div className="mb-3">
          <Button variant="subtle" size="sm" onClick={pinEarlier}>
            <ChevronUp className="h-3.5 w-3.5" aria-hidden />
            Show {Math.min(DEFAULT_WINDOW_SIZE, eventWindow.hiddenCount)} earlier events
          </Button>
        </div>
      )}

      <ol
        className="relative space-y-3"
        aria-label="Coordination events"
        onKeyDown={handleKeyDown}
      >
        <span className="absolute left-[19px] top-3 bottom-3 w-px bg-border" aria-hidden />
        {eventWindow.visible.map((event) => {
          const layerMeta = LAYER_META[event.layer];
          const TypeIcon = TYPE_ICON[event.type] ?? layerMeta.Icon;
          const isSelected = event.id === selected?.id;
          return (
            <li
              key={event.id}
              id={`event-${encodeURIComponent(event.id)}`}
              className="relative flex gap-3"
            >
              <div
                className={cn(
                  "relative z-10 mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full border bg-background",
                  layerMeta.border
                )}
              >
                <TypeIcon className={cn("h-4 w-4", layerMeta.color)} />
              </div>
              <div
                className={cn(
                  "flex-1 rounded-lg border bg-card p-3 transition",
                  isSelected ? "border-gensyn/60 ring-1 ring-gensyn/30" : "border-border"
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    ref={(element) => {
                      if (element) itemRefs.current.set(event.id, element);
                      else itemRefs.current.delete(event.id);
                    }}
                    onClick={() => selectEvent(event.id)}
                    aria-pressed={isSelected}
                    aria-controls="event-detail-panel"
                    className="flex-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-foreground">{event.type}</span>
                      <Badge variant={event.layer === "system" ? "default" : event.layer}>
                        {event.layer}
                      </Badge>
                      <span className="font-mono text-[10px] text-foreground-dim">
                        {formatTimestamp(event.timestamp)}
                      </span>
                    </div>
                    {(event.fromAgent || event.toAgent) && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-xs">
                        {event.fromAgent && (
                          <span className="rounded-md bg-card-elevated px-2 py-0.5 text-foreground-muted">
                            {event.fromAgent}
                          </span>
                        )}
                        {event.fromAgent && event.toAgent && (
                          <ArrowRight className="h-3 w-3 text-foreground-dim" />
                        )}
                        {event.toAgent && (
                          <span className="rounded-md bg-card-elevated px-2 py-0.5 text-foreground-muted">
                            {event.toAgent}
                          </span>
                        )}
                        {event.skill && (
                          <span className="ml-1 rounded-md border border-border-strong px-2 py-0.5 text-foreground">
                            {event.skill}()
                          </span>
                        )}
                      </div>
                    )}
                    {event.payloadPreview && (
                      <div className="mt-2 line-clamp-2 font-mono text-[11px] text-foreground-dim">
                        {redactText(event.payloadPreview, 240)}
                      </div>
                    )}
                    {(event.fromPeerId || event.toPeerId) && (
                      <div className="mt-2 flex items-center gap-1.5 font-mono text-[10px] text-foreground-dim">
                        <span>peers:</span>
                        {event.fromPeerId && <span>{shorten(event.fromPeerId, 6, 4)}</span>}
                        {event.toPeerId && <span>→ {shorten(event.toPeerId, 6, 4)}</span>}
                      </div>
                    )}
                  </button>
                  <a
                    href={buildEventHash(event.id)}
                    aria-label={`Link to event ${event.id}`}
                    className="rounded p-1 text-foreground-dim transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
                  >
                    <Link2 className="h-3.5 w-3.5" aria-hidden />
                  </a>
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      {eventWindow.newerCount > 0 && (
        <div className="mt-3 flex justify-center">
          <Button variant="subtle" size="sm" onClick={jumpToLatest}>
            {eventWindow.newerCount} newer event
            {eventWindow.newerCount === 1 ? "" : "s"} · jump to latest
          </Button>
        </div>
      )}
    </div>
  );
}
