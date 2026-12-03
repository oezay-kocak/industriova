import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { Pencil } from "lucide-react";
import { count, elapsed, pct, title } from "./format";
import { Art, Dialog, Empty } from "./Ui";
import { CardEngraving } from "./CardEngraving";
import { V1Marking } from "./V1Marking";
import { cardFrame, compatible, displaySlot, InstallPicker, ProductionPicker, quoteMoney, RoutePicker } from "./BoardPickers";
import { BoardResourceDrawer } from "./GlobalResources";
import { ProductionGuide } from "./ProductionGuide";
import { HoverInfo } from "./HoverInfo";
import { ownedCardInfo } from "./CardInfo";
import type { Address, Board, BuildQuote, Card, DragSource, Facility, GameProps, MachineTemplate, Tab } from "./types";

type Panel = { mode: "guide"; resource?: string } | { mode: "install"; at: Address; slots: Address[] } |
  { mode: "production" | "route"; card: string; cards: string[] };
type Overlay = "build" | "rename" | "manage" | "upgrade" | "sell-card" | "card-actions" | "line-actions" | "paste" | "move-blocked";
type DragMode = "move" | "swap" | "invalid";
const cardDragType = "application/x-industriova-card-selection";
const facilityDragType = "application/x-industriova-building-order";
const labels = {
  resources: { title: "Resources", detail: "Operations / Sites", build: "Develop Site", track: "Sector" },
  factory: { title: "Factory", detail: "Operations / Halls", build: "Build Hall", track: "Line" },
  energy: { title: "Energy", detail: "Operations / Plants", build: "Build Plant", track: "Block" },
  freight: { title: "Freight", detail: "Facilities", build: "Build Facility", track: "Fleet" },
} as const;
const buildingArt: Record<string, string> = {
  "machine.extractor": "machines/extractor.webp",
  "machine.drilling": "machines/drilling_rig.webp",
  "machine.agriculture": "machines/agriculture.webp",
  garage_depot: "freight/truck.webp",
  rail_station: "freight/train.webp",
  harbor: "freight/ship.webp",
  airport: "freight/aircraft.webp",
};
const freightTracks: Record<string, string> = { rail_station: "Rail Line", harbor: "Shipping Line", airport: "Air Route" };
const slotKey = (at: Address) => at.line + ":" + at.slot;
const numbered = (number: number) => String(number).padStart(2, "0");
function compactRate(amount: number) {
  const unit = ([[1e12, "T"], [1e9, "B"], [1e6, "M"], [1000, "K"]] as const).find(([scale]) => amount >= scale);
  if (unit) return Number((amount / unit[0]).toPrecision(3)) + unit[1] + "/min";
  return (amount > 0 && amount < .01 ? String(Number(amount.toPrecision(3))) : count(amount)) + "/min";
}
interface Props extends GameProps {
  board: Board; go: (tab: Tab, supplyBoard?: Board) => void; unlockFocus?: string;
  clipboard: MachineTemplate[]; onCopy: (cards: MachineTemplate[]) => void;
}

