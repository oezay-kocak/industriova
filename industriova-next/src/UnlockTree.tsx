import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Art } from "./Ui";
import { Picker, quoteMoney } from "./BoardPickers";
import { count, unitPrice } from "./format";
import type { GameProps, Recipe } from "./types";

const depthLabels = ["Roots / Start", "Processing", "Manufacturing", "Assembly"];
const stageLabels = ["Primary Production", "Processing", "Manufacturing", "Assembly"];
const width = 236, height = 94, rowGap = 18, laneGap = 18, bandGap = 118;
const rowsPerLane = 22, leftMargin = 24, topMargin = 54, scenePadding = 24;
const minimumZoom = 0.72, maximumZoom = 1.75;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
const stageOf = (recipe: Recipe) => recipe.stage === "processor" ? 1 : recipe.stage === "fabricator" ? 2 : recipe.stage === "assembler" ? 3 : 0;
interface Point { x: number; y: number }
interface Camera extends Point { zoom: number }
interface Node { recipe: Recipe; depth: number; stage: number; inputs: string[]; outputs: string[] }
interface Item extends Point { node: Node; context: boolean }

function buildGraph(recipes: Record<string, Recipe>) {
  const nodes = new Map<string, Node>();
  for (const recipe of Object.values(recipes)) {
    nodes.set(recipe.output, { recipe, depth: 0, stage: stageOf(recipe), inputs: Object.keys(recipe.inputs), outputs: [] });
  }
  for (const [id, node] of nodes) {
    node.inputs = node.inputs.filter((input) => nodes.has(input));
    for (const input of node.inputs) nodes.get(input)!.outputs.push(id);
  }
  const remaining = new Map([...nodes].map(([id, node]) => [id, node.inputs.length]));
  const queue = [...nodes].filter(([, node]) => !node.inputs.length).map(([id]) => id).sort();
  for (const id of queue) {
    const node = nodes.get(id)!;
    for (const next of node.outputs) {
      const target = nodes.get(next)!;
      target.depth = Math.max(target.depth, node.depth + 1);
      const pending = remaining.get(next)! - 1;
      remaining.set(next, pending);
      if (pending === 0) queue.push(next);
    }
  }
  return nodes;
}

function layoutGraph(nodes: Map<string, Node>, stage: number | null, focus: string | null) {
  const visible = new Set<string>();
  function include(id: string, node: Node) {
    visible.add(id);
    for (const related of [...node.inputs, ...node.outputs]) visible.add(related);
  }
  for (const [id, node] of nodes) {
    if (stage === null) visible.add(id);
    else if (node.stage === stage) include(id, node);
  }
  if (focus && nodes.has(focus)) include(focus, nodes.get(focus)!);
  const columns = new Map<number, Node[]>();
  for (const id of visible) {
    const node = nodes.get(id)!;
    const column = columns.get(node.depth) ?? [];
    column.push(node);
    columns.set(node.depth, column);
  }
  const items = new Map<string, Item>();
  let x = leftMargin;
  let maximumRows = 1;
  const bands = [...columns].sort(([left], [right]) => left - right).map(([depth, column]) => {
    const previous = new Map((columns.get(depth - 1) ?? []).map((node, index) => [node.recipe.output, index]));
    const rank = (node: Node) => node.inputs.reduce((sum, id) => sum + (previous.get(id) ?? previous.size), 0) / Math.max(1, node.inputs.length);
    column.sort((a, b) => (depth ? rank(a) - rank(b) : 0) ||
      a.recipe.name.localeCompare(b.recipe.name) || a.recipe.output.localeCompare(b.recipe.output));
    const start = x;
    const lanes = Math.ceil(column.length / rowsPerLane);
    maximumRows = Math.max(maximumRows, Math.min(rowsPerLane, column.length));
    x += lanes * width + (lanes - 1) * laneGap + bandGap;
    column.forEach((node, index) => items.set(node.recipe.output, {
      node, x: start + Math.floor(index / rowsPerLane) * (width + laneGap),
      y: topMargin + index % rowsPerLane * (height + rowGap),
      context: stage !== null && node.stage !== stage,
    }));
    return { depth, x: start };
  });
  const edges = [...items.values()].flatMap((target) => target.node.inputs.flatMap((id) => {
    const source = items.get(id);
    return source ? [{ source, target }] : [];
  })).sort((a, b) => a.source.node.recipe.output.localeCompare(b.source.node.recipe.output) ||
    a.target.node.recipe.output.localeCompare(b.target.node.recipe.output));
  return { items, bands, edges, width: x - bandGap + leftMargin, height: topMargin + maximumRows * (height + rowGap) };
}

