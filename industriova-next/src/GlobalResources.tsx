import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Art, hasOpenSelect, Meter } from "./Ui";
import { compareNames, integer, unitPrice } from "./format";
import type { GameProps, Resource, ResourceFlow } from "./types";

const INITIAL_SIZE = { left: 130, top: 130, width: 1080, height: 620 };
const CARD_HEIGHT = 244, GAP = 8, CARD_PITCH = CARD_HEIGHT + GAP;
const zeroFlow: ResourceFlow = { produced: 0, consumed: 0, net: 0, delivered: [0, 0, 0, 0] };
const oneDecimal = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const signedRate = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "always" });

function OverviewCard({ resource, category, stored, flow, measuring, effective }: {
  resource: Resource; category: string; stored: number; flow: ResourceFlow; measuring: boolean; effective: number;
}) {
  const [market, contract, consortium, event] = flow.delivered;
  const price = unitPrice(resource.price);
  const priceDetail = "BASE SELL PRICE: " + price + " / UNIT\nEFFECTIVE SELL PRICE: " + unitPrice(effective) +
    " / UNIT (current Research)\nUnit display rounds up to cents. Settlement uses precise unit values; total quotes show the booked amount.";
  return <article className="resource-overview-card" data-resource={resource.id} title={"Research: " + category + "\n" + priceDetail}>
    <header><Art path={resource.asset} /><strong title={resource.name}>{resource.name}</strong></header>
    <span className="resource-overview-category">Research · {category}</span>
    <strong className="resource-overview-stock">{integer(stored)} stored</strong>
    <p className="resource-overview-plan" title="Configured company-wide production plan in units/min. Assumes full power, inputs and storage. Freight is measured separately below.">
      PLAN / min: &nbsp;PROD +{oneDecimal.format(flow.produced)}<br />
      USE −{oneDecimal.format(flow.consumed)} &nbsp;·&nbsp; NET {signedRate.format(flow.net)}</p>
    <p className="resource-overview-delivered" title="Actual completed deliveries over the last 60 simulation seconds. During startup, normalized over observed seconds. Loaded/in-transit goods are excluded. Event freight is not yet available.">
      DELIVERED / min{measuring && " · measuring"}<br />
      MARKET {oneDecimal.format(market)} &nbsp;·&nbsp; CONTRACT {oneDecimal.format(contract)}<br />
      CONSORTIUM {oneDecimal.format(consortium)} &nbsp;·&nbsp; EVENT {oneDecimal.format(event)}
    </p>
    <span className="resource-overview-price" title={priceDetail}>BASE SELL {price}/U</span>
  </article>;
}

function fit(bounds: typeof INITIAL_SIZE) {
  const width = Math.min(Math.max(400, bounds.width), Math.max(400, window.innerWidth - 16));
  const height = Math.min(Math.max(380, bounds.height), Math.max(380, window.innerHeight - 16));
  return { width, height,
    left: Math.max(0, Math.min(bounds.left, window.innerWidth - width)),
    top: Math.max(0, Math.min(bounds.top, window.innerHeight - height)),
  };
}

