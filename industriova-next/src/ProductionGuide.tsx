import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { count, unitPrice } from "./format";
import { Art, Empty } from "./Ui";
import { Picker, ResourceBrowser } from "./BoardPickers";
import { UnlockTree } from "./UnlockTree";
import type { GameProps, Recipe } from "./types";

const stageLabels = ["Primary Production", "Processing", "Manufacturing", "Assembly"];
const filterLabels = ["Primary Production", "Processor", "Fabricator", "Assembler"];
function stage(recipe: Recipe) {
  return ({ processor: 1, fabricator: 2, assembler: 3 } as Record<string, number>)[recipe.stage] ?? 0;
}

export function ProductionGuide({ catalog, snapshot, close, initialResource, initialUnlock }: GameProps & {
  close: () => void; initialResource?: string; initialUnlock?: string;
}) {
  const [view, setView] = useState<"guide" | "chain" | "uses" | "tree">(initialUnlock ? "tree" : initialResource ? "chain" : "guide");
  const [selected, setSelected] = useState(initialResource ?? "");
  const [filter, setFilter] = useState(-1);
  const recipes = useMemo(() => Object.values(catalog.recipes).sort(
    (a, b) => stage(a) - stage(b) || a.name.localeCompare(b.name),
  ), [catalog]);
  const byOutput = useMemo(() => new Map(recipes.map((recipe) => [recipe.output, recipe])), [recipes]);
  const unlocked = new Set(snapshot.unlocked);
  const output = byOutput.get(selected);
  const resourceName = (id: string) => catalog.resources[id]?.name ?? id;
  const producers = recipes.filter((recipe) => filter === -1 || filter === stage(recipe));
  const downstream = output ? recipes.filter((recipe) => output.output in recipe.inputs) : [];
  const select = (id: string) => { setSelected(id); setView("chain"); };

  if (view === "guide") return <ResourceBrowser heading="Production Guide" detail="Browse resources and production chains" close={close}
    searchLabel="Search resources" actions={<button className="btn yellow" onClick={() => setView("tree")}>Unlock Tree</button>}
    filters={<div className="guide-stage-filters">{["All", ...filterLabels].map((label, index) => <button className={"btn " + (filter === index - 1 ? "yellow" : "")}
      key={label} aria-pressed={filter === index - 1} onClick={() => setFilter(index - 1)}>{label}</button>)}</div>}
    entries={[...new Set(producers.map((recipe) => recipe.output))].map((id) => catalog.resources[id]).filter((resource) => resource !== undefined)}>
    {(resource) => {
      const recipe = byOutput.get(resource.id)!;
      return <button className="resource-option guide-tile" key={resource.id} onClick={() => select(resource.id)}>
        <span className="resource-option-art"><Art path={resource.asset} /></span>
        <strong>{resource.name}</strong><span>{catalog.trees["industry." + catalog.domains[resource.id]]?.name ?? resource.category}</span>
        <span>Base sell {unitPrice(resource.price)}/U</span>
        <small>{unlocked.has(recipe.id) ? "Unlocked" : "Locked"}</small>
      </button>;
    }}
  </ResourceBrowser>;

  if (view === "tree") return <UnlockTree catalog={catalog} snapshot={snapshot} initialFocus={initialUnlock} back={() => setView("guide")} />;

  if (!output) return <Picker heading="Chain Inspector" close={() => setView("guide")}>
    <div className="secondary-chassis"><Empty title="No production chain data available" /></div>
  </Picker>;

  if (view === "uses") return <Picker heading={"Used in · " + output.name} detail={downstream.length + " downstream products"}
    close={() => setView("chain")}>
    <div className="secondary-chassis">
      <div className="used-in-grid">{downstream.map((recipe) => {
        const id = recipe.output;
        const image = catalog.resources[id]?.asset;
        const input = recipe.inputs[output.output] ?? 0;
        return <button className="resource-option used-in-tile" key={recipe.id} onClick={() => select(id)}>
          {image && <Art path={image} />}<strong>{recipe.name}</strong>
          <span>{stageLabels[stage(recipe)]} · {unlocked.has(recipe.id) ? "Unlocked" : "Locked"}</span>
          <small>Output {count(recipe.amount)} / {recipe.seconds}s · {count(recipe.amount * 60 / recipe.seconds)}/min<br />
            Input {count(input)}/cycle · {count(input * 60 / recipe.seconds)}/min</small>
        </button>;
      })}</div>
      {!downstream.length && <Empty title="No downstream products" />}
    </div>
  </Picker>;

  const chain = new Map<string, Recipe>();
  function visit(recipe: Recipe) {
    if (chain.has(recipe.output)) return;
    chain.set(recipe.output, recipe);
    for (const id of Object.keys(recipe.inputs)) {
      const upstream = byOutput.get(id);
      if (upstream) visit(upstream);
    }
  }
  visit(output);
  const flow = stageLabels.map((label, index) => ({
    label, entries: [...chain.values()].filter((recipe) => stage(recipe) === index),
  })).filter(({ entries }) => entries.length);
  return <Picker heading={"Chain Inspector · " + output.name} detail="Production requirements and upstream flow" primaryBack
    close={() => setView("guide")}>
    <div className="secondary-chassis chain-chassis">
      <div className="recipe-summary">
        <div><h3>{output.name}</h3><span>{catalog.cards[output.machine]?.name ?? stageLabels[stage(output)]}</span></div>
        <div className="recipe-rate"><span>Production Rate</span><strong>{count(output.amount)} / {output.seconds}s · {count(output.amount * 60 / output.seconds)} / min</strong></div>
        <button className="btn" disabled={!downstream.length} onClick={() => setView("uses")}>Used in · {downstream.length} products ›</button>
      </div>
      <ChainCanvas key={output.output} stacks={flow.map(({ entries }) => entries.map(chainNodeHeight))}>
        {flow.map(({ label, entries }) => <section className="chain-stage" key={label}>
        <h3>{label}</h3>{entries.map((recipe) => {
          const image = catalog.resources[recipe.output]?.asset;
          return <button className="chain-node" key={recipe.id} style={{ height: chainNodeHeight(recipe) }} onClick={() => select(recipe.output)}>
            {image && <Art path={image} />}
            <strong>{recipe.name}</strong><span>{catalog.cards[recipe.machine]?.name}</span>
            <ul>{Object.entries(recipe.inputs).map(([id, quantity]) => <li key={id}>{count(quantity)} {resourceName(id)}</li>)}</ul>
            <small>{count(recipe.amount)} / cycle</small>
          </button>;
        })}
      </section>)}</ChainCanvas>
    </div>
  </Picker>;
}

