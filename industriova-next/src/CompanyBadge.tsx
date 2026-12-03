import { Art } from "./Ui";

const ranks = [
  { level: 100, title: "Magnate", image: "ranks/magnate.png" },
  { level: 75, title: "Industry Leader", image: "ranks/industry-leader.png" },
  { level: 50, title: "Manufacturer", image: "ranks/manufacturer.png" },
  { level: 25, title: "Industrialist", image: "ranks/industrialist.png" },
  { level: 10, title: "Entrepreneur", image: "ranks/entrepreneur.png" },
  { level: 1, title: "Founder", image: "ranks/founder.png" },
];

function rankForLevel(level: number) {
  return ranks.find((entry) => level >= entry.level) ?? ranks[ranks.length - 1]!;
}

export function companyTitle(level: number) {
  return rankForLevel(level).title;
}

export function CompanyBadge({ level, className = "company-level" }: { level: number; className?: string }) {
  const rank = rankForLevel(level);
  return <div className={className} title={rank.title + " · Level " + rank.level} data-rank={rank.level}>
    <Art path={rank.image} />
  </div>;
}
