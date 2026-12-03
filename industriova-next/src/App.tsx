import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Activity, Box, CircleDollarSign, Crown, Factory, FlaskConical, Truck } from "lucide-react";
import { applyAction, loadCatalog, loadSnapshot } from "./bridge";
import { BoardView } from "./BoardView";
import { CompanyBadge } from "./CompanyBadge";
import { EventTicker } from "./EventTicker";
import { quoteMoney } from "./BoardPickers";
import { ConsortiumView } from "./ConsortiumView";
import { Contracts, Inventory, Leaderboard, Research, Supply } from "./Workspaces";
import { GlobalResources } from "./GlobalResources";
import { PlayerProfile, type OpenProfile } from "./PlayerProfile";
import { count, integer, money, pct, title } from "./format";
import { Art, Dialog, Meter, actionError, handleSelectArrowKeys } from "./Ui";
import type { Action, Board, Catalog, CompanyMessage, GameProps, MachineTemplate, PlayerProfileData, Snapshot, Tab } from "./types";

const navigation = [
  { id: "resources", label: "Resources" }, { id: "factory", label: "Factory" },
  { id: "energy", label: "Energy" }, { id: "freight", label: "Freight" },
  { id: "supply", label: "Industrial Supply" }, { id: "inventory", label: "Inventory" },
  { id: "contracts", label: "Contracts" }, { id: "consortium", label: "Consortium" },
  { id: "research", label: "Research" }, { id: "leaderboard", label: "Leaderboard" },
] as const;