export function BoardView(props: Props) {
  const { board, snapshot, catalog, perform, pending, clipboard, onCopy } = props;
  const [selected, select] = useState("");
  const [beforeBuild, setBeforeBuild] = useState<string[]>();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [overlay, setOverlay] = useState<Overlay | null>(
    board === "resources" && !props.unlockFocus && !snapshot.state.starter_claimed && !snapshot.state.facilities.some((unit) => unit.board === "resources") ? "build" : null,
  );
  const drag = useRef<DragSource[]>([]);
  const draggedFacility = useRef<string | undefined>(undefined);
  const [facilityInsertAt, setFacilityInsertAt] = useState<number>();
  const [dropTarget, setDropTarget] = useState<{ slots: string[]; mode: DragMode; count: number }>();
  const [moveProblem, setMoveProblem] = useState("");
  const [focusedLine, setFocusedLine] = useState<number>();
  const [pasteLine, setPasteLine] = useState<number>();
  const [notice, setNotice] = useState("");
  const bandStart = useRef<{ x: number; y: number } | null>(null);
  const [band, setBand] = useState<{ left: number; top: number; width: number; height: number }>();
  const [selection, setSelection] = useState<Address[]>([]);
  const [anchor, setAnchor] = useState<Address>();
  const [includeCards, setIncludeCards] = useState(false);
  const [sellFacility, setSellFacility] = useState(false);
  const [resourceDrawer, setResourceDrawer] = useState(false);
  const [upgradeIds, setUpgradeIds] = useState<string[]>([]);
  const info = labels[board];
  const units = snapshot.state.facilities.filter((unit) => unit.board === board);
  const unit = units.find((entry) => entry.id === selected) ?? units[0];
  const order = snapshot.state.building_order[board];
  const ranks = new Map(order?.map((id, index) => [id, index]));
  const listedUnits = order
    ? [...units].sort((a, b) => (ranks.get(a.id) ?? order.length) - (ranks.get(b.id) ?? order.length))
    : units;
  const canReorder = board !== "energy" && listedUnits.length > 1 && !pending;
  const choices = snapshot.build.filter((entry) => entry.board === board);
  const firstChoice = choices[0];
  const buildPrice = Math.min(...choices.map((choice) => choice.price));
  const starter = board === "resources" && !unit && !snapshot.state.starter_claimed;
  const lineQuote = unit && snapshot.facility_quotes[unit.id];
  const saleQuote = includeCards ? lineQuote?.resale_with_cards : lineQuote?.resale;
  const shipments = snapshot.state.shipments.filter((ship) => ship.facility === unit?.id);
  const [sellRate, contractRate, consortiumRate] = (unit && snapshot.resource_overview.freight_facilities[unit.id]) || [0, 0, 0] as const;
  const freightRates = [sellRate, contractRate, consortiumRate, sellRate + contractRate + consortiumRate];
  const freightLabels = ["Sell", "Contract", "Consortium", "Total"];
  const slots = unit?.lines.flatMap((line, row) => line.slots.map((_, slot) => ({ facility: unit.id, line: row, slot }))) ?? [];
  const selectedKeys = new Set(selection.map(slotKey));
  const cardAt = (at: Address) => unit?.lines[at.line]?.slots[at.slot];
  const selectedPositions = slots.filter((at) => selectedKeys.has(slotKey(at)) && !!cardAt(at));
  const selectedCards = selectedPositions.map((at) => cardAt(at)!);
  const selectedEmpty = selection.filter((at) => unit?.lines[at.line]?.slots[at.slot] === null);
  const selectedBusy = shipments.some((ship) => selectedCards.includes(ship.card));
  const selectedPaused = selectedCards.every((id) => snapshot.state.cards[id]?.paused);
  const saleTotal = selectedCards.reduce((sum, id) => sum + (snapshot.card_quotes[id]?.resale ?? 0), 0);
  const pasteFree = pasteLine == null ? 0 : unit?.lines[pasteLine]?.slots.filter((id) => id === null).length ?? 0;
  const pastePrice = Math.round(100 * clipboard.reduce((sum, card) => sum + (catalog.cards[card.definition]?.price ?? 0), 0)) / 100;
  const pasteCompatibilityProblem = clipboard.some((card) => !unit || !catalog.cards[card.definition] ||
    !compatible(unit, catalog.cards[card.definition]!)) ? "Templates require a compatible facility." :
    clipboard.some((card) => card.recipe && !snapshot.unlocked.includes(card.recipe)) ? "Copied recipe must be unlocked at the destination." : "";
  const pasteProblems = pasteCompatibilityProblem ? [pasteCompatibilityProblem] : [
    clipboard.length > pasteFree ? "Not enough free slots." : "",
    pastePrice > snapshot.state.cash ? "Insufficient cash." : "",
  ].filter(Boolean);
  const installedCards = unit?.lines.flatMap((line) => line.slots.filter((id): id is string => id !== null)) ?? [];
  const panelCard = panel && "card" in panel ? snapshot.state.cards[panel.card] : undefined;
  const closePanel = () => setPanel(null);
  const closeOverlay = () => setOverlay(null);

  useEffect(() => {
    if (!beforeBuild) return;
    const created = units.find((entry) => !beforeBuild.includes(entry.id));
    if (created) {
      select(created.id);
      setBeforeBuild(undefined);
    }
  }, [beforeBuild, units]);

  function chooseUnit(id: string) {
    select(id);
    setSelection([]);
    setAnchor(undefined);
    setFocusedLine(undefined);
    setNotice("");
    setPanel(null);
    setResourceDrawer(false);
  }

  function beginFacilityDrag(event: DragEvent, id: string) {
    if (!canReorder) {
      event.preventDefault();
      return;
    }
    draggedFacility.current = id;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(facilityDragType, id);
  }

  function endFacilityDrag() {
    draggedFacility.current = undefined;
    setFacilityInsertAt(undefined);
  }

  function facilityDropIndex(event: DragEvent<HTMLDivElement>) {
    if (!canReorder || !draggedFacility.current || !event.dataTransfer.types.includes(facilityDragType)) return;
    const index = Array.from(event.currentTarget.children).findIndex((item) => {
      const box = item.getBoundingClientRect();
      return event.clientY <= box.top + box.height / 2;
    });
    return index === -1 ? listedUnits.length : index;
  }

  async function dropFacility(event: DragEvent<HTMLDivElement>) {
    const index = facilityDropIndex(event);
    const id = draggedFacility.current;
    endFacilityDrag();
    if (index == null || !id || event.dataTransfer.getData(facilityDragType) !== id) return;
    event.preventDefault();
    const ids = listedUnits.map((entry) => entry.id);
    const from = ids.indexOf(id);
    const to = index > from ? index - 1 : index;
    if (from < 0 || from === to) return;
    ids.splice(from, 1);
    ids.splice(to, 0, id);
    if (await perform({ type: "reorder_facilities", board, facilities: ids })) {
      setNotice("Building order updated.");
    }
  }

  async function build(quote: BuildQuote) {
    setBeforeBuild(units.map((entry) => entry.id));
    if (await perform({ type: "build", board, family: quote.family })) {
      setSelection([]);
      setPanel(null);
      closeOverlay();
    } else setBeforeBuild(undefined);
  }

  function buildClicked() {
    if (board === "factory" || board === "energy") {
      if (firstChoice) void build(firstChoice);
    } else setOverlay("build");
  }

  function selectSlot(event: MouseEvent, at: Address, filled: boolean) {
    setFocusedLine(at.line);
    const same = selectedKeys.has(slotKey(at));
    const index = slots.findIndex((entry) => slotKey(entry) === slotKey(at));
    const from = anchor ? slots.findIndex((entry) => slotKey(entry) === slotKey(anchor)) : -1;
    if (event.shiftKey && from >= 0) {
      const range = slots.slice(Math.min(from, index), Math.max(from, index) + 1);
      setSelection(event.ctrlKey || event.metaKey ? [...selection, ...range.filter((entry) => !selectedKeys.has(slotKey(entry)))] : range);
      return;
    }
    setAnchor(at);
    if (event.ctrlKey || event.metaKey) {
      setSelection(same ? selection.filter((entry) => slotKey(entry) !== slotKey(at)) : [...selection, at]);
      return;
    }
    if (!same) setSelection([at]);
    if (!filled && !event.shiftKey) setPanel({ mode: "install", at, slots: same ? selectedEmpty : [at] });
  }

  function beginDrag(event: DragEvent, at: Address, card: string) {
    const sources = selectedKeys.has(slotKey(at)) ? selectedPositions.map((at) => ({ at, card: cardAt(at)! })) : [{ at, card }];
    if (pending) {
      event.preventDefault();
      return;
    }
    setFocusedLine(at.line);
    if (!selectedKeys.has(slotKey(at))) { setSelection([at]); setAnchor(at); }
    if (sources.some(({ card }) => shipments.some((ship) => ship.card === card))) {
      event.preventDefault();
      explainMoveProblem("Wait for every selected delivery to arrive before moving this group.");
      return;
    }
    event.dataTransfer.setData(cardDragType, String(sources.length));
    event.dataTransfer.effectAllowed = "move";
    drag.current = sources;
  }

  function explainMoveProblem(message: string) {
    setMoveProblem(message);
    setOverlay("move-blocked");
  }

  function endDrag() {
    drag.current = [];
    setDropTarget(undefined);
  }

  function dropPlan(at: Address) {
    const sources = drag.current;
    const start = slots.findIndex((slot) => slotKey(slot) === slotKey(at));
    const targets = start < 0 ? [] : slots.slice(start, start + sources.length);
    const busy = new Set(shipments.map((ship) => ship.card));
    const problem = targets.length !== sources.length ? "Not enough unlocked target slots." :
      sources.some((source) => cardAt(source.at) !== source.card) ? "The source positions changed. Start a new drag." :
      sources.some(({ card }) => busy.has(card)) || targets.some((slot) => busy.has(cardAt(slot) ?? "")) ?
        "A source or counterpart has a reserved delivery. Wait for arrival before moving it." : "";
    const swaps = targets.some((slot) => cardAt(slot) && !sources.some(({ card }) => card === cardAt(slot)));
    const mode: DragMode = pending || problem ? "invalid" : swaps ? "swap" : "move";
    return { targets, mode, problem };
  }

  function dragOver(event: DragEvent, at: Address) {
    if (!drag.current.length || !event.dataTransfer.types.includes(cardDragType)) return;
    event.preventDefault();
    const { targets, mode } = dropPlan(at);
    // Deliver the drop event even on a red target so the dialog can explain the rejection.
    event.dataTransfer.dropEffect = "move";
    const keys = targets.length ? targets.map(slotKey) : [slotKey(at)];
    setDropTarget((previous) => previous?.mode === mode && previous.slots[0] === keys[0] ? previous :
      { slots: keys, mode, count: drag.current.length });
  }

  async function drop(event: DragEvent, at: Address) {
    if (!drag.current.length || !event.dataTransfer.types.includes(cardDragType)) return;
    event.preventDefault();
    const sources = drag.current;
    const { targets, problem } = dropPlan(at);
    endDrag();
    if (pending) return;
    if (problem) { explainMoveProblem(problem); return; }
    if (sources.every((source, index) => slotKey(source.at) === slotKey(targets[index]!))) return;
    if (await perform({ type: "move_selection", sources, to: at })) {
      setSelection(targets);
      setAnchor(at);
      setFocusedLine(at.line);
    }
  }

  function startBand(event: PointerEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    const track = target.closest<HTMLElement>(".track-scroll");
    if (!track || event.pointerType !== "mouse" || event.button !== 0 || target.closest("button, .machine-card")) return;
    const bounds = track.getBoundingClientRect();
    if (event.clientX >= bounds.left + track.clientWidth || event.clientY >= bounds.top + track.clientHeight) return;
    bandStart.current = { x: event.clientX, y: event.clientY };
    track.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function bandRect(event: PointerEvent) {
    const start = bandStart.current;
    return start && { left: Math.min(start.x, event.clientX), top: Math.min(start.y, event.clientY),
      width: Math.abs(start.x - event.clientX), height: Math.abs(start.y - event.clientY) };
  }

  function finishBand(event: PointerEvent<HTMLDivElement>) {
    const rect = bandRect(event);
    if (!rect) return;
    const viewport = event.currentTarget.querySelector(".track-scroll")!.getBoundingClientRect();
    const picked = new Set([...event.currentTarget.querySelectorAll<HTMLElement>("[data-position]")].filter((element) => {
      if (rect.width < 3 && rect.height < 3) return false;
      const box = element.getBoundingClientRect();
      return Math.max(box.left, viewport.left) < Math.min(box.right, viewport.right, rect.left + rect.width) &&
        Math.min(box.right, viewport.right) > rect.left &&
        Math.max(box.top, viewport.top) < Math.min(box.bottom, viewport.bottom, rect.top + rect.height) &&
        Math.min(box.bottom, viewport.bottom) > rect.top;
    }).map((element) => element.dataset.position));
    const matching = slots.filter((at) => picked.has(slotKey(at)) || (event.ctrlKey || event.metaKey) && selectedKeys.has(slotKey(at)));
    setSelection(matching);
    setAnchor(matching[0]);
    cancelBand();
  }

  function cancelBand() {
    bandStart.current = null;
    setBand(undefined);
  }

  function upgrade(cards: string[]) {
    setUpgradeIds(cards.filter((id) => snapshot.card_quotes[id]?.upgrade != null));
    setOverlay("upgrade");
  }

  function configure(card: string, cards: string[]) {
    setPanel({ mode: board === "freight" ? "route" : "production", card, cards });
    closeOverlay();
  }

  async function cardOperation(operation: "pause" | "resume" | "return" | "sell" | "clear_route") {
    if (await perform({ type: "card_selection", at: selectedPositions, operation })) {
      if (operation === "return" || operation === "sell") setSelection([]);
      closeOverlay();
    }
  }

  function copySelection(wholeLine = false) {
    const ids = !wholeLine && selectedCards.length ? selectedCards :
      focusedLine == null ? [] : unit?.lines[focusedLine]?.slots.filter((id): id is string => !!id) ?? [];
    if (!ids.length) { setNotice("Focus a populated line or select machines first."); closeOverlay(); return; }
    onCopy(ids.map((id) => {
      const { definition, recipe, paused, route } = snapshot.state.cards[id]!;
      return { definition, recipe, paused, route };
    }));
    setNotice(ids.length + " machine templates copied.");
    closeOverlay();
  }

  function requestPaste(line = focusedLine) {
    if (!clipboard.length || line == null || !unit?.lines[line]?.slots.length) {
      setNotice(clipboard.length ? "Focus an unlocked target line first." : "Copy machines or a populated line first.");
      return;
    }
    setPasteLine(line);
    setOverlay("paste");
  }

  function shortcuts(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.repeat || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) ||
      overlay || panel || props.unlockFocus || (event.target as HTMLElement).closest("input, textarea, select, [contenteditable], dialog")) return;
    const key = event.key.toLowerCase();
    if (key === "c" || key === "v") {
      event.preventDefault();
      if (key === "c") copySelection();
      else requestPaste();
    }
  }

  const picker = props.unlockFocus || panel?.mode === "guide" ?
    <ProductionGuide {...props} initialResource={panel?.mode === "guide" ? panel.resource : undefined} initialUnlock={props.unlockFocus}
      close={() => { if (props.unlockFocus) props.go(board); else closePanel(); }} /> :
    unit && panel && (panel.mode === "install" ?
    <InstallPicker {...props} unit={unit} at={panel.at} slots={panel.slots} close={closePanel} /> :
    panel.mode === "production" && panelCard ? <ProductionPicker {...props} card={panelCard} cards={panel.cards} primary={board === "resources"} close={closePanel} /> :
    panel.mode === "route" && panelCard ? <RoutePicker {...props} card={panelCard} cards={panel.cards} close={closePanel} /> : null);
  return <section className={"board-layout board-" + board} onKeyDown={shortcuts}>
    <span className="board-sr-status" role="status">{notice}</span>
    <aside className="board-menu">
      <div className="board-menu-title"><h1>{info.title}</h1><p>{info.detail}</p></div>
      <div className="site-list" aria-label={info.detail}
        onDragOver={(event) => {
          const index = facilityDropIndex(event);
          if (index == null) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setFacilityInsertAt(index);
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFacilityInsertAt(undefined);
        }}
        onDrop={(event) => void dropFacility(event)}>
        {listedUnits.map((entry, index) => {
          const activeLines = entry.lines.filter((line) => line.slots.length);
          const total = activeLines.reduce((sum, line) => sum + line.slots.length, 0);
          const installed = activeLines.reduce((sum, line) => sum + line.slots.filter(Boolean).length, 0);
          const secondary = board === "freight" ? snapshot.state.shipments.filter((row) => row.facility === entry.id).length : activeLines.length;
          const label = board === "freight" ? "shipment" : info.track.toLowerCase();
          return <button className={"site-item " + (unit?.id === entry.id ? "selected" : "")} key={entry.id}
            title={canReorder ? entry.name + "\nDrag up or down to change the order" : entry.name}
            draggable={canReorder}
            data-insert-before={facilityInsertAt === index || undefined}
            data-insert-after={(index === listedUnits.length - 1 && facilityInsertAt === listedUnits.length) || undefined}
            onDragStart={(event) => beginFacilityDrag(event, entry.id)} onDragEnd={endFacilityDrag}
            aria-pressed={unit?.id === entry.id} onClick={() => chooseUnit(entry.id)}
            onContextMenu={(event) => { event.preventDefault(); chooseUnit(entry.id); setIncludeCards(false); setSellFacility(false); setOverlay("manage"); }}>
            <strong>{entry.name}</strong><small>{installed} / {total} {total === 1 ? "slot" : "slots"} · {secondary} {label}{secondary === 1 ? "" : "s"}</small>
          </button>;
        })}
      </div>
      <button className="btn yellow side-build" onClick={buildClicked}
        disabled={pending || !choices.length || (board !== "freight" && snapshot.state.cash < buildPrice)}>
        {board === "resources" ? "Build Site" : info.build + (board !== "freight" && Number.isFinite(buildPrice) ? " ($" + buildPrice.toFixed(2) + ")" : "")}
      </button>
    </aside>
    {picker || <div className="board-face" data-empty={!unit} onPointerDown={startBand}
      onPointerMove={(event) => { if (bandStart.current) setBand(bandRect(event) ?? undefined); }}
      onPointerUp={finishBand} onPointerCancel={cancelBand} onLostPointerCapture={cancelBand}
      onDragLeave={(event) => {
        const target = (event.target as HTMLElement).closest("[data-position]");
        if (target && (!(event.relatedTarget instanceof Node) || !target.contains(event.relatedTarget))) setDropTarget(undefined);
      }}>
      {band && <div className="slot-selection-band" style={band} />}
      {!unit ? <div className="board-empty"><Empty title={starter ? "Choose Your Starting Site" :
        board === "resources" ? "No Resource Sites" : "No Facilities"}
        detail={starter ? "Choose Mining, Drilling or Agriculture. Your first site is free." : board === "resources" ? "Build a site to start resource production." : "Build a facility to get started."}>
        <button className="btn" onClick={buildClicked} disabled={pending || !choices.length}>{starter ? "Choose Starting Site" : board === "resources" ? "Build Site" : info.build}</button>
      </Empty></div> : <>
        <div className="board-head">
          <div className="board-head-label">
            <h2 title={unit.name}>{unit.name}</h2>
            <button className="rename-building" title="Rename building" aria-label="Rename building" onClick={() => setOverlay("rename")}><Pencil size={18} /></button>
          </div>
          <div className="board-head-actions">
            {board === "freight" && <div className="freight-overview" title={[
              `${installedCards.length}/${slots.length} slots; ${shipments.length} active shipments`,
              ...freightRates.map((value, index) => freightLabels[index] + ": " + value + " units/min"),
              `Observed: ${count(snapshot.resource_overview.observing)}/60 simulation seconds`,
              "Completed deliveries only; 1-second buckets, 60-second rolling window.",
              ...(snapshot.resource_overview.measuring ? ["Measuring… Rates are normalized from the observed time."] : []),
            ].join("\n")}>
              {freightRates.map((value, index) => <span key={freightLabels[index]}>{freightLabels[index]} {compactRate(value)}</span>)}
            </div>}
            <button className={"btn " + (unit.paused ? "yellow" : "red")} disabled={pending}
              onClick={() => void perform({ type: "pause_facility", facility: unit.id })}>{unit.paused ? "Resume" : "Pause"}</button>
            {board !== "energy" && <button className="btn v1-upgrade" title="Upgrade all machines in this building" aria-label="Upgrade all cards"
              disabled={pending || !installedCards.some((id) => snapshot.card_quotes[id]?.upgrade != null)}
              onClick={() => upgrade(installedCards)} />}
            {board !== "freight" && <>
              <button className="btn yellow board-guide-action" onClick={() => setPanel({ mode: "guide" })}>Production Guide</button>
              {board !== "factory" && <button className="btn board-resources-action" aria-pressed={resourceDrawer} onClick={() => setResourceDrawer(!resourceDrawer)}>Resources</button>}
              <div className="board-kpi"><span>Energy</span><strong>{snapshot.state.consumed.toFixed(1)}/{snapshot.state.generated.toFixed(1)} MW</strong></div>
              <div className="board-kpi"><span>Revenue</span><strong>$0/min</strong></div>
            </>}
          </div>
        </div>
        <TrackScroller key={unit.id} freight={board === "freight"}>
          {Array.from({ length: Math.max(unit.lines.length,
            lineQuote && lineQuote.locked_lines[lineQuote.next_line] != null ? lineQuote.next_line + 1 : 0) }, (_, lineIndex) => {
            const line = unit.lines[lineIndex];
            const trackTitle = (board === "freight" ? freightTracks[unit.family] ?? info.track : info.track) + " " + numbered(lineIndex + 1);
            if (!line?.slots.length) {
              const price = lineQuote?.locked_lines[lineIndex];
              if (price == null || lineIndex !== lineQuote?.next_line) return null;
              return <article className="production-line locked-line" key={lineIndex}>
                <header className="line-head"><strong className="line-label"><V1Marking face="slot" text={trackTitle} /></strong><span className="line-indicator"><span className="engraving-text">Idle</span></span></header>
                <button className="btn yellow unlock-track" disabled={pending || lineQuote?.line == null || snapshot.state.cash < price}
                  title={"Unlock next line · " + quoteMoney(price)}
                  onClick={() => void perform({ type: "expand_line", facility: unit.id, line: lineIndex, expected_cost: price })}>Unlock {quoteMoney(price)}</button>
              </article>;
            }
            const live = !unit.paused && !line.paused;
            return <article className="production-line" key={lineIndex}
              onFocus={() => setFocusedLine(lineIndex)} onPointerDown={() => setFocusedLine(lineIndex)}
              onContextMenu={(event) => {
                if (event.defaultPrevented) return;
                event.preventDefault();
                setFocusedLine(lineIndex);
                setOverlay("line-actions");
              }}>
              <header className="line-head">
                <strong className="line-label"><V1Marking face="slot" text={trackTitle} /></strong>
                <button className={"btn " + (line.paused ? "yellow" : "red")} aria-label={(line.paused ? "Resume" : "Pause") + " " + trackTitle}
                  disabled={pending} onClick={() => void perform({ type: "pause_line", facility: unit.id, line: lineIndex })}>{line.paused ? "Resume" : "Pause"}</button>
                {!!clipboard.length && <button className="btn" disabled={pending} onClick={() => requestPaste(lineIndex)}>Paste Template</button>}
                <span className={"line-indicator" + (live ? " active" : "")}><span className="engraving-text">{live ? "Active" : "Idle"}</span></span>
              </header>
              <div className="machine-row">
                {line.slots.map((id, slot) => {
                  const at = { facility: unit.id, line: lineIndex, slot };
                  const item = id ? snapshot.state.cards[id] : undefined;
                  const active = selectedKeys.has(slotKey(at));
                  const mode = dropTarget?.slots.includes(slotKey(at)) ? dropTarget.mode : undefined;
                  const dragCount = dropTarget?.slots[0] === slotKey(at) ? dropTarget.count : undefined;
                  return item ? <CardTile {...props} key={slot} card={item} selected={active} at={at}
                    dropMode={mode} dragCount={dragCount}
                    onSelect={(event) => selectSlot(event, at, true)}
                    onConfigure={() => configure(item.id, active ? selectedCards : [item.id])}
                    onActions={(event) => {
                      event.preventDefault();
                      if (!active) setSelection([at]);
                      setAnchor(at);
                      setFocusedLine(at.line);
                      setOverlay("card-actions");
                    }}
                    onUpgrade={() => upgrade(active && selectedCards.length > 1 ? selectedCards : [item.id])}
                    onDragStart={(event) => beginDrag(event, at, item.id)}
                    onDragEnd={endDrag} onDragOver={dragOver} onDrop={drop} /> :
                    <button className="slot-empty build-slot" aria-label={"Build Slot " + numbered(displaySlot(unit, lineIndex, slot))} data-selected={active}
                      data-position={slotKey(at)} data-drop={mode} data-drag-count={dragCount}
                      key={slot} onClick={(event) => selectSlot(event, at, false)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        if (!active) setSelection([at]);
                        setAnchor(at);
                        setFocusedLine(at.line);
                        setPanel({ mode: "install", at, slots: active ? selectedEmpty : [at] });
                      }}
                      onDragOver={(event) => dragOver(event, at)} onDrop={(event) => void drop(event, at)}>
                      <strong><V1Marking face="build" text="Build Slot" /></strong></button>;
                })}
                {Object.entries(lineQuote?.locked_slots[lineIndex] ?? {}).map(([index, price]) => {
                  const next = Number(index) === line.slots.length;
                  const slotNumber = displaySlot(unit, lineIndex, Number(index));
                  const code = "S" + numbered(slotNumber);
                  const ready = next && snapshot.state.cash >= price;
                  return <button type="button" className="slot-empty slot-locked" data-ready={ready} key={index}
                    aria-label={"Unlock " + code + " · " + quoteMoney(price)} disabled={!ready || pending}
                    title={next ? "Unlock " + code + " · " + quoteMoney(price) : "Unlock S" + numbered(slotNumber - 1) + " first"}
                    onClick={() => void perform({ type: "expand_slot", facility: unit.id, line: lineIndex, expected_cost: price })}>
                    <span className="slot-index"><V1Marking face={board === "freight" ? "freight-slot" : "slot"} text={code} /></span>
                    <strong><V1Marking face={board === "freight" ? "freight-price" : "price"} text={"$" + price.toFixed(2)} /></strong>
                  </button>;
                })}
              </div>
            </article>;
          })}
        </TrackScroller>
        {resourceDrawer && <BoardResourceDrawer {...props} close={() => setResourceDrawer(false)}
          inspect={(resource) => setPanel({ mode: "guide", resource })} />}
      </>}
    </div>}
    {overlay === "build" && (board === "resources" || board === "freight") &&
      <BuildingChoice board={board} starter={starter} choices={choices} balance={snapshot.state.cash} pending={pending}
        build={build} close={closeOverlay} />}
    {overlay === "rename" && unit && <Dialog industrial title="Rename building" detail="Enter the new building name." onClose={closeOverlay}>
      <form className="form" onSubmit={async (event) => {
        event.preventDefault();
        const name = String(new FormData(event.currentTarget).get("name")).trim();
        if (name && await perform({ type: "rename", facility: unit.id, name })) closeOverlay();
      }}><input aria-label="Building name" name="name" required defaultValue={unit.name} maxLength={48} autoFocus onFocus={(event) => event.currentTarget.select()} />
        <div className="industrial-actions"><button className="btn yellow" disabled={pending}>Yes – Save</button>
          <button type="button" className="btn red" onClick={closeOverlay}>No – Cancel</button></div>
      </form>
    </Dialog>}
    {overlay === "manage" && unit && <Dialog industrial title="Sell building" detail={unit.name} onClose={closeOverlay}>
      <div className="form">
        <label className="check"><input type="checkbox" checked={includeCards} onChange={(event) => {
          setIncludeCards(event.target.checked); setSellFacility(false);
        }} />Include installed equipment in sale</label>
        <div className="industrial-actions"><button className="btn yellow" disabled={pending || saleQuote == null} onClick={async () => {
          if (!sellFacility) setSellFacility(true);
          else if (await perform({ type: "sell_facility", facility: unit.id, include_cards: includeCards })) closeOverlay();
        }}>{sellFacility ? "Yes – Confirm" : "Sell building"}{saleQuote != null ? " · " + quoteMoney(saleQuote) : ""}</button>
        <button className="btn red" autoFocus onClick={closeOverlay}>No – Cancel</button></div>
      </div>
    </Dialog>}
    {overlay === "upgrade" && <Dialog industrial title="MK Upgrade"
      detail={upgradeIds.length ? upgradeIds.length + " eligible · " + quoteMoney(upgradeIds.reduce((sum, id) => sum + (snapshot.card_quotes[id]?.upgrade ?? 0), 0)) + " total" : "No cards below MK99."}
      onClose={closeOverlay}>
      <div className="industrial-actions">
        <button className="btn yellow" disabled={pending || !upgradeIds.length || upgradeIds.reduce((sum, id) => sum + (snapshot.card_quotes[id]?.upgrade ?? 0), 0) > snapshot.state.cash}
          onClick={async () => { if (await perform({ type: "upgrade_selection", cards: upgradeIds })) closeOverlay(); }}>Yes – Upgrade</button>
        <button className="btn red" autoFocus onClick={closeOverlay}>No – Cancel</button>
      </div>
    </Dialog>}
    {overlay === "card-actions" && selectedCards[0] && <Dialog industrial title="Machine actions"
      detail={selectedCards.length + (board === "freight" ? " selected vehicles. Pause prevents new departures; current deliveries finish normally." : " selected machines")} onClose={closeOverlay}>
      <div className="machine-actions">
        <button className="btn yellow" disabled={board === "energy" || selectedBusy} onClick={() => configure(selectedCards[0]!, selectedCards)}>
          {board === "freight" ? "Route / Delivery Target" : "Recipe"}</button>
        <button className="btn yellow" disabled={pending} onClick={() => void cardOperation(selectedPaused ? "resume" : "pause")}>{selectedPaused ? "Resume" : "Pause"}</button>
        <button className="btn yellow" onClick={() => copySelection()}>Copy</button>
        <button className="btn yellow" disabled={!clipboard.length} onClick={() => requestPaste()}>Paste</button>
        <button className="btn yellow" disabled={pending || selectedBusy}
          title={selectedBusy ? "Pause and wait for the reserved delivery before returning these vehicles." : undefined}
          onClick={() => void cardOperation("return")}>Return to Inventory</button>
        <button className="btn red" disabled={pending || selectedBusy}
          title={selectedBusy ? "Pause and wait for the reserved delivery before selling these vehicles." : undefined}
          onClick={() => setOverlay("sell-card")}>Sell</button>
        <button className="btn yellow" onClick={() => upgrade(selectedCards)}>MK Upgrade</button>
        {board === "freight" && selectedCards.some((id) => snapshot.state.cards[id]?.route) &&
          <button className="btn yellow" disabled={pending || selectedBusy} onClick={() => void cardOperation("clear_route")}>Clear Route</button>}
      </div>
      <div className="industrial-actions"><button className="btn red" autoFocus onClick={closeOverlay}>No – Cancel</button></div>
    </Dialog>}
    {overlay === "move-blocked" && <Dialog industrial title={board === "freight" ? "Move freight vehicle" : "Move machines"}
      detail={moveProblem} onClose={closeOverlay}>
      <div className="industrial-actions"><button className="btn yellow" autoFocus onClick={closeOverlay}>OK</button></div>
    </Dialog>}
    {overlay === "line-actions" && <Dialog industrial title="Line actions"
      detail="Copy the installed machines or buy new MK1 machines from a template." onClose={closeOverlay}>
      <div className="machine-actions">
        <button className="btn yellow" disabled={focusedLine == null || !unit?.lines[focusedLine]?.slots.some(Boolean)}
          onClick={() => copySelection(true)}>Copy Line</button>
        <button className="btn yellow" disabled={!clipboard.length} onClick={() => requestPaste()}>Paste Machines</button>
      </div>
      <div className="industrial-actions"><button className="btn red" autoFocus onClick={closeOverlay}>No – Cancel</button></div>
    </Dialog>}
    {overlay === "paste" && unit && pasteLine != null && <Dialog industrial title="Paste machines"
      detail={clipboard.length + (clipboard.length === 1 ? " new machine" : " new machines")}
      onClose={closeOverlay}>
      <ul className="template-list">{clipboard.map((template, index) =>
        <li key={index}>{catalog.cards[template.definition]?.name ?? template.definition} · MK1 Common</li>)}</ul>
      <p className="industrial-message">Free slots required: {clipboard.length} · Available: {pasteFree}<br />
        Total purchase price: {quoteMoney(pastePrice)}{pasteProblems.map((problem) =>
          <span key={problem}><br />{problem}</span>)}</p>
      <div className="industrial-actions">
        <button className="btn yellow" disabled={pending || pasteProblems.length > 0}
          onClick={async () => {
            if (await perform({ type: "duplicate", templates: clipboard, facility: unit.id, line: pasteLine, expected_total: pastePrice })) closeOverlay();
          }}>Yes – Buy</button>
        <button className="btn red" autoFocus onClick={closeOverlay}>No – Cancel</button>
      </div>
    </Dialog>}
    {overlay === "sell-card" && !!selectedCards.length && <Dialog industrial title={board === "freight" ? "Sell vehicles" : "Sell machines"}
      detail={selectedCards.length + " selected · Proceeds: " + quoteMoney(saleTotal)} onClose={closeOverlay}>
      <div className="industrial-actions">
        <button className="btn yellow" disabled={pending || selectedBusy} onClick={() => void cardOperation("sell")}>Yes – Sell</button>
        <button className="btn red" autoFocus onClick={closeOverlay}>No – Cancel</button>
      </div>
    </Dialog>}
  </section>;
}