function curvePoint(start: Point, end: Point, bend: number, t: number) {
  const u = 1 - t;
  return {
    x: u ** 3 * start.x + 3 * u ** 2 * t * (start.x + bend) + 3 * u * t ** 2 * (end.x - bend) + t ** 3 * end.x,
    y: u ** 3 * start.y + 3 * u ** 2 * t * start.y + 3 * u * t ** 2 * end.y + t ** 3 * end.y,
  };
}

export function UnlockTree({ catalog, snapshot, back, initialFocus }: Pick<GameProps, "catalog" | "snapshot"> & { back: () => void; initialFocus?: string }) {
  const graph = useMemo(() => buildGraph(catalog.recipes), [catalog]);
  const [stage, setStage] = useState<number | null>(null);
  const [selected, select] = useState<string | null>(initialFocus ?? null);
  const [extension, extend] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searchHit, setSearchHit] = useState<string | null>(null);
  const [focus, setFocus] = useState(initialFocus ? { id: initialFocus } : undefined);
  const [viewport, setViewport] = useState({ x: 1, y: 1 });
  const [camera, move] = useState<Camera>({ x: 0, y: 0, zoom: minimumZoom });
  const viewportRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ start: Point; origin: Camera; moved: boolean } | null>(null);
  const view = useMemo(() => layoutGraph(graph, stage, extension), [graph, stage, extension]);
  const unlocked = new Set(snapshot.unlocked);
  const stateOf = (node: Node) => unlocked.has(node.recipe.id) ? "unlocked" :
    node.inputs.every((id) => unlocked.has(graph.get(id)!.recipe.id)) ? "current" : "locked";
  const related = new Set(selected ? [...(graph.get(selected)?.inputs ?? []), ...(graph.get(selected)?.outputs ?? [])] : []);
  const limit = (next: Camera): Camera => {
    function center(value: number, axis: number, content: number) {
      const visible = axis / next.zoom;
      const size = content + scenePadding * 2;
      return size <= visible ? content / 2 : clamp(value, visible / 2 - scenePadding, content + scenePadding - visible / 2);
    }
    return { x: center(next.x, viewport.x, view.width), y: center(next.y, viewport.y, view.height), zoom: next.zoom };
  };
  useLayoutEffect(() => {
    const area = viewportRef.current;
    if (!area) return;
    const watch = new ResizeObserver(() => setViewport({ x: area.clientWidth, y: area.clientHeight }));
    watch.observe(area);
    setViewport({ x: area.clientWidth, y: area.clientHeight });
    return () => watch.disconnect();
  }, []);

  useLayoutEffect(() => {
    const item = focus && view.items.get(focus.id);
    if (item) {
      move((previous) => limit({ x: item.x + width / 2, y: item.y + height / 2, zoom: previous.zoom >= .9 && previous.zoom <= 1 ? previous.zoom : .95 }));
      return;
    }
    const items = [...view.items.values()];
    const current = items.filter((entry) => stateOf(entry.node) === "current");
    const roots = items.filter((entry) => !entry.node.inputs.length && stateOf(entry.node) === "unlocked");
    const targets = current.length ? current : roots.length ? roots : items.slice(0, 1);
    if (!targets.length) return;
    const x0 = Math.min(...targets.map((entry) => entry.x)), x1 = Math.max(...targets.map((entry) => entry.x + width));
    const y0 = Math.min(...targets.map((entry) => entry.y)), y1 = Math.max(...targets.map((entry) => entry.y + height));
    const zoom = Math.max(minimumZoom, Math.min(.86, (viewport.x - 80) / (x1 - x0), (viewport.y - 80) / (y1 - y0)));
    move(limit({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, zoom }));
  // Game ticks repaint node and edge state without moving the player's viewport.
  }, [focus, view, viewport]);

  useEffect(() => {
    const area = viewportRef.current;
    if (!area) return;
    function zoomAt(event: WheelEvent) {
      if (!area || event.deltaY === 0) return;
      event.preventDefault();
      const rect = area.getBoundingClientRect();
      const px = event.clientX - rect.left - viewport.x / 2;
      const py = event.clientY - rect.top - viewport.y / 2;
      move((previous) => {
        const zoom = clamp(previous.zoom * 1.12 ** (-event.deltaY / (event.deltaMode === 1 ? 3 : 120)), minimumZoom, maximumZoom);
        return limit({ x: previous.x + px * (1 / previous.zoom - 1 / zoom),
          y: previous.y + py * (1 / previous.zoom - 1 / zoom), zoom });
      });
    }
    area.addEventListener("wheel", zoomAt, { passive: false });
    return () => area.removeEventListener("wheel", zoomAt);
  }, [view, viewport]);

  function search(value: string) {
    setQuery(value);
    const term = value.trim().toLowerCase();
    if (!term) {
      if (selected === searchHit) select(null);
      setSearchHit(null);
      return;
    }
    const match = [...graph.values()].filter(({ recipe }) => recipe.name.toLowerCase().includes(term)).sort((a, b) =>
      Number(!a.recipe.name.toLowerCase().startsWith(term)) - Number(!b.recipe.name.toLowerCase().startsWith(term)) ||
      a.recipe.name.localeCompare(b.recipe.name) || a.recipe.output.localeCompare(b.recipe.output))[0];
    if (!match) return;
    const id = match.recipe.output;
    setSearchHit(id);
    select(id);
    if (!view.items.has(id)) extend(id);
    setFocus({ id });
  }

  return <Picker heading="Unlock Tree" detail="Production progression and unlock requirements" close={back} primaryBack
    filters={<><input className="unlock-search" type="search" aria-label="Search unlocks" placeholder="Search unlocks…" value={query}
      onChange={(event) => search(event.target.value)} />
      <div className="guide-stage-filters">{stageLabels.map((label, index) =>
        <button className={"btn " + (stage === index ? "yellow" : "")} key={label} aria-pressed={stage === index}
          onClick={() => { setStage(stage === index ? null : index); extend(selected); setFocus(selected ? { id: selected } : undefined); }}>{label}</button>)}</div>
    </>}>
    <div className="unlock-canvas" ref={viewportRef} data-zoom={camera.zoom.toFixed(3)} aria-label="Unlock progression graph"
      onPointerDown={(event) => {
        if (event.button !== 0 || (event.target as Element).closest("button")) return;
        drag.current = { start: { x: event.clientX, y: event.clientY }, origin: camera, moved: false };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const gesture = drag.current;
        if (!gesture) return;
        const dx = event.clientX - gesture.start.x, dy = event.clientY - gesture.start.y;
        if (Math.abs(dx) + Math.abs(dy) > 2) gesture.moved = true;
        if (gesture.moved) move(limit({ ...gesture.origin, x: gesture.origin.x - dx / gesture.origin.zoom, y: gesture.origin.y - dy / gesture.origin.zoom }));
      }}
      onPointerUp={() => {
        if (drag.current && !drag.current.moved) { select(null); setSearchHit(null); setQuery(""); }
        drag.current = null;
      }}
      onLostPointerCapture={() => { drag.current = null; }}>
      <div className="unlock-world" style={{ width: view.width, height: view.height,
        transform: "translate(" + (viewport.x / 2 - camera.x * camera.zoom) + "px," + (viewport.y / 2 - camera.y * camera.zoom) + "px) scale(" + camera.zoom + ")" }}>
        {view.bands.map((band) => <div className="unlock-band" key={band.depth} style={{ left: band.x }}>
          <h3>{depthLabels[band.depth] ?? "Depth " + band.depth}</h3></div>)}
        <svg className="unlock-edges" width={view.width} height={view.height} aria-hidden="true">
          {view.edges.map(({ source, target }) => {
            const from = source.node.recipe.output, to = target.node.recipe.output;
            const highlighted = selected === from || selected === to;
            const targetState = stateOf(target.node);
            const active = highlighted || (!selected && targetState === "current");
            const color = highlighted ? "#ffd21f" : targetState === "unlocked" ? "#24badc" : active ? "#ffd21f" : "#61706b";
            const start = { x: source.x + width, y: source.y + height / 2 };
            const end = { x: target.x, y: target.y + height / 2 };
            const bend = Math.max(34, (end.x - start.x) * .44);
            const label = curvePoint(start, end, bend, .76);
            const produced = snapshot.state.produced[from] ?? 0;
            return <g key={from + ":" + to} data-source={from} data-target={to} data-highlighted={highlighted}
              opacity={highlighted ? .92 : selected ? .04 : active ? .28 : .055}>
              <path d={`M ${start.x} ${start.y} C ${start.x + bend} ${start.y}, ${end.x - bend} ${end.y}, ${end.x} ${end.y}`}
                stroke={color} strokeWidth={active ? 2.2 : 1} fill="none" />
              <path d={`M ${end.x} ${end.y} l -10 -5 v 10 Z`} fill={color} />
              {active && produced < 100 && <><rect x={label.x - 37} y={label.y - 19} width="74" height="17" fill="#0a1012" />
                <text x={label.x} y={label.y - 6} textAnchor="middle" fill={color}>{count(produced)} / 100</text></>}
            </g>;
          })}
        </svg>
        {[...view.items].map(([id, item]) => {
          const state = stateOf(item.node);
          const resource = catalog.resources[id];
          const help = resource ? item.node.recipe.name + "\nResearch: " +
            (catalog.trees["industry." + catalog.domains[id]]?.name ?? resource.category) + "\nBASE SELL PRICE: " +
            unitPrice(resource.price) + " / UNIT\nEFFECTIVE SELL PRICE: " +
            unitPrice(snapshot.sale_prices[id] ?? resource.price) + " / UNIT (current Research)" : item.node.recipe.name;
          const requirements = item.node.inputs.filter((input) => (snapshot.state.produced[input] ?? 0) < 100);
          const missing = requirements[0];
          const status = state === "unlocked" ? "Unlocked" : missing ?
            (graph.get(missing)?.recipe.name ?? missing) + " " + count(snapshot.state.produced[missing] ?? 0) + " / 100" +
              (requirements.length > 1 ? "  +" + (requirements.length - 1) : "") : "Locked";
          return <button type="button" className="unlock-node" key={id} data-resource={id} data-state={state} data-context={item.context}
            data-involved={!selected || selected === id || related.has(id)} data-search-match={searchHit === id} aria-pressed={selected === id}
            style={{ left: item.x + 1, top: item.y + 1, width: width - 2, height: height - 2 }} title={help}
            onClick={() => select(id)}>
            {resource && <span className="unlock-icon"><Art path={resource.asset} /></span>}
            <span className="unlock-copy"><strong>{item.node.recipe.name}</strong><small>{stageLabels[item.node.stage]}</small>
              <span className="unlock-requirement">{status}</span><small className="unlock-price">Base Sell {quoteMoney(resource?.price ?? item.node.recipe.value)}/u</small></span>
          </button>;
        })}
      </div>
    </div>
  </Picker>;
}
