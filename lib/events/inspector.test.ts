import assert from "node:assert/strict";
import test from "node:test";
import {
  ALL_FILTER,
  buildEventHash,
  buildEventLink,
  ensureOption,
  facetOptions,
  facetTotal,
  filterEvents,
  matchesFilters,
  mergeEvents,
  nextEventId,
  parseEventHash,
  resolveDeepLink,
  resolveSelection,
  windowEvents,
  type EventFilters,
  type Facet,
} from "./inspector";
import type { CoordinationEvent } from "@/lib/types";

const LAYERS = ["stellar", "gensyn", "system"] as const;
const TYPES = [
  "axl.send",
  "axl.recv",
  "skill.invoked",
  "skill.responded",
  "execution.confirmed",
  "task.completed",
] as const;
const AGENTS = ["orchestrator", "research-alpha", "risk-sentinel", "execution-node"];

function largeFixture(count = 600): CoordinationEvent[] {
  const base = Date.parse("2026-12-23T10:00:00.000Z");
  return Array.from({ length: count }, (_, index) => {
    const event: CoordinationEvent = {
      id: `evt-${String(index).padStart(4, "0")}`,
      taskId: "task-large",
      type: TYPES[index % TYPES.length],
      layer: LAYERS[index % LAYERS.length],
      timestamp: new Date(base + index * 1_000).toISOString(),
      fromAgent: AGENTS[index % AGENTS.length],
      toAgent: AGENTS[(index + 1) % AGENTS.length],
      skill: index % 2 === 0 ? "score_risk" : undefined,
      payloadPreview: `event ${index}`,
    };
    return event;
  });
}

function withFacet(filters: EventFilters, facet: Facet, value: string): EventFilters {
  return {
    layer: facet === "layer" ? value : filters.layer,
    agent: facet === "agent" ? value : filters.agent,
    type: facet === "type" ? value : filters.type,
  };
}

test("combined layer, agent and type filters compose", () => {
  const events = largeFixture();
  const filters: EventFilters = {
    layer: "gensyn",
    agent: "risk-sentinel",
    type: "axl.recv",
  };
  const filtered = filterEvents(events, filters);

  assert.ok(filtered.length > 0);
  for (const event of filtered) {
    assert.equal(event.layer, "gensyn");
    assert.equal(event.type, "axl.recv");
    assert.ok(
      event.fromAgent === "risk-sentinel" || event.toAgent === "risk-sentinel"
    );
  }
  const expected = events.filter(
    (event) =>
      event.layer === "gensyn" &&
      event.type === "axl.recv" &&
      (event.fromAgent === "risk-sentinel" || event.toAgent === "risk-sentinel")
  );
  assert.deepEqual(filtered, expected);
  assert.equal(matchesFilters(filtered[0], filters), true);
});

test("facet counts match what each filter value would show", () => {
  const events = largeFixture();
  const filters: EventFilters = {
    layer: "gensyn",
    agent: "research-alpha",
    type: ALL_FILTER,
  };

  for (const facet of ["layer", "agent", "type"] as const) {
    const options = facetOptions(events, filters, facet);
    const total = facetTotal(events, filters, facet);
    assert.equal(
      total,
      filterEvents(events, withFacet(filters, facet, ALL_FILTER)).length,
      `total count for ${facet}`
    );

    // Agents appear on both ends of an event, so option counts overlap there.
    if (facet !== "agent") {
      assert.equal(
        options.reduce((sum, option) => sum + option.count, 0),
        total,
        `non-overlapping counts for ${facet}`
      );
    }

    for (const option of options) {
      const expected = filterEvents(
        events,
        withFacet(filters, facet, option.value)
      ).length;
      assert.equal(option.count, expected, `${facet}=${option.value}`);
    }
  }
});

test("the All option carries the combined count and stale selections stay listed", () => {
  const events = largeFixture();
  const filters: EventFilters = {
    layer: "stellar",
    agent: "risk-sentinel",
    type: "axl.send",
  };
  const allCount = facetTotal(events, filters, "type");
  const options = ensureOption(
    facetOptions(events, filters, "type"),
    ALL_FILTER,
    "All types",
    allCount
  );
  assert.equal(options[0].value, ALL_FILTER);
  assert.equal(options[0].count, allCount);
  assert.equal(
    allCount,
    filterEvents(events, withFacet(filters, "type", ALL_FILTER)).length
  );

  const stale = ensureOption(
    facetOptions(events, filters, "agent"),
    "retired-agent",
    "All agents",
    facetTotal(events, filters, "agent")
  );
  const kept = stale.find((option) => option.value === "retired-agent");
  assert.equal(kept?.count, 0);
});

