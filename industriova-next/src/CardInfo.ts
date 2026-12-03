import { count, title } from "./format";
import type { HoverDetails, InfoRow } from "./HoverInfo";
import type { Card, CardDefinition, Catalog, DailyOffer, Snapshot } from "./types";

const freightFacilities: Record<string, string> = {
  garage_depot: "Garage Depot", rail_station: "Rail Station", harbor: "Seaport", airport: "Air Terminal",
};
const routeNames = { market: "Market / Sell", contract: "Contract", consortium: "Consortium Contract" };
const kindName = (definition: CardDefinition) => definition.kind === "machine" ? definition.name : title(definition.kind);
const freightType = (definition: CardDefinition) => title(definition.id.split(".")[1] ?? "Freight");
const resourceName = (catalog: Catalog, id: string) => catalog.resources[id]?.name ?? title(id);
const format = (value: number | null | undefined, suffix = "") => value == null ? "—" : count(value) + suffix;
const travelTime = (value: number | null | undefined) => {
  if (value == null) return "Unavailable";
  const seconds = Math.ceil(value);
  const minutes = Math.floor(seconds / 60);
  return minutes ? minutes + "m " + String(seconds % 60).padStart(2, "0") + "s" : seconds + "s";
};
const throughput = (value: number | null | undefined) => value == null ? "Unavailable" :
  (value > 0 && (value < .01 || value >= 1e9) ? Number(value.toPrecision(3)).toString() :
    value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })) + " units/min";

export function ownedCardInfo(card: Card, definition: CardDefinition, catalog: Catalog, snapshot: Snapshot,
  mode: "installed" | "assignment" | "inventory", status?: string, owned?: number): HoverDetails {
  const quote = snapshot.card_quotes[card.id];
  const recipe = card.recipe ? catalog.recipes[card.recipe] : undefined;
  const rarity: InfoRow = ["Rarity", title(card.rarity)];
  const bonus: InfoRow = ["Bonus", "+" + card.bonus.toFixed(1) + "%"];
  let rows: InfoRow[] = [rarity, ["Type", kindName(definition)], bonus];
  if (definition.kind === "freight") {
    if (mode === "inventory") {
      rows.push(["Transport Capacity", format(quote?.base.freight_capacity)],
        ["Transport Time", format(quote?.base.transit, "s")],
        ["Full-load capacity", quote?.base.freight_per_cycle == null ? "Unavailable" : quote.base.freight_per_cycle.toFixed(2) + "/cycle"],
        ["Facility", freightFacilities[definition.family ?? ""] ?? "Freight"]);
    } else {
      const { freight_cards, observing, measuring } = snapshot.resource_overview;
      const rate = (freight_cards[card.id] ?? []).reduce((total, channel) => total + channel, 0);
      const actual = observing <= 0 ? "MEASURING…" :
        throughput(rate) + (measuring ? "\nMEASURING… " + Math.round(observing) + "/60s" : "");
      const route = card.route;
      rows = [["Freight Type", freightType(definition)], rarity, bonus,
        ["Capacity", format(quote?.freight_capacity)], ["Travel Time", travelTime(quote?.transit)],
        ["Full-load capacity", quote?.freight_per_cycle == null ? "Unavailable" : quote.freight_per_cycle.toFixed(2) + "/cycle"],
        ["Theoretical Throughput", throughput(quote?.freight_per_minute)], ["Actual Throughput", actual],
        ["Assignment", route ? resourceName(catalog, route.resource) + " → " + routeNames[route.destination] : "Unassigned"]];
      if (status) rows.push(["Status", title(status)]);
    }
  } else if (definition.kind === "energy") {
    rows.push(["Generation", format(mode === "inventory" ? quote?.base.generation : quote?.power, " MW")]);
    if (definition.fuel) {
      const fuel = resourceName(catalog, definition.fuel);
      if (mode === "inventory") rows.push(["Fuel", fuel], ["Consumption", format(quote?.base.fuel_cycle, "/cycle")]);
      else rows.push(["Fuel / Cycle", format(quote?.fuel_cycle, " " + fuel)]);
    }
  } else if (mode === "inventory") {
    rows.push(["Effective Output", format(quote?.base.output)], ["Power Demand", format(quote?.base.power, " MW")]);
  } else {
    rows.push(["Resource", recipe?.name ?? "No resource selected"],
      ["Output", format(quote?.output ?? quote?.base.output, "/cycle")],
      ["Power", format(quote?.power ?? quote?.base.power, " MW")]);
    if (recipe && Object.keys(quote?.inputs ?? {}).length) {
      rows.push(["Inputs / Cycle", Object.entries(quote!.inputs).map(([id, amount]) =>
        count(amount) + " " + resourceName(catalog, id)).join(", ")]);
    }
  }
  if (mode === "inventory") {
    rows.unshift(["MK", String(card.mk)]);
    rows.splice(4, 0, ["Status", "Available"], ["Owned", String(owned ?? 1)]);
  }
  return { title: definition.name, icon: definition.asset, rows };
}

export function supplyCardInfo(definition: CardDefinition, catalog: Catalog, snapshot: Snapshot, offer: DailyOffer | undefined,
  purchased: boolean, owned: number): HoverDetails {
  const price = offer?.price ?? definition.price;
  const stats = offer ? snapshot.daily_card_stats[definition.id] : undefined;
  const rows: InfoRow[] = [["Card Type", title(definition.kind)], ["Rarity", offer ? "Uncommon" : "Common"],
    ["Bonus", "+" + (offer?.bonus ?? 0).toFixed(1) + "%"]];
  if (definition.kind === "freight") {
    rows.push(["Freight Type", freightType(definition)],
      ["Capacity", format(stats?.freight_capacity ?? definition.freight_capacity)],
      ["Transport Time", travelTime(stats?.transit ?? definition.transit)],
      ["Facility", freightFacilities[definition.family ?? ""] ?? "Freight"]);
  } else if (definition.kind === "energy") {
    rows.push(["Primary", "Generation " + format(stats?.generation ?? definition.power, " MW")],
      ["Secondary", definition.fuel ? "Fuel " + resourceName(catalog, definition.fuel) + " " +
        format(definition.fuel_per_minute, "/min") : "No Fuel Required"]);
  } else {
    rows.push(["Primary", "Output " + format(stats?.output ?? definition.base_output)],
      ["Secondary", "Power Demand " + format(stats?.power ?? definition.base_power, " MW")]);
  }
  rows.push(["Price", price.toLocaleString("en-US", { style: "currency", currency: "USD" })],
    ["Owned", String(owned)], ["State", purchased ? "SOLD" : "AVAILABLE"]);
  return { title: definition.name, icon: definition.asset, rows };
}
