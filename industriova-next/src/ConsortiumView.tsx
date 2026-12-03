import { useEffect, useState, type CSSProperties } from "react";
import { ShieldCheck } from "lucide-react";
import { loadContractQuote } from "./bridge";
import { count, elapsed, integer, money, pct, title } from "./format";
import { Art, Empty, Meter } from "./Ui";
import { PageHeading } from "./Workspaces";
import { ConsortiumRoster, CreateConsortium, policies, policyName } from "./ConsortiumMembers";
import { consortiumPlayerProfile, type OpenProfile } from "./PlayerProfile";
import { ResourceBrowser } from "./BoardPickers";
import type { Consortium, ConsortiumCommand, ConsortiumLevel, ContractKind, ContractTerms, GameProps, JoinPolicy } from "./types";


export function ConsortiumView(props: GameProps & { openProfile: OpenProfile; openFreight: () => void }) {
  const { openProfile } = props;
  const { snapshot, perform, pending } = props;
  const { state } = snapshot;
  const id = state.company_id;
  const groups = Object.values(state.consortium.groups);
  const group = groups.find((entry) => entry.members[id]);
  const role = group?.members[id]?.role;
  const manager = role === "chairman" || role === "board_member";
  const [panel, setPanel] = useState("overview");
  const [picker, setPicker] = useState<GroupPicker>();
  const [showCreate, setCreate] = useState(false);
  const [filter, setFilter] = useState("");
  const [policy, setPolicy] = useState<JoinPolicy | "all">("all");
  const command = (command: ConsortiumCommand) => perform({ type: "consortium", command });
  const directory = !group;
  const shown = groups.filter((entry) => (policy === "all" || policy === entry.policy) &&
    entry.name.toLowerCase().includes(filter.trim().toLowerCase()))
    .sort((a, b) => (snapshot.consortium_levels[b.id]?.level ?? 1) - (snapshot.consortium_levels[a.id]?.level ?? 1) || a.name.localeCompare(b.name));
  const groupLevel = group ? snapshot.consortium_levels[group.id] : undefined;
  const chairman = group && Object.values(group.members).find((member) => member.role === "chairman");
  const milestone = groupLevel?.next_capacity;
  const nextCapacity = milestone ? milestone[1] + " members · Level " + milestone[0] : "50 member maximum capacity";
  const applicationCount = groups.filter((entry) => !!entry.applications[id]).length;

  return <section className="v1-workspace consortium-workspace" aria-label="Consortium">
    <PageHeading title={group && !directory ? group.name : "Consortium"} icon={ShieldCheck}
      description={group && !directory ? "Chairman " + (chairman?.identity.name ?? "") + " · " + Object.keys(group.members).length +
        " / " + (groupLevel?.member_capacity ?? 10) + " members · " + policyName(group.policy) : "Build Together. Grow Together."}>
      {!group && <><button className="btn" onClick={() => document.querySelector<HTMLInputElement>(".consortium-search")?.focus()}>Find Consortium</button>
        <button className="btn yellow" onClick={() => setCreate(true)}>Create Consortium</button></>}
      {group && <div className="consortium-identity-status">
        <div><strong>Consortium Lv. {groupLevel?.level ?? 1}</strong><small>{milestone ? "Next capacity " : ""}{nextCapacity}</small></div>
        <GroupXp level={groupLevel} caption="Consortium XP" />
      </div>}
    </PageHeading>
    {group && !picker && <div className="consortium-tabs">{["overview", "contracts", "members", "progression"].map((tab) =>
      <button className={"btn " + (panel === tab ? "yellow" : "")} key={tab} aria-pressed={panel === tab} onClick={() => setPanel(tab)}>{title(tab)}</button>)}</div>}
    {directory && <>
      <div className="consortium-directory-tools"><input className="consortium-search" type="search" aria-label="Search Consortiums" placeholder="Search Consortium" value={filter}
        onChange={(event) => setFilter(event.target.value)} />
        {([["all", "All"], ...policies] as const).map(([key, label]) => <button className={"btn " + (policy === key ? "yellow" : "")}
          key={key} aria-pressed={policy === key} onClick={() => setPolicy(key)}>{label}</button>)}</div>
      <div className="choice-list consortium-directory">{!shown.length && <Empty title="No Consortiums Found"
        detail="Adjust your filters, search again, or establish a new Consortium.">
        <button className="btn yellow" onClick={() => setCreate(true)}>Create Consortium</button>
      </Empty>}{shown.map((item) => {
        const invitation = item.invitations[id];
        const application = item.applications[id];
        const levels = snapshot.consortium_levels[item.id];
        const capacity = levels?.member_capacity ?? 10;
        const members = Object.keys(item.members).length;
        const issue = state.level < item.minimum_level ? "Level Too Low" : members >= capacity ? "Consortium Full" :
          item.policy === "invite_only" && !invitation ? "Invite Only" : application ? "Application Pending" :
          item.policy === "application" && Object.keys(item.applications).length >= 3 ? "Full (3/3)" :
          item.policy === "application" && applicationCount >= 3 ? "Limit (3/3)" : "";
        return <article className="choice-row consortium-row" key={item.id}>
          <strong title={invitation ? "Invitation expires in " + elapsed(invitation.created_at + 43200 - snapshot.now) : undefined}>{item.name}</strong>
          <small>Lv. {levels?.level ?? 1}</small><small>{members} / {capacity}</small><small>{policyName(item.policy)}</small><small>Min Lv. {item.minimum_level}</small>
          <button className="btn yellow" disabled={pending || !!issue} onClick={async () => {
            if (await command({ operation: item.policy === "application" ? "apply" : "join", group: item.id })) setPanel("overview");
          }}>{issue || (item.policy === "application" ? "Apply" : invitation ? "Accept invitation" : "Join")}</button>
        </article>;
      })}</div>
    </>}
    {group && panel === "overview" && <div className="consortium-pane consortium-overview">
      <article className="contract-tile consortium-status"><h2>Consortium Status</h2>
        <div className="profile-metrics">
          <article><h3>Consortium Level</h3><strong>{groupLevel?.level ?? 1}</strong></article>
          <article><h3>Member Capacity</h3><strong>{Object.keys(group.members).length} / {groupLevel?.member_capacity ?? 10}</strong></article>
          <article><h3>Next Capacity</h3><strong>{nextCapacity}</strong></article>
          <article><h3>Join Policy</h3><strong>{policyName(group.policy)}</strong></article>
        </div>
        <small>Chairman</small><button className="member-profile-link" onClick={() => {
          if (chairman) openProfile(chairman.identity.id === id ? undefined : consortiumPlayerProfile(group.name, chairman));
        }}>{chairman?.identity.name}</button>
        <GroupXp level={groupLevel} caption="XP" />
      </article>
      <article className="contract-tile consortium-status"><h2>Recent Activity</h2>
        {group.activity.slice(0, 5).map((event, index) => <div className="consortium-event" key={event.at + ":" + index}>{event.label}</div>)}
        {!group.activity.length && <small>No recent activity</small>}
      </article>
    </div>}
    {group && panel === "contracts" && <div className="consortium-pane group-contracts-pane" hidden={!!picker}>
      {snapshot.group_contracts.map((kind) =>
        <GroupContract key={group.id + kind.id} {...props} group={group} kind={kind} manager={manager} openPicker={setPicker} />)}
    </div>}
    {picker && <ResourceBrowser heading="Select Contract Product" detail={"Current: " + (props.catalog.resources[picker.current]?.name ?? "Not selected")}
      close={() => setPicker(undefined)} searchLabel="Search eligible products"
      entries={picker.candidates.map((resource) => props.catalog.resources[resource]).filter((entry) => entry !== undefined)}>
      {(entry) => <button className="resource-option" key={entry.id} disabled={picker.used.includes(entry.id)}
        onClick={() => { picker.choose(entry.id); setPicker(undefined); }}>
        <span className="resource-option-art"><Art path={entry.asset} /></span><strong>{entry.name}</strong><span>{entry.category}</span>
        <span>Contract Eligible</span>{picker.used.includes(entry.id) && <small>Already Selected</small>}
      </button>}
    </ResourceBrowser>}
    {group && panel === "members" && <ConsortiumRoster group={group} role={role!} level={groupLevel} current={id}
      pending={pending} command={command} showProfile={openProfile} />}
    {group && panel === "progression" && <div className="consortium-pane progression-pane">
      <h2>Consortium Level&nbsp; {groupLevel?.level ?? 1}</h2><GroupXp level={groupLevel} caption="XP" />
      {[[1, 10], [5, 15], [10, 20], [15, 25], [20, 30], [30, 40], [40, 50]].map(([level, capacity]) => {
        const status = (groupLevel?.level ?? 1) >= level! ? "Complete" : level === milestone?.[0] ? "Current" : "Locked";
        return <div className="consortium-milestone" data-status={status} key={level}><strong>Level {level}</strong>
          <span>{capacity} Member Capacity</span><small>{status}</small></div>;
      })}
      {!milestone && <strong>50 / 50 Maximum Consortium Capacity</strong>}
    </div>}
    {showCreate && <CreateConsortium pending={pending} command={command} close={() => { setCreate(false); setPanel("overview"); }} />}
  </section>;
}

