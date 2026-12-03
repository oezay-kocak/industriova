import { useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { previewInvitation } from "./bridge";
import { CompanyBadge } from "./CompanyBadge";
import { count } from "./format";
import { actionError } from "./Ui";
import { consortiumPlayerProfile, type OpenProfile } from "./PlayerProfile";
import type { Consortium, ConsortiumCommand, ConsortiumLevel, InvitationPreview, JoinPolicy, Membership, MemberRole } from "./types";

export const policies: [JoinPolicy, string][] = [["open", "Open"], ["application", "Application"], ["invite_only", "Invite only"]];
export const roleName: Record<MemberRole, string> = { chairman: "Chairman", board_member: "Board Member", member: "Member" };
export const policyName = (value: JoinPolicy) => policies.find(([key]) => key === value)![1];
const policyHelp: Record<JoinPolicy, string> = {
  open: "Eligible companies may join immediately.",
  application: "Management approves applicants.",
  invite_only: "Membership requires an invitation.",
};
type Command = (action: ConsortiumCommand) => Promise<boolean>;

export function ConsortiumModal({ title, size, close, children }: {
  title: string; size: "create" | "invite" | "confirm"; close: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const error = useContext(actionError);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog className="consortium-modal" data-size={size} ref={ref} aria-labelledby={id}
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <h2 id={id}>{title}</h2>
    {children}
    {!!error && <p className="consortium-modal-error" role="alert">{error}</p>}
  </dialog>;
}

function PolicySelect({ value, change }: { value: JoinPolicy; change: (policy: JoinPolicy) => void }) {
  return <select name="policy" value={value} onChange={(event) => change(event.target.value as JoinPolicy)}>
    {policies.map(([id, label]) => <option value={id} key={id}>{label}</option>)}
  </select>;
}

export function CreateConsortium({ command, pending, close }: { command: Command; pending: boolean; close: () => void }) {
  const [policy, setPolicy] = useState<JoinPolicy>("open");
  return <ConsortiumModal title="Create Consortium" size="create" close={close}>
    <form onSubmit={async (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      if (await command({ operation: "create", name: String(data.get("name")), policy, minimum_level: Number(data.get("level")) })) close();
    }}>
      <div className="consortium-form-rows">
        <label><span>Consortium name</span><input name="name" autoFocus placeholder="Consortium name" required maxLength={40} /></label>
        <label><span>Join policy</span><PolicySelect value={policy} change={setPolicy} /></label>
        <label><span>Minimum company level</span><input type="number" name="level" min={1} max={999} required defaultValue="1" /></label>
      </div>
      <p className="consortium-help">{policyHelp[policy]}</p>
      <div className="consortium-modal-buttons"><button className="btn yellow" disabled={pending}>Create Consortium</button>
        <button className="btn" type="button" onClick={close}>Cancel</button></div>
    </form>
  </ConsortiumModal>;
}

function InviteCompany({ group, pending, command, close }: { group: string; pending: boolean; command: Command; close: () => void }) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<InvitationPreview>();
  const [finding, setFinding] = useState(false);
  const [missing, setMissing] = useState(false);
  const sequence = useRef(0);
  return <ConsortiumModal title="Invite Company" size="invite" close={close}>
    <p className="consortium-help invite-label">Find company by name or stable ID</p>
    <form className="consortium-invite-search" onSubmit={async (event) => {
      event.preventDefault();
      const current = ++sequence.current;
      setFinding(true);
      setResult(undefined);
      setMissing(false);
      try {
        const match = await previewInvitation(group, query);
        if (sequence.current === current) setResult(match);
      } catch {
        if (sequence.current === current) setMissing(true);
      } finally {
        if (sequence.current === current) setFinding(false);
      }
    }}>
      <input name="query" aria-label="Find company" placeholder="Find Company" value={query} autoFocus onChange={(event) => {
        sequence.current += 1; setQuery(event.target.value); setResult(undefined); setMissing(false); setFinding(false);
      }} />
      <button className="btn" disabled={finding || !query.trim()}>Find</button>
    </form>
    <p className="consortium-invite-resolved">{result ? result.identity.name + " · Level " + result.identity.level + " · " + result.identity.id :
      missing ? "Company not found in local directory" : "Enter a company name or ID"}</p>
    <p className="consortium-invite-eligibility" role="status">{result?.reason ?? (missing ? "Check the name or stable ID" : "")}</p>
    <div className="consortium-modal-buttons"><button className="btn" onClick={close}>Cancel</button>
      <button className="btn yellow" disabled={!result?.eligible || pending} onClick={async () => {
        if (result && await command({ operation: "invite", group, query: result.identity.id })) close();
      }}>Send Invitation</button></div>
  </ConsortiumModal>;
}

type Confirmation = { title: string; message: string; label: string; action: ConsortiumCommand };

export function ConsortiumRoster({ group, role, level, current, pending, command, showProfile }: {
  group: Consortium; role: MemberRole; level?: ConsortiumLevel; current: string; pending: boolean; command: Command; showProfile: OpenProfile;
}) {
  const [invite, showInvite] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [menu, setMenu] = useState<{ id: string; x: number; y: number }>();
  const [policy, setPolicy] = useState(group.policy);
  const focused = menu && group.members[menu.id];
  const chairman = role === "chairman";
  const manager = chairman || role === "board_member";
  const members = Object.values(group.members).sort((a, b) =>
    Object.keys(roleName).indexOf(a.role) - Object.keys(roleName).indexOf(b.role) || a.identity.name.localeCompare(b.identity.name));
  const applications = Object.values(group.applications);
  useEffect(() => {
    if (!menu) return;
    function escape(event: KeyboardEvent) { if (event.key === "Escape") setMenu(undefined); }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [menu]);

  function openProfile(member: Membership) {
    setMenu(undefined);
    showProfile(member.identity.id === current ? undefined : consortiumPlayerProfile(group.name, member));
  }
  return <div className="consortium-pane roster-pane">
    <header className="roster-heading"><h2>Members&nbsp; {members.length} / {level?.member_capacity ?? 10}</h2>
      {manager && <button className="btn" onClick={() => showInvite(true)}>Invite Player</button>}
    </header>
    <div className="roster-housing">
      <div className="roster-columns" aria-hidden="true"><span>Company</span><span>Level</span><span>Role</span><span>Contribution</span></div>
      <div className="roster-scroll">
        {members.map((member) => <article className="roster-row" data-role={member.role} key={member.identity.id}
          onContextMenu={(event) => {
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            setMenu({ id: member.identity.id, x: event.clientX || box.left, y: event.clientY || box.bottom });
          }}>
          <button className="member-profile-link" onClick={() => openProfile(member)} title={"Open profile · " + member.identity.name}
            aria-label={"Open profile for " + member.identity.name}>{member.identity.name}</button>
          <div className="roster-level">
            <span>{member.identity.level}</span>
            <CompanyBadge level={member.identity.level} className="roster-level-badge" />
          </div>
          <strong>{roleName[member.role]}</strong><span>{count(member.lifetime)}</span>
        </article>)}
        {manager && !!applications.length && <section className="pending-applications">
          <h3>Pending Applications</h3><p>Max 3 · Each expires after 12 hours</p>
          {applications.map(({ identity }) => <div className="application-row" key={identity.id}>
            <strong>{identity.name} · Level {identity.level}</strong>
            <button className="btn" disabled={pending} onClick={() => void command({ operation: "application_decision", group: group.id, company: identity.id, accept: true })}>Accept</button>
            <button className="btn red" disabled={pending} onClick={() => void command({ operation: "application_decision", group: group.id, company: identity.id, accept: false })}>Reject</button>
          </div>)}
        </section>}
      </div>
    </div>
    {chairman ? <form className="consortium-management" onSubmit={(event) => {
      event.preventDefault();
      const minimum = Number(new FormData(event.currentTarget).get("minimum"));
      void command({ operation: "settings", group: group.id, policy, minimum_level: minimum });
    }}>
      <h2>Management Settings</h2>
      <div className="consortium-management-controls">
        <label>Join Policy<PolicySelect value={policy} change={setPolicy} /></label>
        <label>Minimum Level<input type="number" name="minimum" min={1} max={999} required defaultValue={group.minimum_level} /></label>
        <button className="btn" disabled={pending}>Save Settings</button>
      </div>
      <button className="btn red management-danger" type="button" onClick={() => setConfirmation({
        title: "Disband Consortium", label: "Disband", action: { operation: "disband", group: group.id },
        message: "The Consortium will be permanently dissolved, including its XP, level and membership records. Active Contracts expire and their pending personal rewards are forfeited. Delivered goods are not returned. Rewards already granted to companies are retained.",
      })}>Disband Consortium</button>
    </form> : <button className="btn red management-danger" onClick={() => {
      const active = Object.values(group.deals).some((deal) => deal.status === "active");
      setConfirmation({ title: "Leave Consortium", label: "Leave Consortium", action: { operation: "leave", group: group.id },
        message: "Membership in " + group.name + " ends immediately. Delivered goods are not returned." +
          (active ? " Leaving forfeits personal rewards for every active Contract." : "") + " The Consortium retains its progress." });
    }}>Leave Consortium</button>}
    {focused && menu && <div className="consortium-menu-layer" onPointerDown={(event) => {
      if (event.target === event.currentTarget) setMenu(undefined);
    }}>
      <div className="consortium-member-menu" role="menu" style={{ left: Math.min(menu.x, window.innerWidth - 243),
        top: Math.min(menu.y, window.innerHeight - (chairman && focused.role !== "chairman" ? 150 : 40)) }}>
        <button role="menuitem" autoFocus onClick={() => openProfile(focused)}>Open Player Profile</button>
        {chairman && focused.role !== "chairman" && <>
          <hr />
          <button role="menuitem" disabled={pending} onClick={() => {
            setMenu(undefined);
            void command({ operation: "change_role", group: group.id, company: focused.identity.id,
              role: focused.role === "board_member" ? "member" : "board_member" });
          }}>{focused.role === "board_member" ? "Demote to Member" : "Promote to Board Member"}</button>
          <button role="menuitem" disabled={pending} onClick={() => {
            setMenu(undefined); void command({ operation: "remove", group: group.id, company: focused.identity.id });
          }}>Remove from Consortium</button>
          <button role="menuitem" onClick={() => {
            setMenu(undefined);
            setConfirmation({ title: "Transfer Leadership", label: "Transfer", action: { operation: "transfer", group: group.id, company: focused.identity.id },
              message: "Appoint " + focused.identity.name + " as Chairman? You will become a Board Member and lose chairman-only management permissions." });
          }}>Transfer Leadership</button>
        </>}
      </div>
    </div>}
    {invite && <InviteCompany group={group.id} pending={pending} command={command} close={() => showInvite(false)} />}
    {confirmation && <ConsortiumModal title={confirmation.title} size="confirm" close={() => setConfirmation(undefined)}>
      <p className="consortium-confirm-message">{confirmation.message}</p>
      <div className="consortium-modal-buttons"><button className="btn" autoFocus onClick={() => setConfirmation(undefined)}>Cancel</button>
        <button className="btn red" disabled={pending} onClick={async () => {
          if (await command(confirmation.action)) setConfirmation(undefined);
        }}>{confirmation.label}</button></div>
    </ConsortiumModal>}
  </div>;
}
