import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Box, ClipboardList, Factory, Trophy } from "lucide-react";
import { compareNames, count, elapsed, integer, money, title } from "./format";
import { Art, Dialog, Empty, Meter } from "./Ui";
import { CardEngraving } from "./CardEngraving";
import { cardFrame, compatible, installedSet, inventoryStacks, quoteMoney, ResourceBrowser, ResourceChoice, stackKey } from "./BoardPickers";
import { loadContractQuote } from "./bridge";
import { ResearchConnections } from "./ResearchConnections";
import { CompanyBadge, companyTitle } from "./CompanyBadge";
import { HoverInfo, type HoverDetails } from "./HoverInfo";
import { ownedCardInfo, supplyCardInfo } from "./CardInfo";
import { demoPlayerProfile, type OpenProfile } from "./PlayerProfile";
import type { Board, CardDefinition, Contract, ContractKind, ContractTerms, DailyOffer, GameProps, ResearchTree, Resource, Specialization } from "./types";

export function PageHeading({ title: heading, icon: Icon, description, children }: {
  title: string; icon: typeof Factory; description?: string; children?: React.ReactNode;
}) {
  return <header className="page-heading"><div className="page-title"><div className="page-icon"><Icon size={23} /></div>
    <div><h1>{heading}</h1>{description && <p>{description}</p>}</div>
  </div><div className="page-actions">{children}</div></header>;
}

const equipmentCategory = (definition: CardDefinition) => definition.kind === "freight" ? "Freight" :
  definition.kind === "energy" ? "Energy" :
    ["extractor", "drilling", "agriculture"].includes(definition.family ?? "") ? "Resources" : "Factory";
const equipmentCategories = ["All", "Resources", "Factory", "Energy", "Freight"];

export function Supply({ catalog, snapshot, perform, pending, initialBoard }: GameProps & { initialBoard?: Board }) {
  const [daily, setDaily] = useState(!initialBoard);
  const [group, setGroup] = useState(initialBoard ? title(initialBoard) : "All");
  const [search, setSearch] = useState("");
  const [purchase, setPurchase] = useState<{ definition: CardDefinition; offer?: DailyOffer }>();
  const room = snapshot.inventory_limit - snapshot.inventory_count;
  const cash = snapshot.state.cash;
  const resetMinutes = Math.floor(snapshot.supply_reset_seconds / 60);
  const definitions = Object.values(catalog.cards).filter((card) => (group === "All" || equipmentCategory(card) === group)
    && card.name.toLowerCase().includes(search.trim().toLowerCase()));
  const dailyOffers = snapshot.daily_offers.flatMap((offer) => {
    const definition = catalog.cards[offer.definition];
    return definition ? [{ definition, offer }] : [];
  });
  const shelves = [
    { heading: "Daily Freight", offers: dailyOffers.filter(({ definition }) => definition.kind === "freight") },
    { heading: "Daily Machines", offers: dailyOffers.filter(({ definition }) => definition.kind !== "freight") },
  ];
  function offerCard(definition: CardDefinition, offer?: DailyOffer) {
    const category = definition.kind === "freight" ? "freight" : "machine";
    const purchased = !!offer && snapshot.state.daily_purchases[category] === snapshot.supply_period;
    const price = offer?.price ?? definition.price;
    return <HoverInfo key={definition.id} delay={300} details={() => supplyCardInfo(definition, catalog, snapshot, offer, purchased,
      Object.values(snapshot.state.cards).filter((card) => card.definition === definition.id &&
        card.rarity === (offer ? "uncommon" : "common") && card.bonus === (offer?.bonus ?? 0)).length)}>{(hover) =>
    <article {...hover} className="picker-card supply-card" data-frame={cardFrame(definition)}>
      <strong>{definition.name}</strong>
      <small>{offer ? "Uncommon" : "Common"}</small>
      <span className="picker-spec">{definition.kind === "freight" ? count(definition.freight_capacity ?? 0) + " cargo" :
        definition.kind === "energy" ? count(definition.power ?? 0) + " MW" : definition.recipes.length + " production options"}</span>
      <span className="picker-available">{offer ? "+" + count(offer.bonus) + "% bonus" :
        definition.kind === "freight" ? elapsed(definition.transit ?? 0) : "MK1"}</span>
      <div className="supply-card-foot"><span>{quoteMoney(price)}</span><button className="btn yellow"
        aria-label={"Buy " + definition.name} disabled={pending || purchased || room < 1 || price > cash}
        onClick={() => setPurchase({ definition, offer })}>{purchased ? "Sold" : "Buy"}</button></div>
    </article>}</HoverInfo>;
  }
  return <section className="v1-workspace supply-workspace">
    <PageHeading title="Industrial Supply" icon={Factory} description="Procurement · Daily rotations · Permanent supply">
      <div className="workspace-metric"><span>Daily reset</span><strong>{Math.floor(resetMinutes / 60)}H {resetMinutes % 60}M</strong></div>
    </PageHeading>
    <div className="supply-tabs">
      <button className="btn" aria-pressed={daily} onClick={() => setDaily(true)}>Daily Supply</button>
      <button className="btn" aria-pressed={!daily} onClick={() => setDaily(false)}>Common Supply</button>
    </div>
    {daily ? <div className="supply-daily-grid">
      {shelves.map(({ heading, offers }) => <section className="supply-gallery" key={heading}>
        <header><h2>{heading}</h2><p>Choose 1 of {offers.length}</p></header>
        <div className="supply-shelf">{offers.map(({ definition, offer }) => offerCard(definition, offer))}</div>
      </section>)}
    </div> : <div className="supply-common">
      <div className="secondary-filters">
        {equipmentCategories.map((name) => <button className={"btn " + (group === name ? "yellow" : "")} key={name}
          aria-pressed={group === name} onClick={() => setGroup(name)}>{name}</button>)}
        <input type="search" placeholder="Search supply…" aria-label="Search supply" value={search} onChange={(event) => setSearch(event.target.value)} />
      </div>
      <div className="picker-card-grid">{definitions.map((definition) => offerCard(definition))}</div>
    </div>}
    {purchase && <SupplyPurchase {...purchase} room={room} cash={cash} pending={pending} close={() => setPurchase(undefined)}
      buy={async (quantity) => {
        const definition = purchase.definition.id;
        if (await perform(purchase.offer ? { type: "buy_daily", definition } : { type: "buy", definition, quantity })) setPurchase(undefined);
      }} />}
  </section>;
}

