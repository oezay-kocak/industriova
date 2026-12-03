import { useEffect, useState, type ReactNode } from "react";
import { compareNames, count, title, unitPrice } from "./format";
import { Art, Dialog, Empty, hasOpenSelect } from "./Ui";
import { CardEngraving } from "./CardEngraving";
import { HoverInfo } from "./HoverInfo";
import { ownedCardInfo } from "./CardInfo";
import pickerTitles from "./v1-picker-titles.json";
import type { Address, Board, Card, CardDefinition, Destination, Facility, GameProps, Resource, Tab } from "./types";

export const quoteMoney = (value: number) => value.toLocaleString("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: 2,
});

export function compatible(unit: Facility, definition: CardDefinition) {
  switch (unit.board) {
    case "resources": return unit.family === definition.id;
    case "factory": return ["processor", "fabricator", "assembler"].includes(definition.family || "");
    case "energy": return definition.kind === "energy";
    case "freight": return definition.family === unit.family;
  }
}

export const installedSet = (facilities: Facility[]) =>
  new Set(facilities.flatMap((unit) => unit.lines.flatMap((line) =>
    line.slots.filter((card): card is string => card !== null))));

export function displaySlot(unit: Facility, line: number, slot: number) {
  const offset = unit.board === "freight" ? unit.lines.slice(0, line).reduce((sum, row) => sum + row.slots.length, 0) : 0;
  return offset + slot + 1;
}

export function cardFrame(definition: CardDefinition) {
  if (definition.kind === "freight") return definition.id.split(".")[1] ?? "freight";
  if (definition.kind === "energy") return definition.id.split(".")[1]?.split("_")[0] ?? "energy";
  return definition.family ?? "extractor";
}

export const stackKey = (card: Card) => JSON.stringify([card.definition, card.mk, card.rarity, card.bonus, card.paid, card.investment, card.paused]);

export function inventoryStacks(cards: Card[]) {
  const stacks = new Map<string, [Card, ...Card[]]>();
  for (const card of [...cards].sort((a, b) => a.id.localeCompare(b.id))) {
    const key = stackKey(card);
    const stack = stacks.get(key);
    if (stack) stack.push(card);
    else stacks.set(key, [card]);
  }
  return [...stacks.values()];
}

export function Picker({ heading, detail, close, filters, actions, primaryBack, layout, children }: {
  heading: string; detail?: string; close: () => void; filters?: ReactNode; actions?: ReactNode; primaryBack?: boolean; children: ReactNode;
  layout?: "install" | "production" | "cargo" | "products";
}) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !hasOpenSelect(document) && !document.querySelector("dialog[open]")) close();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);
  const titleOffset = (pickerTitles as Record<string, number>)[heading];
  return <section className="secondary-deck" data-layout={layout} aria-label={heading}>
    <header className="secondary-heading"><div>
      <h2 className={titleOffset === undefined ? undefined : "v1-picker-title"}
        style={titleOffset === undefined ? undefined : { backgroundPositionY: titleOffset }}>{heading}</h2>
      {detail && <p>{detail}</p>}</div>
      <div className="picker-actions">{actions}<button className={layout === "cargo" ? "btn red" : primaryBack ? "btn yellow" : "btn"} onClick={close}>
        {layout === "cargo" ? "Cancel" : "Back"}</button></div></header>
    {filters && <div className="secondary-filters">{filters}</div>}
    {children}
  </section>;
}

const boardCardType = { resources: "Resource", factory: "Factory", energy: "Energy", freight: "Freight" };
const cardRarityOptions = ["common", "uncommon", "rare", "epic", "legendary"];

function CardFilter({ label, options, value, change }: {
  label: string; options: string[]; value: string; change: (value: string) => void;
}) {
  return <label className="card-filter">
    <select aria-label={label} value={value} onChange={(event) => change(event.target.value)}>
      <option value="">All</option>{options.map((option) => <option value={option} key={option}>{title(option)}</option>)}
    </select>
  </label>;
}

