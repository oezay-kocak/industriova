import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { loadPlayerProfile } from "./bridge";
import { CompanyBadge, companyTitle } from "./CompanyBadge";
import { integer } from "./format";
import { Art } from "./Ui";
import type { Catalog, Membership, PlayerProfileData } from "./types";

export type OpenProfile = (profile?: PlayerProfileData) => void;

function basicProfile(name: string, level: number, source: string): PlayerProfileData {
  return { name, level, source, title: companyTitle(level), consortium: null, role: null, earnings: null,
    lifetime_production: null, resource: null, stock: null, inventory_history: [], inventory_history_now: 0, contribution: null };
}

export function consortiumPlayerProfile(group: string, person: Membership): PlayerProfileData {
  return { ...basicProfile(person.identity.name, person.identity.level, "LOCAL CONSORTIUM RECORD · REMOTE STATISTICS UNAVAILABLE"),
    consortium: group, role: person.role, contribution: person.lifetime };
}

export function demoPlayerProfile(name: string, level: number, earnings: number): PlayerProfileData {
  return { ...basicProfile(name, level, "OFFLINE DEMO COMPANY · SAMPLE RANKING DATA"), earnings };
}

function Panel({ caption, children, className = "" }: { caption: string; children: ReactNode; className?: string }) {
  return <section className={"player-profile-panel " + className}><h3>{caption}</h3>{children}</section>;
}

function axisValue(amount: number) {
  if (amount >= 1e6) return (amount / 1e6).toFixed(2) + "M";
  if (amount >= 1e3) return (amount / 1e3).toFixed(2) + "k";
  return String(Number(amount > 0 && amount < .01 ? amount.toPrecision(2) : amount.toFixed(2)));
}

function InventoryChart({ points, now, current }: { points: [number, number][]; now: number; current: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [[width, height], setSize] = useState([390, 190]);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const update = () => setSize([node.clientWidth, node.clientHeight]);
    const observer = new ResizeObserver(update);
    observer.observe(node);
    update();
    return () => observer.disconnect();
  }, []);
  const recorded = points.length > 0;
  const last = points.at(-1);
  const values = [...(last && last[0] >= now ? points.slice(0, -1) : points), [now, current] as [number, number]];
  const maximum = Math.max(1, ...values.map(([, amount]) => amount * 1.08));
  const span = Math.max(300, now - (values[0]?.[0] ?? now));
  const left = 55, right = width - 17, top = 29, bottom = height - 45;
  const mapped = values.map(([time, amount]) => [right - (now - time) / span * (right - left), bottom - amount / maximum * (bottom - top)]);
  return <div className="player-stock-chart" ref={box} title="Observed global-storage quantities. Five-minute sampling; up to 72 hours of active play. NOW is current stock. Offline time is excluded.">
    <span>Stored Units</span>
    {recorded ? <svg width={width} height={height} role="img" aria-label="Stored units over hours of active play">
      {[0, 1, 2, 3].map((step) => {
        const y = bottom - (bottom - top) * step / 3;
        return <g key={step}><line x1={left} x2={right} y1={y} y2={y} stroke="#333734" strokeDasharray="1 2" />
          <text x={48} y={y} dy=".35em" textAnchor="end">{axisValue(maximum * step / 3)}</text></g>;
      })}
      {[0, .5, 1].map((fraction) => <text key={fraction} x={left + (right - left) * fraction} y={bottom + 16} textAnchor="middle">
        {fraction === 1 ? "NOW" : String(Number((span * (1 - fraction) / 3600).toFixed(2)))}</text>)}
      <text x={(left + right) / 2} y={height - 8} textAnchor="middle">HOURS OF PLAY AGO</text>
      <polyline points={mapped.map(([x, y]) => `${x},${y}`).join(" ")} fill="none" stroke="#25b9e8" strokeWidth={2} />
      {(mapped.length <= 3 ? mapped : mapped.slice(-1)).map(([x, y], i) => <circle key={i} cx={x} cy={y} r={3} fill="#25b9e8" />)}
    </svg> : <p>No inventory history yet.<br />Observations accumulate during play.</p>}
  </div>;
}

export function PlayerProfile({ entry, catalog, close }: { entry: "local" | PlayerProfileData; catalog: Catalog; close: () => void }) {
  const [profile, setProfile] = useState<PlayerProfileData>();
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (entry !== "local") return;
    let open = true;
    void loadPlayerProfile().then((data) => {
      if (open) setProfile({ ...data, source: "LOCAL COMPANY · RECORDED STATISTICS" });
    }).catch((cause: unknown) => { if (open) setError(String(cause)); });
    return () => { open = false; };
  }, [entry]);
  const active = entry === "local" ? profile : entry;
  const item = (id: string) => catalog.resources[id]?.name ?? id.replaceAll("_", " ");
  const icon = (id: string) => { const path = catalog.resources[id]?.asset; return path ? <Art path={path} /> : null; };
  const affiliation = active && (active.consortium ?? (entry === "local" ? "Independent company" : "Consortium membership unavailable"));
  return <dialog className="player-profile-dialog" aria-labelledby={id} ref={dialog}
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <header className="player-profile-header">
      <div className="player-profile-identity">
        <div><h2 id={id}>Player Profile</h2>
          {active && <p>Level {active.level} · {active.title}</p>}</div>
        {active && <CompanyBadge level={active.level} className="player-profile-badge" />}
      </div>
      <button className="btn red" autoFocus onClick={close}>Close</button>
    </header>
    {active ? <><p className="player-profile-source">{active.source}</p>
      <div className="player-profile-scroll"><div className="player-profile-grid" data-inventory={!!active.stock}>
        <Panel caption="Company" className="player-profile-company"><strong>{active.name}</strong>
          <p>{affiliation}{active.role && " · " + active.role.replaceAll("_", " ").toUpperCase()}</p></Panel>
        <Panel caption="Lifetime Earnings" className="player-profile-metric"><strong>{active.earnings == null ? "Unavailable" : "$" + integer(active.earnings)}</strong></Panel>
        <Panel caption="Lifetime Production" className="player-profile-metric"><strong>{active.lifetime_production == null ? "Unavailable" : integer(active.lifetime_production) + " units"}</strong></Panel>
        <Panel caption="Production Highlight" className="player-profile-highlight">
          {active.resource ? <><div className="player-profile-resource">{icon(active.resource[0])}
            <strong>{item(active.resource[0])}</strong></div><p>{integer(active.resource[1])} units produced · lifetime leader</p></> :
            <p>{active.lifetime_production === 0 ? "No production recorded yet" : "Production statistics unavailable"}</p>}
          {active.contribution != null && <p>CONSORTIUM CONTRIBUTION&nbsp; {integer(active.contribution)}</p>}
        </Panel>
        <Panel caption="Inventory History" className="player-profile-inventory">
          {active.stock ? <><div className="player-profile-stock">{icon(active.stock[0])}
            <b>{item(active.stock[0])}</b><b>{integer(active.stock[1])} UNITS</b></div>
            <InventoryChart points={active.inventory_history} now={active.inventory_history_now} current={active.stock[1]} />
          </> : <p>{entry === "local" ? "Global storage is empty." : "Inventory data unavailable for this company."}</p>}
        </Panel>
      </div></div></> : <p className="player-profile-source" role={error ? "alert" : "status"}>{error || "Loading player profile…"}</p>}
  </dialog>;
}