function SupplyPurchase({ definition, offer, room, cash, pending, buy, close }: {
  definition: CardDefinition; offer?: DailyOffer; room: number; cash: number; pending: boolean;
  buy: (quantity: number) => Promise<void>; close: () => void;
}) {
  const [quantity, setQuantity] = useState(1);
  const price = offer?.price ?? definition.price;
  const max = Math.max(0, Math.min(room, price > 0 ? Math.floor(cash / price) : room, offer ? 1 : room));
  return <Dialog industrial title="Purchase to inventory" onClose={close}
    detail={`${definition.name} · MK1 · ${offer ? "Uncommon" : "Common"}\nUnit price: ${quoteMoney(price)}\nAvailable cash: ${quoteMoney(cash)}\nCards remain in Inventory until manually installed.`}>
    {!offer && <div className="purchase-quantity quantity-choices">
      <label htmlFor="purchase-quantity">Quantity</label>
      <input id="purchase-quantity" aria-label="Purchase quantity" type="number" min={1} max={Math.max(1, max)} value={quantity}
        onChange={(event) => setQuantity(Math.max(1, Math.min(max, Math.floor(event.target.valueAsNumber || 1))))} />
      <button className="btn yellow" type="button" disabled={!max} onClick={() => setQuantity(max)}>Max</button>
    </div>}
    <p className="purchase-total">Total: {quoteMoney(price * quantity)}</p>
    <div className="industrial-actions">
      <button className="btn yellow" disabled={pending || quantity > max} onClick={() => void buy(quantity)}>Purchase to Inventory</button>
      <button className="btn red" autoFocus onClick={close}>No – Cancel</button>
    </div>
  </Dialog>;
}