export function InstallPicker({ unit, at, slots, snapshot, catalog, pending, perform, go, close }: GameProps & {
  unit: Facility; at: Address; slots: Address[]; go: (tab: Tab, supplyBoard?: Board) => void; close: () => void;
}) {
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const [rarity, setRarity] = useState("");
  const installed = installedSet(snapshot.state.facilities);
  const available = Object.values(snapshot.state.cards).filter((card) => {
    const definition = catalog.cards[card.definition];
    return definition && !installed.has(card.id) && compatible(unit, definition);
  });
  const sorted = inventoryStacks(available).sort(([a], [b]) =>
    catalog.cards[a.definition]!.name.localeCompare(catalog.cards[b.definition]!.name) ||
    cardRarityOptions.indexOf(a.rarity) - cardRarityOptions.indexOf(b.rarity) || a.bonus - b.bonus);
  const typeName = (card: Card) => unit.board === "energy" ? "Energy" : catalog.cards[card.definition]!.name;
  const types = [...new Set(sorted.map(([card]) => typeName(card)))].sort();
  const rarities = [...new Set([...cardRarityOptions, ...sorted.map(([card]) => card.rarity)])];
  const visible = sorted.filter(([card]) => (!type || typeName(card) === type) && (!rarity || card.rarity === rarity)
    && (catalog.cards[card.definition]!.name + " " + card.rarity).toLowerCase().includes(search.trim().toLowerCase()));
  const kind = boardCardType[unit.board];
  const slotNumber = displaySlot(unit, at.line, at.slot);
  return <Picker layout="install" heading={"Assign " + kind + " Card"} detail={unit.name + " · Slot " + slotNumber} close={close} filters={<>
    <input aria-label={"Search " + kind + " cards"} type="search" placeholder={"SEARCH " + kind.toUpperCase() + " CARDS"}
      value={search} onChange={(event) => setSearch(event.target.value)} />
    {unit.board !== "freight" && <>
      <CardFilter label="Card type" value={type} options={types} change={setType} />
      <CardFilter label="Card rarity" value={rarity} options={rarities} change={setRarity} />
    </>}
  </>}>
    <div className="secondary-chassis">
      {slots.length > 1 && <p className="picker-hint">{slots.length} empty slots selected · Fill left to right using the chosen Inventory stack; available cards only.</p>}
      {unit.board !== "freight" && visible.length > 0 && visible.length <= 2 &&
        <p className="picker-hint">{visible.length} compatible {visible.length === 1 ? "card" : "cards"} available</p>}
      <div className="picker-card-grid">{visible.map(([card, ...rest]) => {
        const definition = catalog.cards[card.definition]!;
        const quote = snapshot.card_quotes[card.id];
        return <HoverInfo key={card.id} details={() => ownedCardInfo(card, definition, catalog, snapshot, "assignment")}>{(hover) =>
        <button {...hover} className="picker-card" data-frame={cardFrame(definition)} disabled={pending} aria-label={definition.name}
          onClick={async () => {
            const action = slots.length === 1 ? { type: "install" as const, at, card: card.id } :
              { type: "install_stack" as const, slots, card: card.id };
            if (await perform(action)) close();
          }}><strong><CardEngraving text={definition.kind === "freight" ? "Freight" : definition.name} cell={1.9} /></strong><small><CardEngraving text={card.rarity} cell={1.15} /></small>
          <span className="picker-spec"><CardEngraving text={definition.kind === "freight" ? count(quote?.freight_capacity ?? 0) + " CAP / " + count(quote?.transit ?? 0) + "s" :
            definition.kind === "energy" ? count(definition.power ?? 0) + " MW GENERATION" :
            count(definition.base_output ?? 0) + " output / " + count(definition.base_power ?? 0) + " MW"} cell={1.45} centered /></span>
          <span className="picker-available"><CardEngraving text="Available" cell={1.12} centered /></span><span className="picker-quantity">x{rest.length + 1}</span>
        </button>}</HoverInfo>;
      })}</div>
      {!visible.length && <Empty title={"No compatible " + kind.toLowerCase() + " cards"}
        detail={"Acquire compatible " + (unit.board === "resources" ? "Primary Production" : unit.board === "factory" ? "production" : kind.toLowerCase()) + " cards from Industrial Supply."}>
        <button className="btn" onClick={() => { close(); go("supply", unit.board); }}>Open Industrial Supply</button>
      </Empty>}
    </div>
  </Picker>;
}