test("keyboard navigation walks the visible window and clamps at the edges", () => {
  const visible = largeFixture(5);
  assert.equal(nextEventId(visible, null, "next"), visible[0].id);
  assert.equal(nextEventId(visible, null, "previous"), visible[4].id);
  assert.equal(nextEventId(visible, "evt-0001", "next"), "evt-0002");
  assert.equal(nextEventId(visible, "evt-0001", "previous"), "evt-0000");
  assert.equal(nextEventId(visible, "evt-0000", "previous"), "evt-0000");
  assert.equal(nextEventId(visible, "evt-0004", "next"), "evt-0004");
  assert.equal(nextEventId(visible, "evt-0002", "first"), "evt-0000");
  assert.equal(nextEventId(visible, "evt-0002", "last"), "evt-0004");
  assert.equal(nextEventId([], null, "next"), null);
});

test("deep links round-trip and resolve to a single event", () => {
  const events = largeFixture(10);
  const id = "evt-0007";
  const hash = buildEventHash(id);
  assert.equal(hash, "#event-evt-0007");
  assert.equal(parseEventHash(hash), id);

  const link = buildEventLink("/tasks/task-large?tab=events#event-evt-0001", id);
  assert.equal(link, "/tasks/task-large?tab=events#event-evt-0007");

  const resolved = resolveDeepLink(events, hash);
  assert.equal(resolved.id, id);
  assert.equal(resolved.selected?.id, id);
  assert.equal(resolved.notice, null);

  assert.deepEqual(resolveDeepLink(events, "#other"), {
    id: null,
    selected: null,
    notice: null,
  });
});

test("deep links with unusual identifiers survive encoding", () => {
  const id = "evt/1 #2 & 3";
  const hash = buildEventHash(id);
  assert.equal(parseEventHash(hash), id);
  assert.equal(parseEventHash("#event-"), null);
});

test("a missing selected or linked event is reported, not silently dropped", () => {
  const events = largeFixture(10);
  const selection = resolveSelection(events, "evt-9999");
  assert.equal(selection.selected, null);
  assert.match(selection.notice ?? "", /no longer part of this run/);

  const link = resolveDeepLink(events, buildEventHash("evt-9999"));
  assert.equal(link.id, "evt-9999");
  assert.equal(link.selected, null);
  assert.match(link.notice ?? "", /not part of this run/);

  assert.deepEqual(resolveSelection(events, null), { selected: null, notice: null });
});

test("incoming events append without duplicates and preserve the selection", () => {
  const events = largeFixture(10);
  const incoming = largeFixture(12).slice(10);

  const merged = mergeEvents(events, incoming);
  assert.equal(merged.length, 12);
  assert.deepEqual(
    merged.map((event) => event.id),
    largeFixture(12).map((event) => event.id)
  );

  const duplicate = mergeEvents(events, [events[3], events[5]]);
  assert.equal(duplicate, events);

  const selection = resolveSelection(merged, events[2].id);
  assert.equal(selection.selected?.id, events[2].id);
  assert.equal(selection.notice, null);
});

test("windowing bounds rendering and follows the newest events", () => {
  const events = largeFixture(600);
  const window = windowEvents(events, 100);

  assert.equal(window.total, 600);
  assert.equal(window.visible.length, 100);
  assert.equal(window.start, 500);
  assert.equal(window.hiddenCount, 500);
  assert.equal(window.newerCount, 0);
  assert.equal(window.visible[99].id, events[599].id);
});

test("a pinned window keeps its events and reports newer arrivals", () => {
  const events = largeFixture(600);
  const pinned = windowEvents(events, 100, 200);

  assert.equal(pinned.start, 200);
  assert.equal(pinned.visible.length, 100);
  assert.equal(pinned.visible[0].id, events[200].id);
  assert.equal(pinned.hiddenCount, 200);
  assert.equal(pinned.newerCount, 300);

  const arrived = largeFixture(610);
  const afterArrival = windowEvents(arrived, 100, 200);
  assert.deepEqual(
    afterArrival.visible.map((event) => event.id),
    pinned.visible.map((event) => event.id),
    "visible events do not move when new events arrive"
  );
  assert.equal(afterArrival.newerCount, 310);
  assert.ok(afterArrival.visible.length <= 100);
});

test("windowing handles empty histories and invalid sizes", () => {
  assert.deepEqual(windowEvents([], 100), {
    visible: [],
    start: 0,
    hiddenCount: 0,
    newerCount: 0,
    total: 0,
  });

  const events = largeFixture(5);
  const tiny = windowEvents(events, 0);
  assert.equal(tiny.visible.length, 1);
  assert.equal(tiny.start, 4);

  const negativePin = windowEvents(events, 3, -10);
  assert.equal(negativePin.start, 0);
  assert.equal(negativePin.visible.length, 3);

  const beyond = windowEvents(events, 3, 999);
  assert.equal(beyond.start, 2);
  assert.equal(beyond.newerCount, 0);
});