export function Inventory({ catalog, snapshot, perform, pending }: GameProps) {
  const [category, setCategory] = useState("All");
  const [selected, setSelected] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<number>();
  const [active, setActive] = useState<string>();
  const [operation, setOperation] = useState<"menu" | "install" | "sell" | "quantity" | "clear_route">();
  const [quantity, setQuantity] = useState(1);
  const [target, setTarget] = useState("");
  const used = installedSet(snapshot.state.facilities);
  const cards = inventoryStacks(Object.values(snapshot.state.cards).filter((card) => {
    const definition = catalog.cards[card.definition];
    return !used.has(card.id) && definition && (category === "All" || equipmentCategory(definition) === category);
  })).sort(([a], [b]) => catalog.cards[a.definition]!.name.localeCompare(catalog.cards[b.definition]!.name) || a.mk - b.mk);
  const available = new Set(cards.flat().map((card) => card.id));
  const selection = selected.filter((id) => available.has(id)).sort();
  const activeStack = cards.find(([card]) => card.id === active);
  const first = selection[0] && snapshot.state.cards[selection[0]];
  const definition = first ? catalog.cards[first.definition] : undefined;
  const vehiclesOnly = selection.every((id) => catalog.cards[snapshot.state.cards[id]!.definition]?.kind === "freight");
  const total = selection.reduce((sum, id) => sum + (snapshot.card_quotes[id]?.resale ?? 0), 0);
  const destinations = definition ? snapshot.state.facilities.filter((unit) => compatible(unit, definition))
    .flatMap((unit) => {
      let slotNumber = 0;
      return unit.lines.flatMap((line, track) => line.slots.flatMap((id, slot) => {
        slotNumber += 1;
        return id ? [] : [{
          address: { facility: unit.id, line: track, slot },
          key: unit.id + ":" + track + ":" + slot,
          label: unit.name + " · Slot " + slotNumber,
        }];
      }));
    }) : [];
  const close = () => setOperation(undefined);
  function selectStack(index: number, cardId: string, event: MouseEvent) {
    if (event.shiftKey && anchor !== undefined) {
      const range = cards.slice(Math.min(index, anchor), Math.max(index, anchor) + 1).map(([card]) => card.id);
      setSelected([...new Set([...selection, ...range])]);
    } else if (event.ctrlKey || event.metaKey) {
      const stackIds = cards[index]!.map((card) => card.id);
      const remaining = selection.filter((id) => !stackIds.includes(id));
      setSelected(remaining.length === selection.length ? [...selection, cardId] : remaining);
      setAnchor(index);
    } else {
      setSelected([cardId]);
      setAnchor(index);
    }
  }
  const heading = operation === "install" ? "Install card" : operation === "sell" ? "Sell inventory cards" :
    operation === "quantity" ? "Select quantity" : operation === "clear_route" ? "Reset stored route" : "Inventory actions";
  const detail = operation === "install" ? (destinations.length ? selection.length + " card(s) · " + (definition?.name ?? "") +
    " · Select the first compatible facility and free slot. Installation is free." : "No compatible free slot. Unlock a slot or build a matching facility.") :
    operation === "sell" ? selection.length + " selected card(s) · Proceeds: " + quoteMoney(total) :
    operation === "quantity" ? (activeStack?.length ?? 0) + " available. Other selected stacks are retained." :
    operation === "clear_route" ? "Reset routes for " + selection.length + " available vehicles?" :
      selection.length + " selected card(s) · Right-click preserves your selection.";
  return <section className="v1-workspace inventory-workspace">
    <PageHeading title="Inventory" icon={Box} description="Card Collection / Management" />
    <div className="inventory-tools">
      <select aria-label="Inventory category" value={category} onChange={(event) => {
        setCategory(event.target.value); setSelected([]); setAnchor(undefined);
      }}>{equipmentCategories.map((name) => <option key={name}>{name}</option>)}</select>
      <span title="Only uninstalled cards count toward the Inventory limit.">{snapshot.inventory_count} / {snapshot.inventory_limit} Cards</span>
    </div>
    <div className="inventory-gallery picker-card-grid" onKeyDown={(event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
        event.preventDefault(); setSelected([...available]);
      }
    }}>{cards.map(([card, ...rest], index) => {
      const item = catalog.cards[card.definition]!;
      const picked = [card, ...rest].some((candidate) => selection.includes(candidate.id));
      return <HoverInfo key={card.id} details={() => {
        const key = stackKey(card);
        const owned = Object.values(snapshot.state.cards).filter((candidate) => stackKey(candidate) === key).length;
        return ownedCardInfo(card, item, catalog, snapshot, "inventory", undefined, owned);
      }}>{(hover) =>
      <button {...hover} className="picker-card" data-frame={cardFrame(item)} aria-pressed={picked}
        onClick={(event) => selectStack(index, card.id, event)}
        onContextMenu={(event) => { event.preventDefault(); if (!picked) { setSelected([card.id]); setAnchor(index); }
          setActive(card.id); setOperation("menu"); }}>
        <strong><CardEngraving text={item.name} cell={1.9} /></strong>
        <small><CardEngraving text={"MK" + card.mk + " · " + title(card.rarity)} cell={1.15} /></small>
        <span className="picker-spec"><CardEngraving text={"+" + card.bonus.toFixed(1) + "% bonus"} cell={1.45} centered /></span>
        <span className="picker-available"><CardEngraving text={equipmentCategory(item)} cell={1.12} centered /></span>
        <span className="picker-quantity">×{rest.length + 1}</span>
      </button>}</HoverInfo>;
    })}</div>
    {!cards.length && <Empty title="No Available Cards" detail="Purchase cards in Industrial Supply. Install them when you are ready." />}
    {operation && <Dialog industrial title={heading} detail={detail} onClose={close}>
      {operation === "menu" ? <>
        <div className="machine-actions">
          <button className="btn yellow" onClick={() => { setTarget(destinations[0]?.key ?? ""); setOperation("install"); }}>Install</button>
          <button className="btn red" onClick={() => setOperation("sell")}>Sell</button>
          {vehiclesOnly && <button className="btn v1-blue" onClick={() => setOperation("clear_route")}>Reset Route</button>}
          {activeStack && activeStack.length > 1 && <button className="btn yellow" onClick={() => {
            setQuantity(Math.max(1, activeStack.filter((card) => selection.includes(card.id)).length)); setOperation("quantity");
          }}>Select Quantity</button>}
        </div><div className="industrial-actions"><button className="btn red" autoFocus onClick={close}>No – Cancel</button></div>
      </> : <>
        {operation === "install" && !!destinations.length && <div className="form">
          <select aria-label="Install target" value={target} onChange={(event) => setTarget(event.target.value)}>
            {destinations.map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}</select>
        </div>}
        {operation === "quantity" && activeStack && <div className="form">
          <input aria-label="Select quantity" type="number" min={1} max={activeStack.length} value={quantity}
            onChange={(event) => setQuantity(Math.min(activeStack.length, Math.max(1, Math.floor(event.target.valueAsNumber || 1))))} />
          <div className="quantity-choices">{[1, 5, 10, activeStack.length].map((value, index) =>
            <button className="btn" key={index} disabled={value > activeStack.length} onClick={() => setQuantity(value)}>×{value}</button>)}</div>
        </div>}
        <div className="industrial-actions"><button className="btn yellow" disabled={pending || (operation === "install" && !destinations.some((entry) => entry.key === target))}
          onClick={async () => {
            if (operation === "quantity" && activeStack) {
              const ids = new Set(activeStack.map((card) => card.id));
              setSelected([...selection.filter((id) => !ids.has(id)), ...activeStack.slice(0, quantity).map((card) => card.id)]);
              close();
            } else if (operation === "install") {
              const destination = destinations.find((entry) => entry.key === target);
              if (destination && await perform({ type: "install_inventory", at: destination.address, cards: selection })) { setSelected([]); close(); }
            } else if (operation === "sell" || operation === "clear_route") {
              if (await perform({ type: "inventory_selection", cards: selection, operation,
                expected_total: operation === "sell" ? total : undefined })) { setSelected([]); close(); }
            }
          }}>{operation === "install" ? "Install" : operation === "quantity" ? "Select" : operation === "sell" ? "Yes – Sell" : "Reset Route"}</button>
          <button className="btn red" autoFocus onClick={close}>No – Cancel</button></div>
      </>}
    </Dialog>}
  </section>;
}

