use crate::{
    actions::{compatible, money},
    catalog::{catalog, Recipe},
    model::{Card, Destination, Game, EPSILON},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct ContractBook {
    pub active: BTreeMap<String, Contract>,
    pub priorities: BTreeMap<String, u8>,
    pub last: BTreeMap<String, String>,
    pub repeat: Vec<String>,
    pub finished_periods: BTreeMap<String, u64>,
    pub completed: u64,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Contract {
    pub id: u64,
    pub requirements: BTreeMap<String, f64>,
    pub delivered: BTreeMap<String, f64>,
    pub cash: f64,
    pub xp: f64,
    pub rp: u32,
    pub group_xp: f64,
    pub period: u64,
    pub expires: Option<u64>,
}

impl Contract {
    pub fn terms(&self) -> ContractTerms {
        ContractTerms {
            requirements: self.requirements.clone(),
            cash: self.cash,
            xp: self.xp,
            rp: self.rp,
            offer_id: None,
            group_xp: None,
        }
    }

    fn needed(&self, resource: &str) -> f64 {
        (self.requirements.get(resource).copied().unwrap_or_default()
            - self.delivered.get(resource).copied().unwrap_or_default())
        .max(0.)
    }
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub struct ContractTerms {
    pub offer_id: Option<u64>,
    pub group_xp: Option<f64>,
    pub requirements: BTreeMap<String, f64>,
    pub cash: f64,
    pub xp: f64,
    pub rp: u32,
}

#[derive(Clone, Copy, Serialize)]
pub struct ContractKind {
    pub id: &'static str,
    pub slots: usize,
    pub minutes: f64,
    pub cash_bonus: f64,
    pub xp_scale: f64,
    pub rp: u32,
}

pub const PERSONAL: [ContractKind; 3] = [
    ContractKind {
        id: "regular",
        slots: 2,
        minutes: 8.,
        cash_bonus: 0.,
        xp_scale: 1.,
        rp: 0,
    },
    ContractKind {
        id: "daily",
        slots: 3,
        minutes: 60.,
        cash_bonus: 0.2,
        xp_scale: 2.,
        rp: 1,
    },
    ContractKind {
        id: "weekly",
        slots: 4,
        minutes: 240.,
        cash_bonus: 0.4,
        xp_scale: 4.,
        rp: 3,
    },
];

pub const GROUP: [ContractKind; 2] = [
    ContractKind {
        id: "daily",
        slots: 3,
        minutes: 120.,
        cash_bonus: 0.15,
        xp_scale: 2.,
        rp: 0,
    },
    ContractKind {
        id: "weekly",
        slots: 4,
        minutes: 480.,
        cash_bonus: 0.25,
        xp_scale: 4.,
        rp: 1,
    },
];

pub fn period(kind: &str, now: u64) -> u64 {
    match kind {
        "daily" => now / 86_400,
        "weekly" => (now / 86_400).saturating_sub(4) / 7,
        _ => 0,
    }
}

pub(crate) fn cutoff(kind: &str, now: u64) -> Option<u64> {
    match kind {
        "daily" => Some((period(kind, now) + 1) * 86_400),
        "weekly" => Some(((period(kind, now) + 1) * 7 + 4) * 86_400),
        _ => None,
    }
}

pub fn vehicle_stats(game: &Game, card: &Card) -> (f64, f64) {
    let model = &catalog().cards[&card.definition];
    (
        model.freight_capacity.unwrap_or_default()
            * card.output_scale()
            * game.multiplier("freight_capacity", None),
        model.transit.unwrap_or_default() * (1. + card.bonus / 200.),
    )
}

fn usable_cards(game: &Game) -> Vec<&Card> {
    let installed = game.installed();
    let mut usable: Vec<_> = installed
        .iter()
        .filter_map(|id| game.cards.get(*id))
        .collect();
    let mut free: Vec<_> = game
        .facilities
        .iter()
        .flat_map(|facility| {
            facility
                .lines
                .iter()
                .flat_map(|line| &line.slots)
                .filter(|slot| slot.is_none())
                .map(move |_| facility)
        })
        .collect();
    let mut uninstalled: Vec<_> = game
        .cards
        .values()
        .filter(|card| !installed.contains(card.id.as_str()))
        .collect();
    uninstalled.sort_by(|left, right| {
        right
            .output_scale()
            .total_cmp(&left.output_scale())
            .then(left.id.cmp(&right.id))
    });
    for card in uninstalled {
        if let Some(index) = free
            .iter()
            .position(|unit| compatible(unit, &catalog().cards[&card.definition]))
        {
            free.remove(index);
            usable.push(card);
        }
    }
    usable
}

#[derive(Clone)]
struct Work {
    minutes: BTreeMap<String, f64>,
    energy: f64,
    footprint: BTreeMap<String, f64>,
}

fn production_work(
    game: &Game,
    id: &str,
    producers: &BTreeMap<&str, &Recipe>,
    cards: &[&Card],
    power: f64,
    cache: &mut BTreeMap<String, Option<Work>>,
) -> Option<Work> {
    if let Some(work) = cache.get(id) {
        return work.clone();
    }
    // Break recursion if a future catalog introduces a cyclic recipe.
    cache.insert(id.into(), None);
    let recipe = *producers.get(id)?;
    let mut pool: Vec<_> = cards
        .iter()
        .copied()
        .filter(|card| {
            card.definition == recipe.machine && card.recipe.as_deref() == Some(recipe.id.as_str())
        })
        .collect();
    let configured = !pool.is_empty();
    if !configured {
        pool.extend(
            cards
                .iter()
                .copied()
                .filter(|card| card.definition == recipe.machine)
                .min_by(|left, right| left.output_scale().total_cmp(&right.output_scale())),
        );
    }
    pool.sort_by(|left, right| left.power_scale().total_cmp(&right.power_scale()));
    let mut used = 0.;
    let mut output = 0.;
    let mut bonus = f64::INFINITY;
    let mut batch = 0_f64;
    let ingredients: f64 = recipe.inputs.values().sum();
    let mut work_key = recipe.output.clone();
    for card in pool {
        let draw = card.power_scale() * recipe.power;
        if used + draw > power + EPSILON {
            continue;
        }
        used += draw;
        output += recipe.amount * card.output_scale() * 60. / recipe.seconds
            * game.multiplier("production_speed", None);
        bonus = bonus.min(card.output_scale() / card.scale());
        batch = batch.max(recipe.amount * card.output_scale() + ingredients * card.scale());
        if !configured {
            work_key = card
                .recipe
                .as_ref()
                .map(|id| catalog().recipes[id].output.clone())
                .unwrap_or_else(|| format!("unconfigured:{}", card.id));
        }
    }
    if output <= 0. {
        return None;
    }
    let mut work = Work {
        minutes: [(work_key, 1. / output)].into(),
        energy: used / output,
        footprint: [(recipe.output.clone(), batch)].into(),
    };
    for (input, amount) in &recipe.inputs {
        let upstream = production_work(game, input, producers, cards, power, cache)?;
        let ratio = amount / (recipe.amount * bonus);
        for (key, minutes) in upstream.minutes {
            *work.minutes.entry(key).or_default() += ratio * minutes;
        }
        work.energy += ratio * upstream.energy;
        work.footprint.extend(upstream.footprint);
    }
    if work.footprint.values().sum::<f64>() > game.warehouse_capacity() + EPSILON {
        return None;
    }
    cache.insert(id.into(), Some(work.clone()));
    Some(work)
}

fn capacity_mode(
    game: &Game,
    cards: &[&Card],
    producers: &BTreeMap<&str, &Recipe>,
    independent: f64,
    fuels: &[(&Card, &str)],
    freight: f64,
) -> BTreeMap<String, f64> {
    let mut power = independent;
    let mut fuel_rates = BTreeMap::new();
    for (card, resource) in fuels {
        let definition = &catalog().cards[&card.definition];
        power += definition.power.unwrap_or_default()
            * card.output_scale()
            * game.multiplier("energy_output", None);
        *fuel_rates.entry(*resource).or_insert(0.) +=
            definition.fuel_per_minute.unwrap_or_default() * card.scale();
    }
    let mut cache = BTreeMap::new();
    let mut fuel_work = BTreeMap::new();
    let mut fuel_power = 0.;
    for (resource, rate) in fuel_rates {
        if independent <= 0. && game.produced.get(resource).copied().unwrap_or_default() <= 0. {
            return BTreeMap::new();
        }
        let Some(work) = production_work(game, resource, producers, cards, power, &mut cache)
        else {
            return BTreeMap::new();
        };
        fuel_power += work.energy * rate;
        for (key, effort) in work.minutes {
            *fuel_work.entry(key).or_insert(0.) += effort * rate;
        }
    }
    if fuel_power >= power || fuel_work.values().any(|load| *load > 1.) {
        return BTreeMap::new();
    }
    producers
        .keys()
        .filter_map(|id| {
            let work = production_work(game, id, producers, cards, power, &mut cache)?;
            let mut rate = work
                .minutes
                .iter()
                .map(|(key, effort)| (1. - fuel_work.get(key).copied().unwrap_or(0.)) / effort)
                .fold(freight, f64::min);
            if work.energy > 0. {
                rate = rate.min((power - fuel_power) / work.energy);
            }
            if rate > 0. {
                Some((id.to_string(), rate))
            } else {
                None
            }
        })
        .collect()
}

pub fn capacity(game: &Game) -> BTreeMap<String, f64> {
    let cards = usable_cards(game);
    let freight: f64 = cards
        .iter()
        .filter(|card| catalog().cards[&card.definition].kind == "freight")
        .map(|card| {
            let (load, seconds) = vehicle_stats(game, card);
            load * 60. / seconds
        })
        .sum();
    if freight <= 0. {
        return BTreeMap::new();
    }
    let producers = catalog()
        .recipes
        .values()
        .filter(|recipe| game.unlocked(recipe))
        .map(|recipe| (recipe.output.as_str(), recipe))
        .collect();
    let mut power = 0.;
    let mut fuels = Vec::new();
    for card in &cards {
        let definition = &catalog().cards[&card.definition];
        if let Some(output) = definition.power {
            if let Some(fuel) = &definition.fuel {
                fuels.push((*card, fuel.as_str()));
            } else {
                power += output * card.output_scale() * game.multiplier("energy_output", None);
            }
        }
    }
    let mut rates = capacity_mode(game, &cards, &producers, power, &[], freight);
    fuels.retain(|(_, fuel)| {
        rates.contains_key(*fuel) || game.produced.get(*fuel).copied().unwrap_or_default() > 0.
    });
    if !fuels.is_empty() {
        let mut ordered = fuels.clone();
        ordered.sort_by(|(left, _), (right, _)| {
            let a = &catalog().cards[&left.definition];
            let b = &catalog().cards[&right.definition];
            (a.fuel_per_minute.unwrap_or_default() * left.scale())
                .total_cmp(&(b.fuel_per_minute.unwrap_or_default() * right.scale()))
                .then_with(|| {
                    (b.power.unwrap_or_default() * right.output_scale())
                        .total_cmp(&(a.power.unwrap_or_default() * left.output_scale()))
                })
                .then_with(|| left.id.cmp(&right.id))
        });
        let single: BTreeMap<_, _> = ordered
            .into_iter()
            .rev()
            .map(|entry| (entry.1, entry))
            .collect();
        for mode in std::iter::once(fuels).chain(single.into_values().map(|entry| vec![entry])) {
            for (id, rate) in capacity_mode(game, &cards, &producers, power, &mode, freight) {
                let current = rates.entry(id).or_insert(0.);
                *current = current.max(rate);
            }
        }
    }
    rates
}

impl Game {
    pub fn contract_candidates(&self, rates: &BTreeMap<String, f64>) -> Vec<String> {
        let data = catalog();
        let installed: BTreeSet<_> = self
            .installed()
            .into_iter()
            .filter_map(|id| self.cards[id].recipe.as_ref())
            .map(|id| data.recipes[id].output.as_str())
            .collect();
        rates
            .keys()
            .filter(|id| self.stock_of(id) > 0. || installed.contains(id.as_str()))
            .cloned()
            .collect()
    }

    pub fn preview_contract(
        &self,
        kind: &str,
        products: &[String],
        now: u64,
        group: bool,
    ) -> Result<ContractTerms, String> {
        if group {
            return self.consortium_quote(kind, products, now);
        }
        let mut estimate = self.clone();
        estimate.accept_contract(kind, products, false, now, false)?;
        Ok(estimate.contracts.active[kind].terms())
    }

    pub fn accept_contract(
        &mut self,
        kind: &str,
        products: &[String],
        repeat: bool,
        now: u64,
        group: bool,
    ) -> Result<(), String> {
        if group {
            return self.start_consortium(kind, products, None, now);
        }
        let quote = *PERSONAL
            .iter()
            .find(|row| row.id == kind)
            .ok_or("Unknown contract category.")?;
        if repeat && kind != "regular" {
            return Err("Only Regular Contracts can repeat automatically.".into());
        }
        let chosen = products.iter().collect::<BTreeSet<_>>();
        if chosen.len() != quote.slots || products.len() != quote.slots {
            return Err(format!("Choose {} distinct products.", quote.slots));
        }
        if self.contracts.active.contains_key(kind) {
            return Err("This category already has an active contract.".into());
        }
        let period = period(kind, now);
        if kind != "regular" && self.contracts.finished_periods.get(kind) == Some(&period) {
            return Err("This contract has already been completed for the current period.".into());
        }
        let rates = capacity(self);
        let candidates: BTreeSet<_> = self.contract_candidates(&rates).into_iter().collect();
        if let Some(id) = products.iter().find(|id| !candidates.contains(*id)) {
            return Err(format!("Product is not eligible for this contract: {id}"));
        }
        if products
            .iter()
            .any(|id| rates.get(id).copied().unwrap_or_default() <= 0.)
        {
            return Err(
                "Selected products need a complete powered chain, paid slots and Freight.".into(),
            );
        }
        let data = catalog();
        let value = quote.minutes
            / products
                .iter()
                .map(|id| 1. / (rates[id] * data.resources[id].price))
                .sum::<f64>();
        let requirements: BTreeMap<_, _> = products
            .iter()
            .map(|id| {
                (
                    id.clone(),
                    (value / data.resources[id].price).floor().max(1.),
                )
            })
            .collect();
        let cash: f64 = requirements
            .iter()
            .map(|(id, quantity)| {
                let base = data.resources[id].price;
                let modifier = self.multiplier("value", Some(id));
                let contract = self.multiplier("contract_value", None) - 1.;
                base * (modifier + contract) * quantity
            })
            .sum();
        let work: f64 = requirements
            .iter()
            .map(|(id, amount)| {
                data.recipes
                    .values()
                    .find(|recipe| recipe.output == *id)
                    .map(|recipe| recipe.value)
                    .unwrap_or(1.)
                    * amount
            })
            .sum();
        let xp =
            20. * work.max(1.).sqrt() * (1. + (self.level as f64).ln_1p() / 4.) * quote.xp_scale;
        let contract = Contract {
            id: self.id(),
            requirements,
            delivered: BTreeMap::new(),
            cash: money(cash * (1. + quote.cash_bonus)),
            xp: money(xp),
            rp: quote.rp,
            group_xp: 0.,
            period,
            expires: cutoff(kind, now),
        };
        self.contracts.active.insert(kind.into(), contract);
        if kind == "regular" {
            self.contracts.repeat = if repeat {
                products.to_vec()
            } else {
                Vec::new()
            };
        }
        self.note("contract", format!("{kind} contract accepted"));
        Ok(())
    }

    pub fn cancel_contract(&mut self, kind: &str) -> Result<(), String> {
        let active = self
            .contracts
            .active
            .remove(kind)
            .ok_or("This category has no active contract.")?;
        let quotes: BTreeMap<_, _> = self
            .shipments
            .iter()
            .map(|shipment| (shipment.id, self.sale_price(&shipment.route.resource)))
            .collect();
        for shipment in &mut self.shipments {
            if shipment.route.destination == Destination::Contract
                && shipment.allocations.contains_key(&active.id)
            {
                if shipment.allocations.len() == 1 {
                    shipment.route.destination = Destination::Market;
                    shipment.allocations.clear();
                    shipment.cancelled_prices.clear();
                    shipment.unit_price = quotes[&shipment.id];
                } else {
                    shipment
                        .cancelled_prices
                        .insert(active.id, quotes[&shipment.id]);
                }
            }
        }
        if kind == "regular" {
            self.contracts.repeat.clear();
        }
        self.contracts.last.insert(kind.into(), "Cancelled".into());
        Ok(())
    }

    pub fn expire_contracts(&mut self, now: u64) {
        self.consortium.expire(now);
        self.contracts.active.retain(|kind, contract| {
            let expired = contract.expires.is_some_and(|end| end <= now);
            if expired {
                self.contracts.last.insert(kind.clone(), "Expired".into());
            }
            !expired
        });
    }

    pub fn renew_regular(&mut self, now: u64) {
        if self.contracts.repeat.is_empty() || self.contracts.active.contains_key("regular") {
            return;
        }
        let products = self.contracts.repeat.clone();
        if self
            .accept_contract("regular", &products, true, now, false)
            .is_err()
        {
            self.contracts
                .last
                .insert("regular".into(), "Waiting for production capacity".into());
        }
    }

    pub fn route_targets(&self, resource: &str) -> Vec<Destination> {
        if self.stock_of(resource) <= EPSILON {
            return Vec::new();
        }
        let mut targets = vec![Destination::Market];
        for destination in [Destination::Contract, Destination::Consortium] {
            if !self
                .cargo(destination, resource, self.stock_of(resource))
                .is_empty()
            {
                targets.push(destination);
            }
        }
        targets
    }

    pub fn cargo(
        &self,
        destination: Destination,
        resource: &str,
        capacity: f64,
    ) -> BTreeMap<u64, f64> {
        if destination == Destination::Consortium {
            return self.consortium_cargo(resource, capacity);
        }
        let book = &self.contracts.active;
        let mut left = capacity;
        let mut result = BTreeMap::new();
        for priority in (0..=2).rev() {
            let mut targets: Vec<_> = book
                .iter()
                .filter_map(|(kind, contract)| {
                    let tier = self.contracts.priorities.get(kind).copied().unwrap_or(0);
                    if tier != priority {
                        return None;
                    }
                    let pending: f64 = self
                        .shipments
                        .iter()
                        .filter(|ship| {
                            ship.route.destination == Destination::Contract
                                && ship.route.resource == resource
                                && !ship.cancelled_prices.contains_key(&contract.id)
                        })
                        .filter_map(|ship| ship.allocations.get(&contract.id))
                        .sum();
                    let need = (contract.needed(resource) - pending).max(0.);
                    (need > EPSILON).then_some((contract.id, need))
                })
                .collect();
            targets.sort_by(|left, right| left.1.total_cmp(&right.1).then(left.0.cmp(&right.0)));
            for (index, (id, need)) in targets.iter().enumerate() {
                let share = (left / (targets.len() - index) as f64).min(*need);
                if share <= EPSILON {
                    break;
                }
                result.insert(*id, share);
                left -= share;
            }
        }
        result
    }

    pub fn receive(&mut self, target: u64, resource: &str, amount: f64, group: bool) -> f64 {
        if group {
            return self.receive_consortium(target, resource, amount, self.utc_high_water);
        }
        let book = &mut self.contracts.active;
        let Some((kind, contract)) = book.iter_mut().find(|(_, contract)| contract.id == target)
        else {
            return 0.;
        };
        let delivered = amount.min(contract.needed(resource));
        if delivered <= EPSILON {
            return 0.;
        }
        *contract.delivered.entry(resource.into()).or_default() += delivered;
        let completed = !contract
            .requirements
            .keys()
            .any(|rid| contract.needed(rid) > EPSILON);
        let key = kind.clone();
        let resource_name = &catalog().resources[resource].name;
        let label = format!(
            "{resource_name} Delivered to {} Contract #1 Contract",
            contract_label(&key)
        );
        let source = Some(format!("contract:{target}:{resource}"));
        if !completed {
            self.note_amount("delivery", label.clone(), label, delivered, source);
            return delivered;
        }
        let contract = book.remove(&key).expect("completed active contract");
        self.cash += contract.cash;
        self.earnings += contract.cash;
        self.research_earned += contract.rp;
        self.contracts.completed += 1;
        if key != "regular" {
            self.contracts
                .finished_periods
                .insert(key.clone(), contract.period);
        }
        self.contracts.last.insert(key.clone(), "Completed".into());
        if contract.rp > 0 {
            let label = format!("{} completion", contract_label(&key));
            self.note_amount(
                "rp",
                format!("+{} RP · {label}", contract.rp),
                label,
                f64::from(contract.rp),
                None,
            );
        }
        self.note_amount("delivery", label.clone(), label, delivered, source);
        self.note_amount(
            "contract",
            format!("{key} contract completed · ${:.2}", contract.cash),
            "Contract completed".into(),
            contract.cash,
            (contract.requirements.len() == 1).then(|| resource.to_owned()),
        );
        self.award_xp(
            match key.as_str() {
                "regular" => "regular_contracts",
                "daily" => "daily_contracts",
                _ => "weekly_contracts",
            },
            contract.xp,
        );
        if key == "regular" {
            self.renew_regular(self.utc_high_water);
        }
        delivered
    }
}

fn contract_label(key: &str) -> &str {
    match key {
        "regular" => "Regular",
        "daily" => "Daily",
        _ => "Weekly",
    }
}