const chainNodeHeight = (recipe: Recipe) => Object.keys(recipe.inputs).length ? 116 : 92;

function ChainCanvas({ children, stacks }: { children: React.ReactNode; stacks: number[][] }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null);
  const [camera, move] = useState({ x: 0, y: 0, zoom: 1 });
  const [manual, setManual] = useState(false);
  const heights = stacks.map((nodes) => nodes.reduce((total, height) => total + height, 0) + (nodes.length - 1) * 6);
  const width = 20 + stacks.length * 264 + Math.max(0, stacks.length - 1) * 46;
  const height = 47 + Math.max(0, ...heights);
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host || manual) return;
    function fit() {
      if (!host) return;
      const zoom = Math.max(.35, Math.min(1, (host.clientWidth - 18) / (width + 16), (host.clientHeight - 18) / (height + 16)));
      move({ zoom, x: (host.clientWidth - width * zoom) / 2, y: (host.clientHeight - height * zoom) / 2 });
    }
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    return () => observer.disconnect();
  }, [height, width, manual]);
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    function zoomAt(event: WheelEvent) {
      if (!host || !event.deltaY) return;
      event.preventDefault();
      const rect = host.getBoundingClientRect();
      const x = event.clientX - rect.left, y = event.clientY - rect.top;
      setManual(true);
      move((previous) => {
        const zoom = Math.max(.35, Math.min(1.75, previous.zoom * 1.12 ** (-event.deltaY / (event.deltaMode === 1 ? 3 : 120))));
        return { zoom, x: x - (x - previous.x) * zoom / previous.zoom, y: y - (y - previous.y) * zoom / previous.zoom };
      });
    }
    host.addEventListener("wheel", zoomAt, { passive: false });
    return () => host.removeEventListener("wheel", zoomAt);
  }, []);
  return <div className="chain-flow" ref={ref} data-zoom={camera.zoom.toFixed(3)}
    onPointerDown={(event) => {
      if (event.button !== 0 || (event.target as Element).closest("button")) return;
      drag.current = { px: event.clientX, py: event.clientY, x: camera.x, y: camera.y };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={(event) => {
      const start = drag.current;
      if (!start) return;
      setManual(true);
      move((previous) => ({ ...previous, x: start.x + event.clientX - start.px, y: start.y + event.clientY - start.py }));
    }}
    onPointerUp={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}>
    <div className="chain-world" style={{ width, height, transform: `translate(${camera.x}px,${camera.y}px) scale(${camera.zoom})` }}>
      <svg className="chain-connections" width={width} height={height} aria-hidden="true">
        {heights.slice(0, -1).map((columnHeight, index) => {
          const x = 282 + index * 310;
          const y = 37 + columnHeight / 2;
          const nextY = 37 + heights[index + 1]! / 2;
          return <g key={index} stroke="#708a84" opacity={.59} strokeWidth={1.4}>
            <path d={`M ${x} ${y} h 15 V ${nextY} h 5`} fill="none" />
            <path d={`M ${x + 26} ${nextY} l -8 -5 v 10 Z`} fill="#708a84" />
          </g>;
        })}
      </svg>
      {children}
    </div>
  </div>;
}