interface ContractPicker {
  entries: Resource[];
  used: string[];
  current: string;
  select: (id: string) => void;
}

export function Contracts(props: GameProps) {
  const { snapshot, catalog } = props;
  const [picker, setPicker] = useState<ContractPicker>();
  const close = () => setPicker(undefined);
  return <section className="v1-workspace contracts-workspace">
    <PageHeading title="Contracts" icon={ClipboardList} description="Delivery / Objectives">
      {snapshot.contract_resets.map((end, index) => <div className="workspace-metric" key={index}>
        <span>{index === 0 ? "Daily reset" : "Weekly reset"}</span><strong>{contractDuration(end - snapshot.now)}</strong>
      </div>)}
    </PageHeading>
    <div className="contract-grid" hidden={!!picker}>
      {snapshot.contracts.map((type) => <ContractPanel key={type.id} {...props} type={type} openPicker={setPicker} />)}
    </div>
    {picker && <ResourceBrowser layout="products" heading="Select Contract Product" detail={"Current: " + (picker.current || "Not selected")}
      close={close} searchLabel="Search eligible products" entries={picker.entries} categoryEntries={[]}>
      {(resource) => <ResourceChoice key={resource.id} resource={resource} catalog={catalog} detail="Contract eligible"
        disabled={picker.used.includes(resource.id)} status={picker.used.includes(resource.id) ? "Already selected" : undefined}
        choose={() => { picker.select(resource.id); close(); }} />}
    </ResourceBrowser>}
  </section>;
}

function contractDuration(seconds: number) {
  const total = Math.max(0, Math.floor(seconds / 60));
  const days = Math.floor(total / 1440), hours = Math.floor(total / 60) % 24, minutes = total % 60;
  return days > 0 ? days + "d " + hours + "h" : hours > 0 ? hours + "h " + minutes + "m" : minutes + "m";
}