const boardTabs: string[] = ["resources", "factory", "energy", "freight"];
type Overlay = "history" | "inbox" | "profile" | "companies" | "stock" | "warehouse";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function App() {
  const [catalog, setCatalog] = useState<Catalog>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [tab, setTab] = useState<Tab>("resources");
  const [supplyBoard, setSupplyBoard] = useState<Board>();
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [profile, setProfile] = useState<"local" | PlayerProfileData>("local");
  const [companyMenu, setCompanyMenu] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [openedInbox, setOpenedInbox] = useState<CompanyMessage[]>([]);
  const [unlockFocus, setUnlockFocus] = useState<string>();
  const [companyRevision, setCompanyRevision] = useState(0);
  const [templates, setTemplates] = useState<Partial<Record<Board, MachineTemplate[]>>>({});
  const inboxButton = useRef<HTMLButtonElement>(null);
  const activeAction = useRef(false);
  const generation = useRef(0);

  useEffect(() => {
    let alive = true;
    let polling = false;
    void loadCatalog().then((data) => { if (alive) setCatalog(data); }).catch((error: unknown) => { if (alive) setError(errorText(error)); });
    const poll = async () => {
      if (activeAction.current || polling) return;
      polling = true;
      const current = generation.current;
      try {
        const data = await loadSnapshot();
        if (alive && current === generation.current && !activeAction.current) setSnapshot(data);
      } catch (error) {
        if (alive && current === generation.current) setError(errorText(error));
      } finally { polling = false; }
    };
    void poll();
    const interval = window.setInterval(() => void poll(), 550);
    return () => { alive = false; window.clearInterval(interval); };
  }, []);

  async function perform(action: Action) {
    if (activeAction.current) return false;
    generation.current += 1;
    activeAction.current = true;
    setPending(true);
    setError("");
    try {
      setSnapshot(await applyAction(action));
      if (action.type === "reset_company" || action.type === "create_profile" || action.type === "import_v1") {
        setTab("resources"); setOverlay(null); setUnlockFocus(undefined);
        setCompanyRevision((revision) => revision + 1);
        setTemplates({});
      } else if (action.type === "switch_profile") {
        setOverlay(null); setUnlockFocus(undefined);
        if (action.company !== snapshot?.state.company_id) setTemplates({});
      }
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    } finally {
      activeAction.current = false;
      setPending(false);
    }
  }

  if (!catalog || !snapshot) return <div className="loading material-concrete">
    <div className="brand-symbol"><Factory size={29} /></div><h1>INDUSTRIOVA</h1>
    <p role="status">{error || "Connecting to the simulation…"}</p>
  </div>;

  const game: GameProps = { catalog, snapshot, perform, pending };
  const state = snapshot.state;
  const unread = state.inbox.filter((message) => !message.read).length;
  const open = (next: Overlay) => {
    setError("");
    if (next === "inbox" && overlay !== "inbox") {
      setOpenedInbox(state.inbox);
      if (unread) void perform({ type: "read_inbox", messages: state.inbox.filter((message) => !message.read).map((message) => message.message_id) });
    }
    setOverlay((current) => current === next ? null : next);
  };
  const openProfile: OpenProfile = (person = undefined) => {
    setError("");
    setProfile(person ?? "local");
    setOverlay("profile");
  };
  const go = (next: Tab, board?: Board) => { setTab(next); setSupplyBoard(board); setError(""); setOverlay(null); setUnlockFocus(undefined); };
  let view: ReactNode;
  if (boardTabs.includes(tab)) view = <BoardView {...game} key={`${state.company_id}:${companyRevision}:${tab}:${unlockFocus ?? ""}`}
    board={tab as Board} go={go} unlockFocus={unlockFocus} clipboard={templates[tab as Board] ?? []}
    onCopy={(cards) => setTemplates((previous) => ({ ...previous, [tab]: cards }))} />;
  else if (tab === "supply") view = <Supply {...game} key={supplyBoard ?? "all"} initialBoard={supplyBoard} />;
  else if (tab === "inventory") view = <Inventory {...game} />;
  else if (tab === "contracts") view = <Contracts {...game} />;
  else if (tab === "consortium") view = <ConsortiumView {...game} key={state.company_id}
    openProfile={openProfile} openFreight={() => go("freight")} />;
  else if (tab === "research") view = <Research {...game} />;
  else view = <Leaderboard {...game} openProfile={openProfile} />;

  return <actionError.Provider value={error || snapshot.save_error || ""}><div className="shell" onKeyDown={handleSelectArrowKeys}>
    <header className="command-deck material-concrete">
      <div className="wordmark">
        <div><div className="brand-caption">Command deck</div><strong>INDUSTRIOVA</strong></div>
        <div className="brand-rule" />
      </div>
      <div className="instruments">
        <Instrument label="Cash" value={money(state.cash)} valueTip={quoteMoney(state.cash)} color="cash" />
        <Instrument label="Energy" value={count(state.consumed) + "/" + count(state.generated)} suffix="MW" color="energy" />
        <Instrument label="Storage" value={integer(snapshot.stored) + "/" + integer(snapshot.storage)} color="stock"
          fill={snapshot.stored / snapshot.storage} onClick={() => open("stock")}
          valueTip={integer(snapshot.stored) + " / " + integer(snapshot.storage)}
          expand={() => open("warehouse")} expandTip={"Expand Global Storage · " + quoteMoney(snapshot.warehouse_quote)}
          canExpand={!pending && state.cash >= snapshot.warehouse_quote} />
      </div>
      <div className="command-utilities">
        <button className="btn" onClick={() => open("history")}>History</button>
        <button className="btn inbox-button" ref={inboxButton} aria-label={"Inbox" + (unread ? " · " + unread + " unread" : "")} onClick={() => open("inbox")}>
          Inbox{!!unread && <span>{unread}</span>}
        </button>
      </div>
      <button className="company-panel material-steel" aria-label="Company profile" title="Open company profile" aria-haspopup="dialog" onClick={() => openProfile()}
        onContextMenu={(event) => { event.preventDefault(); setCompanyMenu(true); }}
        onKeyDown={(event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) { event.preventDefault(); setCompanyMenu(true); }
        }}>
        <CompanyBadge level={state.level} />
        <div className="company-progress"><strong>Level {state.level}</strong><span>{snapshot.title}</span>
          <small>{integer(state.xp)} / {integer(snapshot.xp_target)} XP</small>
          <Meter value={state.xp} max={snapshot.xp_target} label="Company XP" /></div>
      </button>
    </header>

    <div className="navigation-row">
      <nav className="tabbar" aria-label="Game screens">
        {navigation.map(({ id, label }) => <button key={id} aria-current={tab === id ? "page" : undefined}
          className={tab === id ? "tab active" : "tab"} onClick={() => go(id)}>{label}</button>)}
      </nav>
      <EventTicker key={state.company_id + ":" + companyRevision} activity={state.activity} />
    </div>

    {(error || snapshot.save_error) && <div className="error-strip" role="alert"><span>{error || snapshot.save_error}</span><button className="text-btn" onClick={() => setError("")}>Dismiss</button></div>}
    <main className="main-view">{view}</main>
    <GlobalResources key={state.company_id + ":" + companyRevision} {...game} visible={overlay === "stock"} close={() => setOverlay(null)} />
    {companyMenu && <div className="company-menu-layer" onPointerDown={(event) => {
      if (event.target === event.currentTarget) setCompanyMenu(false);
    }} onKeyDown={(event) => { if (event.key === "Escape") setCompanyMenu(false); }}>
      <div className="consortium-member-menu" role="menu"><button autoFocus role="menuitem" onClick={() => {
        setCompanyMenu(false); open("companies");
      }}>Manage Local Companies</button></div>
    </div>}
    {(overlay === "history" || overlay === "inbox") && <ActivityOverlay catalog={catalog} snapshot={snapshot}
      messages={overlay === "inbox" ? openedInbox : undefined} anchor={inboxButton.current} close={() => setOverlay(null)}
      navigate={(resource) => { go("resources"); setUnlockFocus(resource); }} />}
    {overlay === "profile" && <PlayerProfile entry={profile} catalog={catalog} close={() => setOverlay(null)} />}
    {overlay === "companies" && <Dialog wide title="Manage Local Companies" onClose={() => setOverlay(null)}>
      <ManageCompanies {...game} />
    </Dialog>}
    {overlay === "warehouse" && <Dialog industrial title="Storage expansion"
      detail={`Additional storage capacity: ${integer(snapshot.warehouse_next - snapshot.storage)} units\nCurrent capacity: ${integer(snapshot.storage)} → ${integer(snapshot.warehouse_next)} units\nCost: ${quoteMoney(snapshot.warehouse_quote)}`}
      onClose={() => setOverlay(null)}>
      <div className="industrial-actions">
        <button className="btn yellow" disabled={pending || state.cash < snapshot.warehouse_quote}
          onClick={async () => { if (await perform({ type: "expand_warehouse" })) setOverlay(null); }}>Yes – Expand</button>
        <button className="btn red" autoFocus onClick={() => setOverlay(null)}>No – Cancel</button>
      </div>
    </Dialog>}
  </div></actionError.Provider>;
}