export function GlobalResources({ catalog, snapshot, visible, close }: Pick<GameProps, "catalog" | "snapshot"> & {
  visible: boolean; close: () => void;
}) {
  const [bounds, place] = useState(INITIAL_SIZE);
  const [filter, search] = useState("");
  const [industry, setIndustry] = useState("");
  const [stored, setStored] = useState(true);
  const [viewport, setViewport] = useState({ width: 0, height: 0, top: 0 });
  const scroll = useRef<HTMLDivElement>(null);
  const drag = useRef<{ kind: "move" | "resize"; x: number; y: number; initial: typeof INITIAL_SIZE } | undefined>(undefined);
  const options = useMemo(() => Object.values(catalog.resources).map((resource) => ({
    resource, category: catalog.trees["industry." + catalog.domains[resource.id]]?.name ?? "",
  })).sort((a, b) => compareNames(a.resource.name, b.resource.name)), [catalog]);
  const categories = useMemo(() => [...new Set(options.map((entry) => entry.category).filter(Boolean))].sort(), [options]);

  useLayoutEffect(() => {
    if (!visible) return;
    const resize = () => place(fit);
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [visible]);

  useLayoutEffect(() => {
    const host = scroll.current;
    if (!visible || !host) return;
    const measure = () => setViewport({ width: host.clientWidth, height: host.clientHeight, top: host.scrollTop });
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    measure();
    host.addEventListener("scroll", measure, { passive: true });
    return () => { observer.disconnect(); host.removeEventListener("scroll", measure); };
  }, [visible]);

  const overview = snapshot.resource_overview;
  const query = filter.trim().toLowerCase();
  const chosen = visible ? options.filter(({ resource, category }) => {
    const flow = overview.flows[resource.id];
    const active = flow && (flow.produced > 0 || flow.consumed > 0 || flow.delivered.some((value) => value > 0));
    return (stored ? (snapshot.state.stock[resource.id] ?? 0) > 0 : active) &&
      (!industry || category === industry) &&
      (!query || (resource.name + " " + resource.id + " " + category).toLowerCase().includes(query));
  }) : [];
  const columns = Math.max(1, Math.floor((viewport.width + GAP) / 328));
  const columnWidth = Math.max(300, Math.floor((viewport.width - (columns - 1) * GAP) / columns));
  const rows = Math.ceil(chosen.length / columns);
  const start = Math.max(0, Math.floor(viewport.top / CARD_PITCH) - 1) * columns;
  const end = (Math.floor((viewport.top + viewport.height) / CARD_PITCH) + 2) * columns;

  function startGesture(event: PointerEvent<HTMLElement>, kind: "move" | "resize") {
    if (event.button !== 0 || (kind === "move" && (event.target as HTMLElement).closest("button"))) return;
    drag.current = { kind, x: event.clientX, y: event.clientY, initial: bounds };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveGesture(event: PointerEvent<HTMLElement>) {
    const gesture = drag.current;
    if (!gesture) return;
    const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
    const initial = gesture.initial;
    if (gesture.kind === "resize") place(fit({ ...initial, width: initial.width + dx, height: initial.height + dy }));
    else place({ ...initial, left: Math.max(0, Math.min(initial.left + dx, window.innerWidth - initial.width)),
      top: Math.max(0, Math.min(initial.top + dy, window.innerHeight - 45)) });
  }

  const clearGesture = () => { drag.current = undefined; };
  return <section className="resources-overlay" aria-label="Global resources" hidden={!visible} style={bounds}
    onKeyDown={(event) => { if (event.key === "Escape" && !hasOpenSelect(event.currentTarget)) close(); }}>
    <div className="resource-drawer">
      <header className="resource-drawer-title" onPointerDown={(event) => startGesture(event, "move")}
        onPointerMove={moveGesture} onLostPointerCapture={clearGesture}>
        <h2>Resources</h2><button className="resource-drawer-close" aria-label="Close global resources" onClick={close}>Close</button>
      </header>
      <input className="resource-drawer-search" type="search" value={filter} placeholder="SEARCH RESOURCES / RESEARCH CATEGORY"
        aria-label="Search resources or research category" onChange={(event) => search(event.target.value)} />
      <select className="resource-drawer-filter" aria-label="Research category" value={industry} onChange={(event) => setIndustry(event.target.value)}>
        <option value="">All Research categories</option>{categories.map((category) => <option key={category}>{category}</option>)}
      </select>
      <div className="resource-drawer-modes">
        <button aria-pressed={!stored} onClick={() => setStored(false)}>Active</button>
        <button aria-pressed={stored} onClick={() => setStored(true)}>All Stored</button>
      </div>
      <div className="resource-drawer-scroll" ref={scroll}>
        {rows ? <div className="resource-drawer-grid" style={{ height: rows * CARD_PITCH - GAP }}>
          {chosen.slice(start, end).map(({ resource, category }, offset) => {
            const index = start + offset;
            return <div className="resource-drawer-cell" key={resource.id} style={{
              width: columnWidth, left: index % columns * (columnWidth + GAP), top: Math.floor(index / columns) * CARD_PITCH,
            }}>
              <OverviewCard resource={resource} category={category} stored={snapshot.state.stock[resource.id] ?? 0}
                flow={overview.flows[resource.id] ?? zeroFlow} effective={snapshot.sale_prices[resource.id] ?? resource.price}
                measuring={overview.measuring} />
            </div>;
          })}
        </div> : <p className="resource-drawer-empty">No resources match this view.<br />Choose ALL STORED or adjust the filters.</p>}
      </div>
    </div>
    <footer className="resource-drawer-footer"><span>PLAN: configured flow · DELIVERED: actual Freight, last 60s</span>
      <button className="resource-resize" type="button" aria-label="Resize the resource overview" title="Drag to resize the resource overview"
        onPointerDown={(event) => startGesture(event, "resize")} onPointerMove={moveGesture} onLostPointerCapture={clearGesture}
        onKeyDown={(event) => {
          const dx = event.key === "ArrowRight" ? 16 : event.key === "ArrowLeft" ? -16 : 0;
          const dy = event.key === "ArrowDown" ? 16 : event.key === "ArrowUp" ? -16 : 0;
          if (dx || dy) { event.preventDefault(); place((old) => fit({ ...old, width: old.width + dx, height: old.height + dy })); }
        }} />
    </footer>
  </section>;
}

export function BoardResourceDrawer({ catalog, snapshot, close, inspect }: Pick<GameProps, "catalog" | "snapshot"> & {
  close: () => void; inspect: (resource: string) => void;
}) {
  const [allStored, setAllStored] = useState(false);
  const flows = snapshot.resource_overview.flows;
  const ids = Object.keys(allStored ? snapshot.state.stock : flows).filter((id) => catalog.resources[id] && (allStored ?
    (snapshot.state.stock[id] ?? 0) > 0 : (flows[id]?.produced ?? 0) > 0 || (flows[id]?.consumed ?? 0) > 0)).sort();
  return <aside className="board-resource-drawer resource-drawer" aria-label="Board resources">
    <header className="resource-drawer-title"><h2>Resources</h2><button className="resource-drawer-close" onClick={close}>Close</button></header>
    <div className="resource-drawer-modes">
      <button aria-pressed={!allStored} onClick={() => setAllStored(false)}>Active</button>
      <button aria-pressed={allStored} onClick={() => setAllStored(true)}>All Stored</button>
    </div>
    <div className="board-resource-scroll">{ids.map((id) => {
      const resource = catalog.resources[id]!;
      const flow = flows[id] ?? zeroFlow;
      const price = unitPrice(resource.price);
      return <article className="board-resource-item" key={id} data-net={flow.net > .001 ? "positive" : flow.net < -.001 ? "negative" : "neutral"}>
        <button className="board-resource-art" aria-label={"Inspect production chain for " + resource.name} onClick={() => inspect(id)}><Art path={resource.asset} /></button>
        <div><div className="board-resource-name"><button onClick={() => inspect(id)}>{id.replaceAll("_", " ")}</button>
          <button aria-label={"Inspect " + resource.name} onClick={() => inspect(id)}>i</button></div>
          <strong>{integer(snapshot.state.stock[id] ?? 0)} STORED</strong>
          <span className="board-resource-flow" title="Company-wide configured flow. Assumes full power and available inputs/storage; excludes Freight. Stock is shown separately.">
            PROD +{oneDecimal.format(flow.produced)} · USE -{oneDecimal.format(flow.consumed)} · NET {signedRate.format(flow.net)}/min</span>
          <span className="resource-overview-price" title={`BASE SELL PRICE: ${price} / UNIT\nEFFECTIVE SELL PRICE: ${unitPrice(snapshot.sale_prices[id] ?? resource.price)} / UNIT (current Research)`}>BASE SELL PRICE: {price} / UNIT</span>
          <Meter value={snapshot.stored} max={snapshot.storage} label="Global storage" />
        </div>
      </article>;
    })}</div>
  </aside>;
}