function ContractPanel({ type, catalog, snapshot, perform, pending, openPicker }: GameProps & {
  type: ContractKind; openPicker: (picker: ContractPicker) => void;
}) {
  const [products, select] = useState<string[]>(Array.from({ length: type.slots }, () => ""));
  const [repeat, setRepeat] = useState(false);
  const [quote, setQuote] = useState<ContractTerms>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const { state } = snapshot;
  const book = state.contracts;
  const active = book.active[type.id];
  const regular = type.id === "regular";
  const timed = type.id === "daily" ? 0 : 1;
  const completed = !regular && snapshot.contract_finished[timed];
  const end = regular ? 0 : snapshot.contract_resets[timed];
  const candidates = snapshot.contract_candidates.map((id) => catalog.resources[id]).filter((item): item is Resource => !!item)
    .sort((a, b) => compareNames(a.name, b.name));
  const valid = candidates.length >= type.slots && products.every((id) => snapshot.contract_candidates.includes(id));
  const readyToQuote = !active && !completed && valid;
  const automatic = active || book.repeat.length ? book.repeat.length > 0 : repeat;
  const priority = book.priorities[type.id] ?? 0;
  const contractTitle = title(type.id) + " Contract";

  useEffect(() => {
    setQuote(undefined);
    setError("");
    if (!readyToQuote) return;
    let current = true;
    void loadContractQuote(type.id, products, false).then((value) => {
      if (current) setQuote(value);
    }).catch((cause: unknown) => { if (current) setError(String(cause)); });
    return () => { current = false; };
  }, [type.id, products, readyToQuote, end, refresh]);

  return <article className="contract-tile material-steel">
    <div className="contract-top"><div><h2>{contractTitle}s</h2>
      <p>{regular ? "Repeatable · No expiration" : "Resets in " + contractDuration(end - snapshot.now)}</p></div>
      {regular && <button className={"btn " + (automatic ? "yellow" : "")} aria-pressed={automatic} disabled={pending}
        title="Automatically accept each new Regular Contract with the same products. Quantities and rewards are recalculated for each new Contract. Cancel stops auto repeat."
        onClick={() => {
          if (active || book.repeat.length) void perform({ type: "contract_repeat", repeat: !automatic });
          else setRepeat(!repeat);
        }}>Auto Repeat</button>}
      <button className="btn" disabled={pending} aria-label={contractTitle + " priority: " + (priority ? "Priority " + priority : "Even")}
        title="Priority 2 first, then Priority 1, then Even. Equal priorities share cargo equally. Cargo already in transit keeps its destination."
        onClick={() => void perform({ type: "contract_priority", kind: type.id, priority: (priority + 1) % 3 })}>
        {priority ? "Priority " + priority : "Even"}</button>
    </div>
    <div className="contract-offer-card">
      <header><strong>{contractTitle} 01</strong><span>{active ? "Active" : completed ? "Completed" : "Available"}</span></header>
      {regular && <p className="contract-auto-status">{active && automatic ? "Auto on · Repeats with the same products" : automatic ?
        book.repeat.length ? "Auto paused · " + (book.last.regular ?? "Waiting") : "Auto selected · Starts when accepted" : "Auto off"}</p>}
      {active ? <ContractProgress contract={active} {...{ catalog, snapshot }} /> :
        <div className="contract-select">
          <h3>Choose Products</h3>
          {candidates.length < type.slots ? <p className="contract-empty">Requires {type.slots} eligible unique products</p> :
            <div className="contract-product-slots" style={{ gridTemplateColumns: "repeat(" + type.slots + ", minmax(0, 1fr))" }}>
              {products.map((product, index) => {
                const item = catalog.resources[product];
                return <button className="contract-product" key={index} disabled={pending || completed} onClick={() => openPicker({
                  entries: candidates, used: products.filter((_, slot) => slot !== index), current: item?.name ?? "",
                  select: (resource) => { select((previous) => previous.map((id, slot) => slot === index ? resource : id)); setQuote(undefined); },
                })}>{item && <Art path={item.asset} />}<strong>{item?.name ?? "Product " + (index + 1)}</strong>
                  <span>{quote?.requirements[product] ? count(quote.requirements[product]) : item ? "Selected" : "−"}</span>
                </button>;
              })}
            </div>}
        </div>}
      <div className="contract-reward-tiles" style={{ gridTemplateColumns: regular ? "1fr 1fr" : "repeat(3, minmax(0, 1fr))" }}
        title="Daily +20% / Weekly +40% over fixed goods value with existing Research. Accepted cash, XP and RP stay fixed. Quantities assume resumed powered chains, clear warehouse space and assigned Freight.">
        <div><strong>${integer(active?.cash ?? quote?.cash ?? 0)}</strong></div>
        <div><strong>XP {integer(active?.xp ?? quote?.xp ?? 0)}</strong></div>
        {!regular && <div><strong>RP +{active?.rp ?? type.rp}</strong></div>}
      </div>
      {error && <p role="alert" className="contract-quote-error">{error}</p>}
      {active ? <button className="btn red contract-action" disabled={pending} onClick={async () => {
        if (await perform({ type: "cancel_contract", kind: type.id })) {
          setRepeat(false); select(Array.from({ length: type.slots }, () => ""));
        }
      }}>Cancel</button> :
        <button className="btn yellow contract-action" disabled={completed || !quote || !valid || pending} onClick={async () => {
          if (!quote) return;
          if (await perform({ type: "accept_contract", kind: type.id, products, repeat: regular && automatic, expected: quote })) setQuote(undefined);
          else setRefresh((value) => value + 1);
        }}>{completed ? "Completed" : "Accept Contract"}</button>}
    </div>
  </article>;
}

function ContractProgress({ contract, catalog, snapshot }: Pick<GameProps, "catalog" | "snapshot"> & { contract: Contract }) {
  return <div className="contract-progress">
    {Object.entries(contract.requirements).map(([id, amount]) => <div className="delivery-row" key={id}>
      <div><span className="resource-row"><Art path={catalog.resources[id]?.asset ?? ""} />{catalog.resources[id]?.name ?? id}</span>
        <strong title={(contract.delivered[id] ?? 0).toFixed(2) + " / " + amount.toFixed(2)}>{count(contract.delivered[id] ?? 0)}/{count(amount)}</strong></div>
      <Meter value={contract.delivered[id] ?? 0} max={amount} label={(catalog.resources[id]?.name ?? id) + " delivered"} />
    </div>)}
    {contract.expires != null && <small>Expires in {elapsed(contract.expires - snapshot.now)}</small>}
  </div>;
}