function Instrument({ label, value, valueTip, suffix, color, onClick, fill = 0, expand, expandTip, canExpand }: {
  label: string; value: string; suffix?: string; color: string; onClick?: () => void; fill?: number;
  expand?: () => void; canExpand?: boolean; valueTip?: string; expandTip?: string;
}) {
  const content = <><span className="instrument-icon"><Art path={"v1/icon-" + color + ".png"} /></span><span className="instrument-data">
    <span>{label}</span><strong title={valueTip}>{value}{suffix && <small> {suffix}</small>}</strong></span></>;
  const classes = "instrument material-steel instrument-" + color;
  return <div className={classes}>{content}
    {onClick && <><button className="instrument-expand" title={expandTip} disabled={!canExpand} onClick={expand}>Expand</button>
      <button className="storage-open" aria-label="Global resources and storage" onClick={onClick}
        style={{ "--storage-fill": pct(fill) + "%" } as CSSProperties}>Resources</button></>}
  </div>;
}

function ManageCompanies({ snapshot, perform, pending }: GameProps) {
  const state = snapshot.state;
  const [confirm, setConfirm] = useState(false);
  const [manage, setManage] = useState<"create" | "import" | null>(null);
  return <div className="form">
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      void perform({ type: "company_name", name: String(new FormData(event.currentTarget).get("name")) });
    }}><label>Company name<input name="name" required maxLength={48} defaultValue={state.company_name} /></label>
      <button className="btn" disabled={pending}>Save company name</button>
    </form>
    <div className="notice"><strong>Level {state.level} · {snapshot.title}</strong><span>{count(state.xp)} / {count(snapshot.xp_target)} XP</span>
      <Meter value={state.xp} max={snapshot.xp_target} label="Company experience" /></div>
    <dl className="profile-details"><div><dt>Lifetime earnings</dt><dd>{money(state.earnings)}</dd></div>
      <div><dt>Contracts completed</dt><dd>{state.contracts.completed}</dd></div>
      <div><dt>Research earned</dt><dd>{state.research_earned} RP</dd></div></dl>
    <div className="facility-management form"><h3>Local companies</h3>
      {snapshot.profiles.length > 1 && <label className="compact-label">Active company<select value={state.company_id} disabled={pending}
        onChange={(event) => void perform({ type: "switch_profile", company: event.target.value })}>
        {snapshot.profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name} · Level {profile.level}</option>)}
      </select></label>}
      <div className="form-actions"><button className="btn" onClick={() => setManage(manage === "create" ? null : "create")}>New local company</button>
        <button className="btn" onClick={() => setManage(manage === "import" ? null : "import")}>Import V1 save</button></div>
      {manage === "create" && <form className="form" onSubmit={(event) => {
        event.preventDefault();
        void perform({ type: "create_profile", name: String(new FormData(event.currentTarget).get("profile")) });
      }}><label>New company name<input name="profile" required maxLength={48} /></label><button className="btn yellow" disabled={pending}>Create company</button></form>}
      {manage === "import" && <form className="form" onSubmit={(event) => {
        event.preventDefault();
        void perform({ type: "import_v1", path: String(new FormData(event.currentTarget).get("path")).trim().replace(/^"|"$/g, "") });
      }}><label>V1 SQLite file<input name="path" placeholder="Default V1 save location" /></label>
        <small>The import creates a separate company in Industriova Next.</small>
        <button className="btn yellow" disabled={pending}>Import company</button></form>}
    </div>
    <button className="btn red" disabled={pending} onClick={() => {
      if (!confirm) setConfirm(true);
      else void perform({ type: "reset_company" });
    }}>{confirm ? "Confirm reset of this company" : "Reset company"}</button>
  </div>;
}