export function ResourceBrowser({ heading, detail, close, searchLabel, entries, empty, actions, filters, layout, categoryEntries = entries,
  categoryOrder, searchText, children }: {
  heading: string; detail?: string; close: () => void; searchLabel: string; entries: Resource[];
  empty?: string; actions?: ReactNode; filters?: ReactNode;
  layout?: "production" | "cargo" | "products"; categoryEntries?: Resource[]; categoryOrder?: string[];
  searchText?: (resource: Resource) => string;
  children: (resource: Resource) => ReactNode;
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const groups = new Map<string, Resource>();
  for (const resource of categoryEntries) groups.set(resource.category, resource);
  const filtered = entries.filter((resource) => (!category || category === resource.category) &&
    (searchText?.(resource) ?? resource.name + " " + resource.category + " " + resource.id).toLowerCase().includes(search.trim().toLowerCase()));
  const categories = layout ? (categoryOrder ?? [...groups.keys()].sort()).flatMap((name) => {
    const representative = groups.get(name);
    return representative ? [[name, representative] as const] : [];
  }) : [...groups];
  return <Picker heading={heading} detail={detail} close={close} actions={actions} layout={layout} filters={<>
    <input aria-label={searchLabel} type="search" placeholder={layout ? "SEARCH RESOURCES" : searchLabel + "…"} value={search} onChange={(event) => setSearch(event.target.value)} />
    {filters}
  </>}>
    <div className="secondary-chassis resource-browser">
      <div className="resource-option-grid">{filtered.map(children)}
        {!filtered.length && <p className="picker-hint">{empty ?? "No matching resources"}</p>}</div>
      <aside className="resource-category-rail" aria-label="Resource categories">
        <button className="category-puck" type="button" aria-pressed={!category} onClick={() => setCategory("")}>All</button>
        {categories.map(([group, resource]) => <button className="category-puck" key={group} type="button"
          aria-label={group} title={group} aria-pressed={category === group} onClick={() => setCategory(group)}><Art path={resource.asset} /></button>)}
      </aside>
    </div>
  </Picker>;
}

export function ResourceChoice({ resource, catalog, detail, status, current, cargo, disabled, choose }: {
  resource: Resource; catalog: GameProps["catalog"]; detail: string; status?: string; current?: boolean;
  cargo?: boolean; disabled?: boolean; choose: () => void;
}) {
  const category = catalog.trees["industry." + catalog.domains[resource.id]]?.name || resource.category;
  return <button className={"resource-option" + (cargo ? " freight-resource-option" : "")} data-current={!!current}
    data-status={!!status} disabled={disabled} onClick={choose}>
    <span className="resource-option-art"><Art path={resource.asset} /></span>
    <strong title={resource.name}>{resource.name}</strong><span title={category}>{category}</span><span>{detail}</span>
    {status && <small title={status}>{status}</small>}
  </button>;
}

export function ProductionPicker({ card, cards, snapshot, catalog, pending, perform, close, primary }: GameProps & {
  card: Card; cards: string[]; close: () => void; primary: boolean;
}) {
  const definition = catalog.cards[card.definition]!;
  const usable = new Set(snapshot.unlocked);
  const unlockedOutputs = new Set(snapshot.unlocked.map((id) => catalog.recipes[id]?.output));
  const recipes = definition.recipes.map((id) => catalog.recipes[id]).filter((recipe) => recipe !== undefined);
  const visibleInputs = (recipe: typeof recipes[number]) => Object.keys(recipe.inputs).every((id) => unlockedOutputs.has(id));
  const locked = recipes.filter((recipe) => !usable.has(recipe.id)).sort((a, b) =>
    Number(visibleInputs(b)) - Number(visibleInputs(a)) ||
    Object.keys(a.inputs).length - Object.keys(b.inputs).length || compareNames(a.name, b.name));
  const shown = [...recipes.filter((recipe) => usable.has(recipe.id)), ...locked.slice(0, 2)];
  const byOutput = new Map(shown.map((recipe) => [recipe.output, recipe]));
  const entries = [...byOutput.keys()].map((id) => catalog.resources[id]).filter((resource) => resource !== undefined);
  const preferredCategories = primary ? ["Ores / Metals", "Minerals", "Oil & Gas", "Agriculture", "Forestry"] :
    ["Materials", "Components", "Electronics", "Energy", "Transport", "Food & Agriculture", "Chemicals", "Medical"];
  const entryCategories = new Set(entries.map(({ category }) => category));
  const categoryOrder = [...new Set([...preferredCategories, ...[...entryCategories].sort()])]
    .filter((category) => entryCategories.has(category));
  return <ResourceBrowser layout="production" heading={primary ? "Select Resource" : "Select Recipe"}
    detail={"Current: " + (card.recipe ? catalog.recipes[card.recipe]?.name ?? "Not selected" : "Not selected")
      + (cards.length > 1 ? " · " + cards.length + " selected; compatible machines only" : "")}
    close={close} searchLabel="Search production" entries={entries} categoryOrder={categoryOrder}
    searchText={(resource) => [resource.name, resource.id, ...Object.keys(byOutput.get(resource.id)!.inputs)].join(" ")}
    categoryEntries={recipes.map(({ output }) => catalog.resources[output]).filter((entry) => entry !== undefined)}
    empty="No unlocked production options · Open Production Guide for the next requirement">
    {(resource) => {
      const recipe = byOutput.get(resource.id)!;
      const available = usable.has(recipe.id);
      const current = card.recipe === recipe.id;
      const missing = Object.keys(recipe.inputs).find((id) => !unlockedOutputs.has(id) || (snapshot.state.produced[id] ?? 0) < 100);
      const requirement = missing && (unlockedOutputs.has(missing) ?
        "Produce " + count(100 - (snapshot.state.produced[missing] ?? 0)) + " more " + (catalog.resources[missing]?.name ?? title(missing)) +
        " (" + count(snapshot.state.produced[missing] ?? 0) + " / 100)" :
        "Requires unlocked input: " + (catalog.resources[missing]?.name ?? title(missing)));
      return <ResourceChoice key={recipe.id} resource={resource} catalog={catalog} detail={"Base sell " + unitPrice(resource.price) + "/U"}
        current={current} status={current ? "Current" : !available ? requirement || "Locked" : undefined} disabled={pending || !available}
        choose={async () => {
          if (await perform({ type: "configure_selection", cards, recipe: recipe.id })) close();
        }} />;
    }}
  </ResourceBrowser>;
}

const targets: [Destination | "event", string][] = [
  ["market", "Market / Sell"], ["contract", "Contract"], ["consortium", "Consortium Contract"], ["event", "Event"],
];

// V1 displays the last resource from each category in the original catalog order.
const cargoCategoryIcons = [
  "fruit", "bio_based_chemicals", "machine_vision_system", "quantum_computing_module",
  "fusion_reactor_module", "packaged_beverages", "natural_rubber", "superconducting_magnet_system",
  "advanced_medical_equipment", "magnesite", "natural_gas", "borate_ore", "orbital_vehicle",
];

export function RoutePicker({ card, cards, catalog, snapshot, pending, perform, close }: GameProps & {
  card: Card; cards: string[]; close: () => void;
}) {
  const commonRoute = cards.every((id) => snapshot.state.cards[id]?.route?.resource === card.route?.resource
    && snapshot.state.cards[id]?.route?.destination === card.route?.destination) ? card.route : null;
  const [resource, setResource] = useState<Resource>();
  const [draft, setDraft] = useState(commonRoute?.resource);
  const [destination, setDestination] = useState(commonRoute?.destination);
  const busy = snapshot.state.shipments.some((shipment) => cards.includes(shipment.card));
  const state = snapshot.state;
  const resources = Object.values(catalog.resources).filter((item) => (state.stock[item.id] ?? 0) > 0)
    .sort((a, b) => compareNames(a.name, b.name));
  function available(target: Destination | "event", cargo: string) {
    return target !== "event" && !!snapshot.route_targets[cargo]?.includes(target);
  }
  function dismissTarget() {
    setResource(undefined);
    setDestination(undefined);
  }
  const problem = !resource ? "" : !destination ? "Choose an available delivery target." :
    busy ? "In-transit cargo cannot be changed." :
    (state.stock[resource.id] ?? 0) <= 0 ? "No stored cargo remains. Choose another resource or wait for production." :
    !available(destination, resource.id) ? "Choose an available delivery target." : "";
  return <>
    <ResourceBrowser layout="cargo" heading="Select a Resource" close={close} searchLabel="Search resources" entries={resources}
      categoryEntries={cargoCategoryIcons.map((id) => catalog.resources[id]).filter((entry) => entry !== undefined)}
      empty={resources.length ? "No available cargo" : "No cargo available"}>
      {(entry) => <ResourceChoice key={entry.id} resource={entry} catalog={catalog} cargo current={entry.id === draft}
        detail={count(state.stock[entry.id] ?? 0) + " stored"} disabled={pending}
        choose={() => {
          setDraft(entry.id);
          setResource(entry);
          if (destination && !available(destination, entry.id)) setDestination(undefined);
        }} />}
    </ResourceBrowser>
    {resource && <Dialog industrial title="Select delivery target"
      detail={resource.name + "\n" + (problem || "Future departures only. Current cargo and reservations remain unchanged.")} onClose={dismissTarget} wide>
      <div className="delivery-targets">{targets.map(([value, label]) => <button className={"btn " + (destination === value ? "yellow" : "v1-neutral")}
        key={value} disabled={!available(value, resource.id)} aria-pressed={destination === value}
        title={available(value, resource.id) ? "Assign future departures to this target." :
          value === "event" ? "Event deliveries are unavailable." : "No active delivery for this resource."}
        onClick={() => { if (value !== "event") setDestination(value); }}>{label}</button>)}</div>
      <div className="industrial-actions">
        <button className="btn yellow" disabled={!!problem || pending}
          onClick={async () => { if (destination && await perform({ type: "assign_route", cards, resource: resource.id, destination })) close(); }}>Confirm</button>
        <button className="btn red" autoFocus onClick={dismissTarget}>Cancel</button>
      </div>
    </Dialog>}
  </>;
}