export function Research(props: GameProps) {
  const { catalog, snapshot, pending, perform } = props;
  const trees = useMemo(() => Object.values(catalog.trees).sort((a, b) => a.order - b.order), [catalog]);
  const [desiredTree, setTree] = useState(trees[0]?.id ?? "");
  const tree = catalog.trees[desiredTree];
  const [specialty, setSpecialty] = useState<string>();
  const [product, setProduct] = useState<Resource>();
  const [confirm, setConfirm] = useState(false);
  const [categoryProducts, setCategoryProducts] = useState<{ selected?: Resource }>();
  const plot = useRef<HTMLDivElement>(null);
  const owned = new Set(snapshot.state.research);
  const nodes = useMemo(() => Object.values(catalog.research).filter((node) => node.tree_id === tree?.id)
    .sort((a, b) => a.row - b.row || a.position - b.position), [catalog, tree?.id]);
  const rows = [...new Set(nodes.map((node) => node.row))];
  const specialists = useMemo(() => Object.values(catalog.specializations).filter((slot) => slot.tree_id === tree?.id), [catalog, tree?.id]);
  const activeSpecialty = specialty ? catalog.specializations[specialty] : undefined;
  const specializationProducts = Object.keys(catalog.domains).filter((id) => "industry." + catalog.domains[id] === tree?.id)
    .map((id) => catalog.resources[id]).filter((item): item is Resource => !!item).sort((a, b) => a.name.localeCompare(b.name));
  const activeNodes = nodes.filter((node) => owned.has(node.id));
  const bonus = activeNodes.reduce((sum, node) => sum + node.effect_value, 0);
  const respecTime = [Math.floor(snapshot.respec_seconds / 3600), Math.floor(snapshot.respec_seconds / 60) % 60, snapshot.respec_seconds % 60]
    .map((value) => String(value).padStart(2, "0")).join(":");
  function productHover(item: ResearchTree, slot?: Specialization): HoverDetails {
    const selected = slot && snapshot.state.specialization[slot.id];
    const products = (item.id === tree?.id ? specializationProducts :
      Object.values(catalog.resources).filter((resource) => "industry." + catalog.domains[resource.id] === item.id)
        .sort((a, b) => a.name.localeCompare(b.name))).filter((resource) => !selected || resource.id === selected);
    return {
      title: item.name + (slot ? " · Specialization" : ""),
      rows: [["Scope", slot ? "Product specialization adds an exact-product value bonus. Choose an eligible product after researching the attached Major." :
        "Industry value research affects the following products and resources."], ["Products", String(products.length)]],
      children: <div className="hover-products">{products.map((resource) => {
        const price = snapshot.sale_prices[resource.id] ?? resource.price;
        const bonus = resource.price > 0 ? (price / resource.price - 1) * 100 : 0;
        return <div key={resource.id}><Art path={resource.asset} />
          <span>{resource.name}<small>Current value bonus: +{count(bonus)}%</small></span></div>;
      })}</div>,
    };
  }
  return <section className="research-layout research-v1">
    <aside className="research-nav">
      <h1>Research &amp;<br />Development</h1>
      <div className="research-tree-links">{["company", "industry"].map((family) => <section key={family}>
        <h2>{family === "company" ? "Company" : "Industries"}</h2>
        {trees.filter((item) => item.family === family).map((item) => {
          const link = (hover?: React.HTMLAttributes<HTMLElement>) => <button {...hover} key={item.id}
            title={hover ? undefined : item.name} data-active={item.id === tree?.id}
            onClick={() => { setTree(item.id); setSpecialty(undefined); setConfirm(false); }}>
            {catalog.resources[item.icon_resource] && <Art path={catalog.resources[item.icon_resource]!.asset} />}
            <span>{item.name}</span></button>;
          return family === "industry" ?
            <HoverInfo key={item.id} interactive details={() => productHover(item)}>{link}</HoverInfo> : link();
        })}
      </section>)}</div>
    </aside>
    <div className="research-content">
      <header className="research-heading">
        <div className="research-heading-copy"><h2>{tree?.name}</h2><p>+{count(bonus * 100)}% {tree?.family === "industry" ? "Domain Value" : nodes[0]?.bonus_label}
          &nbsp;·&nbsp; {activeNodes.length} / {nodes.length} researched
          {!!specialists.length && " · " + specialists.filter((slot) => snapshot.state.specialization[slot.id]).length + " / " + specialists.length + " specialized"}</p></div>
        <button className="btn" onClick={() => setCategoryProducts({})}>Products</button>
        <strong>{integer(snapshot.available_rp)} RP</strong>
        <div className="research-respec"><button className="btn" title="Return all spent RP. Starts a 24-hour respec cooldown; research purchases remain available."
          disabled={pending || snapshot.respec_seconds > 0 || snapshot.state.research_earned === snapshot.available_rp}
          onClick={() => { setSpecialty(undefined); setConfirm(true); }}>
          Full Respec</button>{snapshot.respec_seconds > 0 && <small>Cooldown {respecTime}</small>}</div>
      </header>
      {confirm && <div className="research-review">
        <span>Return all {snapshot.state.research_earned - snapshot.available_rp} spent RP? Effects removed. Reset cooldown: 24 hours.</span>
        <button className="btn yellow" disabled={pending} onClick={async () => { if (await perform({ type: "respec" })) setConfirm(false); }}>Return All RP</button>
        <button className="btn red" onClick={() => setConfirm(false)}>Cancel</button>
      </div>}
      {activeSpecialty ? <ResourceBrowser heading="Select Specialization" close={() => setSpecialty(undefined)}
        detail={activeSpecialty.cost + " RP · +" + count(activeSpecialty.value_bonus * 100) + "% sale value"}
        searchLabel="Search products" entries={specializationProducts}>
        {(entry) => <button className="resource-option" key={entry.id} onClick={() => setProduct(entry)}>
          <span className="resource-option-art"><Art path={entry.asset} /></span><strong>{entry.name}</strong><span>{entry.category}</span>
        </button>}
      </ResourceBrowser> : <div className="research-tree" key={tree?.id}><div className="research-plot" ref={plot}>
        <ResearchConnections plot={plot} nodes={nodes} slots={specialists} owned={owned} />
        {rows.map((row) => {
          const entries = nodes.filter((node) => node.row === row);
          const specialization = specialists.find((slot) => entries.length === 1 && slot.major_node_id === entries[0]?.id);
          const specializedProduct = specialization && snapshot.state.specialization[specialization.id];
          return <div className="research-row" key={row}><div className="research-lanes">{entries.map((node) => {
          const ready = node.prerequisites.every((id) => owned.has(id));
          const completed = owned.has(node.id);
          const supported = ready && snapshot.available_rp >= node.cost;
          const image = node.node_type === "major" && tree ? catalog.resources[tree.icon_resource]?.asset : undefined;
          const nodeButton = (hover?: React.HTMLAttributes<HTMLElement>) => <button {...hover}
            className={"research-node " + (completed ? "researched" : supported ? "research-ready" : "")}
            data-kind={node.node_type} data-graph-node={node.id} key={node.id}
            disabled={pending || completed || !supported}
            title={hover ? undefined : node.description + "\nCost: " + node.cost + " RP" +
              (!ready ? "\nRequires: " + node.prerequisites.map((id) => catalog.research[id]?.name ?? id).join(", ") : "")}
            onClick={() => void perform({ type: "research", node: node.id })}>
            <span className="research-node-kind">{node.node_type === "major" ? "Major / " + node.name : "Research"}</span>
            <Art path={image ?? "v1/research-generic.png"} />
            <strong>+{count(node.effect_value * 100)}%</strong><span>{node.bonus_label}</span>
            <small>{completed ? "Researched" : !ready ? "Locked / Prerequisites" :
              snapshot.available_rp < node.cost ? "Ready / Need " + node.cost + " RP" : "Available / " + node.cost + " RP"}</small>
          </button>;
          return tree?.family === "industry" ?
            <HoverInfo key={node.id} interactive details={() => productHover(tree)}>{nodeButton}</HoverInfo> : nodeButton();
        })}</div>
          <div className="research-specialization-lane">{specialization && tree &&
            <HoverInfo interactive details={() => productHover(tree, specialization)}>{(hover) =>
            <button {...hover} className="research-specialization" data-graph-node={specialization.id}
            disabled={!owned.has(specialization.major_node_id) || !!specializedProduct} onClick={() => setSpecialty(specialization.id)}>
            <span>Specialization</span><strong>{specializedProduct ? catalog.resources[specializedProduct]?.name : "Select Product"}</strong>
            <span>+{count(specialization.value_bonus * 100)}% Sale Value</span><small>{specializedProduct ? "Unlocked" : specialization.cost + " RP"}</small>
          </button>}</HoverInfo>}</div></div>;
        })}
        <p className="research-end">End of Research Tree</p>
      </div></div>}
    </div>
    {categoryProducts && <Dialog industrial wide title="Research products" detail={categoryProducts.selected ?
      categoryProducts.selected.name + " · " + categoryProducts.selected.category : specializationProducts.length + " products in " + tree?.name}
      onClose={() => setCategoryProducts(undefined)}>
      <ResourceBrowser heading="Research Products" close={() => setCategoryProducts(undefined)} searchLabel="Search products" entries={specializationProducts}>
        {(item) => <button className="resource-option" key={item.id} onClick={() => setCategoryProducts({ selected: item })}>
          <span className="resource-option-art"><Art path={item.asset} /></span><strong>{item.name}</strong><span>{item.category}</span><span>Research Category</span>
        </button>}
      </ResourceBrowser>
    </Dialog>}
    {product && activeSpecialty && <Dialog industrial title="Confirm Specialization" detail={product.name + " · " + activeSpecialty.cost + " RP"}
      onClose={() => setProduct(undefined)}>
      <div className="industrial-actions"><button className="btn yellow" disabled={pending || snapshot.available_rp < activeSpecialty.cost}
        onClick={async () => {
          if (await perform({ type: "specialize", slot: activeSpecialty.id, resource: product.id })) {
            setProduct(undefined); setSpecialty(undefined);
          }
        }}>Confirm</button><button className="btn red" onClick={() => setProduct(undefined)}>Cancel</button></div>
    </Dialog>}
  </section>;
}