const activityCaption: Record<string, string> = { unlock: "Production progression", freight: "Logistics / shipment",
  contract: "Contract operations", research: "Research updates", xp: "Company progression", cash: "Economy / delivery" };
const activityIcon = { unlock: FlaskConical, freight: Truck, contract: Box, research: FlaskConical, xp: Crown, cash: CircleDollarSign };

function ActivityOverlay({ catalog, snapshot, messages, anchor, close, navigate }: {
  catalog: Catalog; snapshot: Snapshot; messages?: CompanyMessage[]; anchor: HTMLButtonElement | null;
  close: () => void; navigate: (resource: string) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [position, setPosition] = useState({ left: 8, top: 8 });
  useEffect(() => {
    const place = () => {
      const rect = anchor?.getBoundingClientRect();
      const box = panel.current?.getBoundingClientRect();
      if (!rect || !box) return;
      setPosition({ left: Math.max(8, Math.min(rect.right, window.innerWidth - 8) - box.width),
        top: Math.max(8, Math.min(rect.bottom, window.innerHeight - box.height - 8)) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor]);
  const inbox = messages !== undefined;
  const heading = inbox ? "Company Inbox" : "Activity History";
  const entries = inbox ? messages.flatMap((message) => message.item_ids.map((id, index) => {
    const recipe = catalog.recipes[id];
    const resource = recipe?.output ?? id.slice(id.lastIndexOf(".") + 1);
    const item = catalog.resources[resource];
    const stage = recipe?.stage;
    return { key: message.message_id + ":" + index, caption: (recipe?.name ?? item?.name ?? resource.replaceAll("_", " ")) + " unlocked",
      subtitle: stage ? title(stage) : "Production", status: (message.read ? "" : "New · ") + "View in Unlock Tree",
      kind: "unlock", art: item?.asset, resource };
  })) : snapshot.state.activity.map((event, index) => ({ key: event.at + ":" + index, caption: event.message,
    subtitle: activityCaption[event.kind] ?? "Industrial activity", status: "Recent", kind: event.kind, art: undefined, resource: undefined }));
  return <div className="activity-layer" onPointerDown={(event) => {
    if (event.target === event.currentTarget) close();
  }}><section className="activity-overlay" aria-label={heading} ref={panel} style={position}
    onKeyDown={(event) => { if (event.key === "Escape") close(); }}>
    <header className="utility-heading"><div><h2>{heading}</h2>
      <p>{inbox ? "Persistent company communications" : "Recent industrial activity"}</p></div>
      <button className="btn activity-close" autoFocus onClick={close}>Close</button>
    </header>
    <div className="activity-list">
      {!entries.length && <div className="activity-message"><i>{inbox ? <Box /> : <Activity />}</i><div>
        <strong>{inbox ? "No company communications" : "No recent activity"}</strong>
        <small>{inbox ? "Important progression messages will appear here." : "Completed production and company events will appear here."}</small>
      </div></div>}
      {entries.map(({ key, caption, subtitle, status, resource, art, kind }) => {
        const Icon = activityIcon[kind as keyof typeof activityIcon] ?? Activity;
        const content = <><i>{art ? <Art path={art} /> : <Icon />}</i><div>
          <strong>{caption}</strong><small>{subtitle}</small><b>{status}</b>
        </div></>;
        return resource ? <button key={key} className="activity-message" onClick={() => navigate(resource)}>{content}</button>
          : <article key={key} className="activity-message">{content}</article>;
      })}
    </div>
  </section></div>;
}