function TrackScroller({ children, freight }: { children: ReactNode; freight: boolean }) {
  const viewport = useRef<HTMLDivElement>(null);
  const lines = useRef<HTMLDivElement>(null);
  const [continuation, setContinuation] = useState(false);
  function refresh() {
    const track = viewport.current;
    setContinuation(!!track && track.scrollWidth - track.clientWidth - track.scrollLeft > 1);
  }
  useLayoutEffect(() => {
    if (freight || !viewport.current || !lines.current) return;
    const observer = new ResizeObserver(refresh);
    observer.observe(viewport.current);
    observer.observe(lines.current);
    refresh();
    return () => observer.disconnect();
  }, [freight]);
  return <div className="track-viewport">
    <div className="track-scroll" data-freight={freight} ref={viewport} onScroll={freight ? undefined : refresh}
      tabIndex={0} aria-label={freight ? "Freight lanes" : "Production lines"}>
      <div className="track-lines" ref={lines}>{children}</div>
    </div>
    {!freight && continuation && <button className="track-continuation" aria-label="Show more slots"
      onClick={() => { const track = viewport.current; track?.scrollBy({ left: track.clientWidth * .7, behavior: "smooth" }); }}>›</button>}
  </div>;
}

function BuildingChoice({ board, starter, choices, balance, pending, build, close }: {
  board: "resources" | "freight"; starter: boolean; choices: BuildQuote[]; balance: number; pending: boolean;
  build: (quote: BuildQuote) => Promise<void>; close: () => void;
}) {
  const [family, setFamily] = useState("");
  const choice = choices.find((item) => item.family === family);
  const order = Object.keys(buildingArt);
  const orderedChoices = [...choices].sort((a, b) => order.indexOf(a.family) - order.indexOf(b.family));
  return <Dialog industrial wide title={starter ? "Choose Starting Site" : board === "resources" ? "Build Site" : "Build Facility"}
    right={<button className="btn red" autoFocus onClick={close}>Cancel</button>}
    detail={choice ? balance < choice.price ? "Insufficient Cash" : starter ?
      "Your selected starting site costs $0.00." : "Building will be constructed after confirmation." :
      starter ? "Choose Mining, Drilling or Agriculture. Your first site is free." : "Select a type. Construction requires confirmation with BUY."}
    onClose={close}>
    <div className="building-choices">
      {orderedChoices.map((item) => <div className="building-option" key={item.family}>
        {buildingArt[item.family] && <Art path={buildingArt[item.family]!} />}
        <button className={"btn " + (family === item.family ? "red" : "v1-neutral")} aria-pressed={family === item.family} onClick={() => setFamily(item.family)}>{item.name}</button>
        <strong>{quoteMoney(item.price)}</strong>
      </div>)}
    </div><div className="industrial-actions">
      <button className="btn yellow" disabled={!choice || pending || balance < choice.price}
        onClick={() => { if (choice) void build(choice); }}>{starter ? "Start · Free" : choice ? "Buy · " + quoteMoney(choice.price) : "Buy"}</button>
    </div>
  </Dialog>;
}