function GroupXp({ level, caption }: { level?: ConsortiumLevel; caption: string }) {
  const current = level?.current_xp ?? 0, required = level?.required_xp ?? 1000;
  return <div className="group-xp" role="progressbar" aria-valuemin={0} aria-valuemax={required} aria-valuenow={current} aria-label={caption}>
    <span style={{ width: pct(current / required) + "%" }} /><strong>{caption}&nbsp; {integer(current)} / {integer(required)}</strong>
  </div>;
}

interface GroupPicker {
  candidates: string[];
  used: string[];
  current: string;
  choose: (id: string) => void;
}

function GroupContract({ group, kind, catalog, snapshot, perform, pending, manager, openFreight, openPicker }: GameProps & {
  group: Consortium; kind: ContractKind; manager: boolean; openFreight: () => void; openPicker: (data: GroupPicker) => void;
}) {
  const deal = group.deals[kind.id];
  const [products, select] = useState<string[]>(() => Array.from({ length: kind.slots }, () => ""));
  const [quote, setQuote] = useState<ContractTerms>();
  const [error, setError] = useState("");
  const candidates = Object.keys(deal?.rates ?? {}).sort((a, b) => (catalog.resources[a]?.name ?? a).localeCompare(catalog.resources[b]?.name ?? b));
  const offers = products.map((id) => candidates.includes(id) ? id : "");
  const chosen = offers.filter(Boolean).length;
  const ready = chosen === kind.slots && new Set(offers).size === kind.slots;
  const setKey = ready ? JSON.stringify(offers) : "";
  const currentQuote = ready && quote?.offer_id === deal?.id ? quote : undefined;
  const offerId = deal?.id;
  const available = deal?.status === "available";

  useEffect(() => {
    setQuote(undefined);
    setError("");
    if (!available || !setKey || !manager) return;
    let stale = false;
    void loadContractQuote(kind.id, JSON.parse(setKey), true)
      .then((terms) => { if (!stale) setQuote(terms); })
      .catch((cause: unknown) => { if (!stale) setError(String(cause)); });
    return () => { stale = true; };
  }, [available, offerId, kind.id, manager, setKey]);

  if (!deal) return null;
  const company = snapshot.state.company_id;
  const pool = currentQuote ? { cash: currentQuote.cash, xp: currentQuote.xp, rp: currentQuote.rp } : deal.pool;
  const consortiumXp = currentQuote?.group_xp ?? deal.group_xp;
  const requirements = !available ? deal.requirements : currentQuote?.requirements;
  const remaining = Math.max(0, deal.expires - snapshot.now);
  const timer = remaining >= 86400 ? Math.floor(remaining / 86400) + "D " + Math.floor(remaining % 86400 / 3600) + "H" :
    Math.floor(remaining / 3600) + "H " + Math.floor(remaining % 3600 / 60) + "M";
  const receipt = deal.receipts[company];
  const startEligible = deal.eligible.includes(company);
  const contributed = Object.values(deal.contributions[company] ?? {}).some((amount) => amount > 0);
  const eligible = startEligible && contributed && !deal.forfeited.includes(company);

  return <article className="group-contract-section">
    <header className="group-contract-heading"><h2>{title(kind.id)} Contract</h2><span>{title(deal.status)}</span>
      {available && manager && <button className="btn yellow" disabled={!currentQuote || pending} onClick={async () => {
        if (currentQuote && await perform({ type: "accept_consortium_contract", kind: kind.id, products: offers, expected: currentQuote })) {
          setQuote(undefined); select(Array.from({ length: kind.slots }, () => ""));
        }
      }}>Start Contract</button>}
      {available && !manager && <small>Waiting for Management</small>}
      {deal.status === "active" && <button className="btn yellow" onClick={openFreight}
        title="Choose vehicles, cargo and Consortium Contract in Freight. Confirm the route. Only completed deliveries count.">Deliver via Freight</button>}
      {manager && (deal.status === "completed" || deal.status === "expired") && <button className="btn yellow" disabled={pending} onClick={async () => {
        if (await perform({ type: "consortium", command: { operation: "renew", group: group.id, kind: kind.id } })) {
          setQuote(undefined); select(Array.from({ length: kind.slots }, () => ""));
        }
      }}>New Contract</button>}
    </header>
    {available && !Object.keys(deal.rates).length &&
      <p className="group-contract-notice">Suitable Freight Capacity Required · Install vehicles and provide a powered production chain.</p>}
    {available ? <>
      <h3>Select Required Products&nbsp; {chosen} / {kind.slots}</h3>
      {!candidates.length ? <p className="group-contract-notice">No Eligible Products · Set up an unlocked, powered production chain.</p> :
        <div className="group-product-row" style={{ "--slots": kind.slots } as CSSProperties}>
          {offers.map((id, index) => <button key={index} className="contract-product" disabled={!manager || pending}
            onClick={() => openPicker({ candidates, used: offers.filter((_, slot) => slot !== index), current: id,
              choose: (resource) => { setQuote(undefined); select((current) => current.map((item, slot) => slot === index ? resource : item)); },
            })}>
            {id && catalog.resources[id] && <Art path={catalog.resources[id]!.asset} />}<strong>{catalog.resources[id]?.name ?? "Product " + (index + 1)}</strong>
            <span>{requirements?.[id] ? count(requirements[id]) : id ? "Selected" : "+"}</span>
          </button>)}
        </div>}
      {currentQuote && <p className="group-contract-ready">Ready to Start · +{integer(consortiumXp)} Consortium XP · {money(pool.cash)} / {integer(pool.xp)} XP shared by goods value</p>}
      {error && <p className="group-contract-notice" role="alert">{error}</p>}
    </> : <div className="group-product-row" style={{ "--slots": Math.max(1, Object.keys(deal.requirements).length) } as CSSProperties}>
      {Object.entries(deal.requirements).map(([id, amount]) => {
        const delivered = deal.delivered[id] ?? 0;
        const resource = catalog.resources[id];
        return <div className="group-delivery-product" key={id}>
          <div className="contract-product">{resource && <Art path={resource.asset} />}
            <strong>{resource?.name ?? id}</strong><span>{count(delivered)} / {count(amount)}</span></div>
          <Meter value={delivered} max={amount} label={(resource?.name ?? id) + " delivered"} />
          <small>Your Contribution&nbsp; {integer(deal.contributions[company]?.[id] ?? 0)} · Remaining&nbsp; {integer(Math.max(0, amount - delivered))}</small>
        </div>;
      })}
    </div>}
    <div className="group-contract-metrics">
      <div><span>Time Remaining</span><strong>{timer}</strong></div>
      <div><span>Eligible Members at Start</span><strong>{deal.started_at ? deal.eligible.length : "Set at Start"}</strong></div>
      <div><span>Consortium XP</span><strong>+{integer(consortiumXp)}</strong></div>
      <div><span>{deal.legacy_rewards ? "Personal Reward" : "Shared Pool Up To"}</span>
        <strong title={"Accepted maximum: " + money(pool.cash) + " · " + count(pool.xp) + " XP"}>
          {money(pool.cash)} · {integer(pool.xp)} XP{pool.rp ? " · " + pool.rp + " RP" : ""}</strong></div>
    </div>
    {(deal.status === "active" || deal.status === "completed") && <div className="group-contract-eligibility">
      <div className="group-contract-metrics">{(["Eligible at Start", "Contributed", "Current Member", "Reward Eligible"] as const).map((label, index) => {
        const flag = [startEligible, contributed, !!group.members[company], eligible][index];
        return <div key={label}><span>{label}</span><strong data-satisfied={flag}>{flag ? "Yes" : "No"}</strong></div>;
      })}</div>
      {!startEligible ? <p>Joined after Contract start · Eligible for the next Contract</p> : deal.status === "completed" &&
        <p>{receipt ? "Personal Reward Granted" : "No Personal Reward"}</p>}
    </div>}
  </article>;
}
