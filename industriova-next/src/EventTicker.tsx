import { useEffect, useRef, useState, type CSSProperties } from "react";
import { count, integer, title } from "./format";
import type { Activity } from "./types";

const aggregationMs = 3000;
const displayMs = 2500;
const slideMs = 400;
const aggregateLabels = {
  cash: "Income",
  xp: "Company Progress",
  rp: "Research rewards",
  delivery: "Freight deliveries",
  contract: "Contracts completed",
  unlock: "Production unlocked",
  research: "Research updates",
  production: "Production milestones",
  build: "Facility updates",
};
type Kind = keyof typeof aggregateLabels;
type Notice = { kind: Kind; label: string; amount: number; count: number; groupKey?: string };
type Entry = Notice & { key: number };
type Pending = Map<Kind, { notice: Notice; due: number }>;
type Queue = Map<Kind, Notice>;
const contractXpLabels: Record<string, string> = {
  "regular contracts": "Regular Contract", "daily contracts": "Daily Contract", "weekly contracts": "Weekly Contract",
};

function notices(event: Activity): Notice[] {
  const { kind, message, amount = 0 } = event;
  const label = event.label ?? message;
  const make = (type: Kind, name = label, groupKey = event.group_key): Notice =>
    ({ kind: type, label: name, amount, count: 1, groupKey });
  switch (kind) {
    case "freight": return [make("cash", title(label))];
    case "xp": return [make("xp", contractXpLabels[label] ?? title(label))];
    case "cash": case "delivery": case "rp": return [make(kind)];
    case "contract": case "consortium": {
      if (event.amount === undefined) return [];
      const reward = make("cash", "Contract Reward", "");
      return [make("contract"), ...(amount > 0 ? [reward] : [])];
    }
    case "unlock": case "research": case "production": case "build": return [make(kind)];
    default: return [];
  }
}

function merge(first: Notice, next: Notice): Notice {
  const sameSource = first.label === next.label && first.groupKey === next.groupKey;
  return { ...first, label: sameSource ? first.label : aggregateLabels[first.kind],
    groupKey: sameSource ? first.groupKey : undefined,
    amount: first.amount + next.amount, count: first.count + next.count };
}

function flushDue(pending: Pending, ready: Queue, now: number) {
  for (const [kind, bucket] of pending) {
    if (now < bucket.due) continue;
    pending.delete(kind);
    const previous = ready.get(kind);
    ready.set(kind, previous ? merge(previous, bucket.notice) : bucket.notice);
  }
}

function observedNotices(events: Activity[]) {
  const research: Notice[] = [];
  const other: Notice[] = [];
  const deliveries = new Map<string, Notice>();
  for (const event of events) {
    for (const notice of notices(event)) {
      if (notice.kind === "rp") {
        research.push(notice);
      } else if (notice.kind === "delivery" && notice.groupKey) {
        const key = event.at + ":" + notice.groupKey;
        const existing = deliveries.get(key);
        if (existing) existing.amount += notice.amount;
        else {
          other.push(notice);
          deliveries.set(key, notice);
        }
      } else {
        other.push(notice);
      }
    }
  }
  return [...research, ...other];
}

function accent(entry: Notice): string {
  switch (entry.kind) {
    case "cash": return "+$" + integer(entry.amount);
    case "xp": return "+" + count(entry.amount) + " XP";
    case "rp": return "+" + integer(entry.amount) + " RP";
    case "delivery": return count(entry.amount);
    case "contract": return "DONE";
    case "unlock": return "NEW";
    case "research": return "Research";
    case "production": return "Production";
    case "build": return "Facilities";
  }
}

export function EventTicker({ activity }: { activity: Activity[] }) {
  const seen = useRef(activity[0]?.serial ?? 0);
  const pending = useRef<Pending>(new Map());
  const ready = useRef<Queue>(new Map());
  const [entries, setEntries] = useState<Entry[]>([]);

  useEffect(() => {
    let nextAt = 0;
    let key = 0;
    let departure: number | undefined;
    const timer = window.setInterval(() => {
      const now = performance.now();
      flushDue(pending.current, ready.current, now);
      if (now < nextAt) return;
      const event = ready.current.values().next().value;
      if (!event) return;
      ready.current.delete(event.kind);
      nextAt = now + displayMs;
      const entry = { ...event, key: key++ };
      setEntries((current) => [entry, ...current].slice(0, 4));
      departure = window.setTimeout(() => {
        setEntries((current) => current.length > 3 ? current.slice(0, 3) : current);
      }, slideMs);
    }, 250);
    return () => { window.clearInterval(timer); window.clearTimeout(departure); };
  }, []);

  useEffect(() => {
    const fresh = activity.filter((event) => (event.serial ?? 0) > seen.current).reverse();
    if (!fresh.length) return;
    const now = performance.now();
    flushDue(pending.current, ready.current, now);
    for (const notice of observedNotices(fresh)) {
      const bucket = pending.current.get(notice.kind);
      if (bucket) bucket.notice = merge(bucket.notice, notice);
      else pending.current.set(notice.kind, { notice, due: now + aggregationMs });
    }
    seen.current = fresh.at(-1)?.serial ?? seen.current;
  }, [activity]);

  return <div className="event-ticker" aria-label="Recent company events" aria-live="polite" aria-relevant="additions">
    {entries.map((entry, index) => {
      const label = entry.label + (entry.count > 1 ? " ×" + entry.count : "");
      const caption = accent(entry);
      return <div className="ticker-entry" key={entry.key} data-kind={entry.kind} aria-hidden={index > 2}
        title={caption + " · " + label} style={{ "--ticker-slot": index } as CSSProperties}>
        <strong>{caption}</strong><span>{label}</span>
      </div>;
    })}
  </div>;
}