function CardTile({ catalog, snapshot, card, at, selected, pending, perform, onSelect, onConfigure, onUpgrade, onActions,
  onDragStart, onDragEnd, onDragOver, onDrop, dropMode, dragCount }: GameProps & {
  card: Card; at: Address; selected: boolean; onSelect: (event: MouseEvent) => void; onConfigure: () => void; onUpgrade: () => void;
  onActions: (event: MouseEvent) => void; dropMode?: DragMode; dragCount?: number;
  onDragStart: (event: DragEvent) => void; onDragEnd: () => void; onDrop: (event: DragEvent, at: Address) => void;
  onDragOver: (event: DragEvent, at: Address) => void;
}) {
  const definition = catalog.cards[card.definition];
  if (!definition) return null;
  const recipe = card.recipe && catalog.recipes[card.recipe];
  const shipment = snapshot.state.shipments.find((row) => row.card === card.id);
  const quote = snapshot.card_quotes[card.id];
  const freight = definition.kind === "freight";
  const energy = definition.kind === "energy";
  const factory = ["processor", "fabricator", "assembler"].includes(definition.family ?? "");
  const unit = snapshot.state.facilities.find((facility) => facility.id === at.facility);
  const paused = card.paused || unit?.paused || unit?.lines[at.line]?.paused;
  const status = freight ? paused ? "paused" : shipment ? "in_transit" : !card.route ? "unassigned" :
    (!snapshot.route_targets[card.route.resource]?.includes(card.route.destination) || (snapshot.state.stock[card.route.resource] ?? 0) <= 0 ? "waiting" : "ready") :
    paused ? "paused" : energy ? "online" : !recipe ? "idle" : card.status;
  const statusLabel = freight && paused && shipment ? "Paused · Finishing" : title(status);
  const progress = shipment ? (snapshot.state.elapsed - shipment.started) / (shipment.due - shipment.started) : 0;
  const frame = cardFrame(definition);
  const skin = "installed-" + frame + (status === "no_power" ? "-unpowered" : "");
  const availableRecipes = definition.recipes.filter((id) => snapshot.unlocked.includes(id)).length;
  const canConfigure = !energy && (!factory || availableRecipes > (recipe ? 1 : 0));
  const production = recipe ? recipe.name : (factory ? "Select Recipe" : "Select Resource");
  const noProduction = recipe ? recipe.name : (factory ? "No Recipe" : "No Resource");
  const routeTarget = card.route && { market: "Sell", contract: "Contract", consortium: "Consortium Contract" }[card.route.destination];
  const routeText = card.route ? "Route: " + (catalog.resources[card.route.resource]?.name ?? title(card.route.resource)) + " > " + routeTarget : "Assign Route >";
  const detail = freight ? "Capacity " + Math.round(quote?.freight_capacity ?? 0) : energy ?
    "+" + Math.round(quote?.power ?? definition.power ?? 0) + " MW" : recipe ? "+" + count(quote?.output ?? recipe.amount) + "/cycle" : "";
  return <HoverInfo details={() => ownedCardInfo(card, definition, catalog, snapshot, "installed", statusLabel)}>{(hover) =>
  <article {...hover} className="machine-card" data-frame={frame} data-selected={selected} data-freight={freight} data-unpowered={status === "no_power"}
    data-position={slotKey(at)} data-drop={dropMode} data-drag-count={dragCount}
    style={{ backgroundImage: 'url("/assets/v1/' + skin + '.png")' }}
    draggable onDragStart={onDragStart} onDragEnd={onDragEnd} onContextMenu={onActions}
    onDragOver={(event) => onDragOver(event, at)} onDrop={(event) => onDrop(event, at)}>
    <button className="machine-card-main" aria-label={definition.name + " slot " + (at.slot + 1)} aria-pressed={selected} onClick={onSelect}>
      <strong><CardEngraving text={freight ? frame : definition.name} cell={1.9} /></strong>
      <small><CardEngraving text={"MK" + card.mk + " · " + card.rarity} cell={1.15} /></small>
    </button>
    <button className="btn v1-upgrade card-upgrade" title={quote?.upgrade == null ? "MK99 · Maximum MK level reached" :
      "Upgrade this " + (freight ? "vehicle" : "machine") + ": MK" + card.mk + " → MK" + (card.mk + 1) + " · " + quoteMoney(quote.upgrade)}
      aria-label={"Upgrade " + definition.name} disabled={pending || quote?.upgrade == null} onClick={onUpgrade} />
    {detail && <span className="machine-detail">{freight ? detail : <CardEngraving text={detail} cell={1.45} centered />}</span>}
    {freight ? <button className="recipe-strip" onClick={onConfigure} aria-label="Assign Route" title={routeText}>{routeText}</button> :
      canConfigure ? <button className="recipe-strip" onClick={onConfigure} aria-label={factory ? "Select Recipe" : "Select Resource"}>
        <CardEngraving text={production + " >"} cell={1.12} centered />
      </button> : (!energy || definition.fuel) && <span className="machine-target">
        <CardEngraving text={energy ? catalog.resources[definition.fuel!]?.name ?? title(definition.fuel!) : noProduction} cell={1.12} centered />
      </span>}
    {shipment && <span className="machine-progress"><span style={{ width: pct(progress) + "%" }} /></span>}
    <span className={"machine-status " + status} title={shipment ?
      statusLabel + " · " + elapsed(shipment.due - snapshot.state.elapsed) + " left" : undefined}><i />{title(status)}</span>
    {freight && <button type="button" className="freight-slot-utility" disabled={pending} onClick={() => void perform(
      shipment || card.route ? { type: "clear_route", card: card.id } : { type: "uninstall", at }
    )}>{shipment || card.route ? "Cancel" : "Remove"}</button>}
  </article>}</HoverInfo>;
}