const sampleCompanies = [
  { name: "Atlas Foundry", level: 37, earnings: 186500, xp: 7200 }, { name: "Northstar Steel", level: 28, earnings: 132750, xp: 2900 },
  { name: "Copperline Works", level: 22, earnings: 98400, xp: 4100 }, { name: "Coal Harbor Inc.", level: 18, earnings: 75250, xp: 1350 },
  { name: "Founders Union", level: 14, earnings: 54300, xp: 3050 }, { name: "Orepath Systems", level: 11, earnings: 42800, xp: 900 },
  { name: "Starter Grid", level: 6, earnings: 12600, xp: 1100 },
];
const producedUnits = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function Leaderboard({ snapshot, catalog, openProfile }: GameProps & { openProfile: OpenProfile }) {
  const [metric, setMetric] = useState<"level" | "earnings" | "production">("level");
  const [product, setProduct] = useState("iron_ore");
  const [picker, setPicker] = useState(false);
  const [search, setSearch] = useState("");
  const [located, setLocated] = useState<number>();
  const [searchStatus, setSearchStatus] = useState("");
  const highlightTimer = useRef<number>(0);
  const { state } = snapshot;
  const own = { name: state.company_name === "ZERO INDUSTRIES" ? "Your Company" : state.company_name,
    level: state.level, earnings: state.earnings, xp: state.xp, own: true };
  const rows = metric === "production" ? [own] : [...sampleCompanies.map((row) => ({ ...row, own: false })), own]
    .sort((a, b) => b[metric] - a[metric] || (metric === "level" ? b.xp - a.xp : b.level - a.level) || a.name.localeCompare(b.name));
  useEffect(() => () => window.clearTimeout(highlightTimer.current), []);

  function row(company: typeof own, rank: number, pinned = false) {
    const rankTitle = company.own ? snapshot.title : companyTitle(company.level);
    return <article className="ranking-row" data-pinned={pinned} data-located={rank === located} id={"ranking-" + rank} key={rank}>
      <span className="rank-label">#{rank}</span>
      <div className="rank-company">
        <strong>{company.name}</strong>
        <small><b>{rankTitle}</b> Level {company.level} {pinned && <b>You</b>}</small>
        <CompanyBadge level={company.level} className="rank-company-badge" />
      </div>
      <div className="rank-value"><strong>{metric === "earnings" ? "$" + integer(company.earnings) : metric === "level" ?
        "Level " + company.level : producedUnits.format(state.produced[product] ?? 0) + " produced"}</strong>
        <small>{metric === "earnings" ? `Level ${company.level} · ${rankTitle}` : "$" + integer(company.earnings) + " total"}</small></div>
      <button className="btn" aria-label={"Open profile for " + company.name}
        onClick={() => openProfile(company.own ? undefined : demoPlayerProfile(company.name, company.level, company.earnings))}>Profile</button>
    </article>;
  }
  return <section className="v1-workspace leaderboard-workspace">
    <PageHeading title="Leaderboard" icon={Trophy} description="Global Rankings / Company Dominance" />
    <div className="ranking-switch">
      <span>Ranking Metric</span>
      {(["level", "earnings", "production"] as const).map((key) => <button key={key} className={"btn " + (metric === key ? "yellow" : "")}
        aria-pressed={metric === key} onClick={() => { setMetric(key); setPicker(false); setLocated(undefined); setSearchStatus("");
          const scroll = document.querySelector(".ranking-scroll"); if (scroll) scroll.scrollTop = 0; }}>
        {{ level: "Company Level", earnings: "Total Earnings", production: "Production" }[key]}</button>)}
      <form onSubmit={(event) => {
        event.preventDefault();
        const query = search.trim().toLowerCase();
        window.clearTimeout(highlightTimer.current);
        setLocated(undefined);
        setSearchStatus("");
        if (!query) return;
        const match = /^(?:#\s*|rank\s+)?([0-9]+)$/.exec(query);
        const rank = match ? Number(match[1]) : rows.map((company, index) => ({ name: company.name.toLowerCase(), rank: index + 1 }))
          .filter(({ name }) => name.includes(query)).sort((a, b) => Number(a.name !== query) - Number(b.name !== query) ||
            Number(!a.name.startsWith(query)) - Number(!b.name.startsWith(query)) || a.rank - b.rank)[0]?.rank ?? 0;
        const company = rows[rank - 1];
        if (!company) { setSearchStatus("No match / rank"); return; }
        setLocated(rank);
        setSearchStatus(company.own ? "Your company" : "Found #" + rank);
        if (!company.own) document.getElementById("ranking-" + rank)?.scrollIntoView({ block: "center" });
        highlightTimer.current = window.setTimeout(() => setLocated(undefined), 2200);
      }}><input type="search" aria-label="Search company or rank" placeholder="Search company or rank"
        value={search} onChange={(event) => { setSearch(event.target.value); setSearchStatus(""); }} />
        <span role="status">{searchStatus}</span></form>
    </div>
    {metric === "production" && <button className="btn production-rank-picker" onClick={() => setPicker(true)}>
      {product === "iron_ore" ? "Select Product / Industry" : catalog.resources[product]?.name + " · Select Product / Industry"}</button>}
    <div className="ranking-board">
      <div className="ranking-scroll">{rows.map((company, index) => !company.own && row(company, index + 1))}</div>
      {row(own, rows.findIndex((company) => company.own) + 1, true)}
    </div>
    {picker && <Dialog industrial wide title="Product production rankings"
      detail="Cumulative accepted production. Local company data until a server is connected." onClose={() => setPicker(false)}>
      <ResourceBrowser heading="Select Product" detail={"Current: " + catalog.resources[product]?.name} close={() => setPicker(false)}
      searchLabel="Search products" entries={Object.values(catalog.resources).sort((a, b) => a.name.localeCompare(b.name))}>
      {(resource) => <button className="resource-option" key={resource.id} onClick={() => { setProduct(resource.id); setPicker(false); }}>
        <span className="resource-option-art"><Art path={resource.asset} /></span><strong>{resource.name}</strong><span>{resource.category}</span><span>Cumulative Production</span>
      </button>}
      </ResourceBrowser>
    </Dialog>}
  </section>;
}
