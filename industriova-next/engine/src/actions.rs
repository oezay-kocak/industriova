use crate::{
    catalog::{catalog, CardDefinition},
    contracts::ContractTerms,
    model::{Board, Card, DailyOffer, Destination, Facility, Game, Line, Route, INVENTORY_LIMIT},
    rng::LegacyRandom,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Deserialize, Serialize)]
pub struct Address {
    pub facility: String,
    pub line: usize,
    pub slot: usize,
}

#[derive(Deserialize, Serialize)]
pub struct DragSource {
    pub at: Address,
    pub card: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct MachineTemplate {
    pub definition: String,
    pub recipe: Option<String>,
    pub route: Option<Route>,
    pub paused: bool,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CardOperation {
    Pause,
    Resume,
    Return,
    Sell,
    ClearRoute,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    ReadInbox {
        messages: Vec<String>,
    },
    Build {
        board: Board,
        family: String,
    },
    Rename {
        facility: String,
        name: String,
    },
    SellFacility {
        facility: String,
        include_cards: bool,
    },
    ReorderFacilities {
        board: Board,
        facilities: Vec<String>,
    },
    ExpandLine {
        facility: String,
        line: Option<usize>,
        expected_cost: Option<f64>,
    },
    ExpandSlot {
        facility: String,
        line: usize,
        expected_cost: Option<f64>,
    },
    Install {
        at: Address,
        card: String,
    },
    InstallStack {
        slots: Vec<Address>,
        card: String,
    },
    InstallInventory {
        at: Address,
        cards: Vec<String>,
    },
    InventorySelection {
        cards: Vec<String>,
        operation: CardOperation,
        expected_total: Option<f64>,
    },
    Move {
        from: Address,
        to: Address,
    },
    MoveSelection {
        sources: Vec<DragSource>,
        to: Address,
    },
    Uninstall {
        at: Address,
    },
    Configure {
        card: String,
        recipe: String,
    },
    ConfigureSelection {
        cards: Vec<String>,
        recipe: String,
    },
    Route {
        card: String,
        resource: String,
        destination: Destination,
    },
    AssignRoute {
        cards: Vec<String>,
        resource: String,
        destination: Destination,
    },
    ClearRoute {
        card: String,
    },
    PauseCard {
        card: String,
    },
    PauseLine {
        facility: String,
        line: usize,
    },
    PauseFacility {
        facility: String,
    },
    Buy {
        definition: String,
        quantity: usize,
    },
    BuyDaily {
        definition: String,
    },
    Upgrade {
        card: String,
    },
    UpgradeSelection {
        cards: Vec<String>,
    },
    CardSelection {
        at: Vec<Address>,
        operation: CardOperation,
    },
    SellCard {
        card: String,
    },
    Duplicate {
        templates: Vec<MachineTemplate>,
        facility: String,
        line: usize,
        #[serde(default)]
        expected_total: Option<f64>,
    },
    ExpandWarehouse,
    Research {
        node: String,
    },
    Specialize {
        slot: String,
        resource: String,
    },
    Respec,
    AcceptContract {
        kind: String,
        products: Vec<String>,
        repeat: bool,
        expected: Option<ContractTerms>,
    },
    CancelContract {
        kind: String,
    },
    ContractPriority {
        kind: String,
        priority: u8,
    },
    ContractRepeat {
        repeat: bool,
    },
    Consortium {
        command: crate::consortium::Command,
    },
    CreateProfile {
        name: String,
    },
    SwitchProfile {
        company: String,
    },
    ImportV1 {
        path: String,
    },
    AcceptConsortiumContract {
        kind: String,
        products: Vec<String>,
        expected: Option<ContractTerms>,
    },
    CompanyName {
        name: String,
    },
    ResetCompany,
}

pub fn facility_kind(board: Board, family: &str) -> Option<(&'static str, &'static str)> {
    match (board, family) {
        (Board::Resources, "machine.extractor") => Some(("site", "Mining Complex")),
        (Board::Resources, "machine.agriculture") => Some(("site", "Agricultural Estate")),
        (Board::Resources, "machine.drilling") => Some(("site", "Drilling Field")),
        (Board::Factory, "") => Some(("hall", "Hall")),
        (Board::Energy, "") => Some(("plant", "Plant")),
        (Board::Freight, "garage_depot") => Some(("garage", "Garage")),
        (Board::Freight, "rail_station") => Some(("rail_station", "Rail Depot")),
        (Board::Freight, "harbor") => Some(("harbor", "Seaport")),
        (Board::Freight, "airport") => Some(("airport", "Air Terminal")),
        _ => None,
    }
}

pub fn compatible(facility: &Facility, definition: &CardDefinition) -> bool {
    match facility.board {
        Board::Resources => definition.id == facility.family,
        Board::Factory => matches!(
            definition.family.as_deref(),
            Some("processor" | "fabricator" | "assembler")
        ),
        Board::Energy => definition.kind == "energy",
        Board::Freight => {
            definition.kind == "freight"
                && definition.family.as_deref() == Some(facility.family.as_str())
        }
    }
}

pub fn money(value: f64) -> f64 {
    (value * 100.).round() / 100.
}

fn base_line_price(start: usize, slots: usize, base: f64, prior: usize) -> f64 {
    ((base * (slots - start) as f64 * start as f64 + 1.) / 100.).ceil()
        * 100.
        * (prior as f64).powi(2)
}

pub fn facility_price(game: &Game, board: Board, family: &str) -> Option<f64> {
    facility_kind(board, family)?;
    let count = game
        .facilities
        .iter()
        .filter(|f| f.board == board && f.family == family)
        .count();
    if board == Board::Freight {
        let base = match family {
            "garage_depot" => 2000.,
            "rail_station" => 8000.,
            "airport" => 30_000.,
            _ => 100_000.,
        };
        return Some(base * 1.5 * ((count + 1) as f64).powi(2));
    }
    if board == Board::Resources && !game.starter_claimed {
        return Some(0.);
    }
    if count == 0 {
        return Some(if board == Board::Resources {
            750.
        } else {
            1500.
        });
    }
    let (lines, slots, start, base) = board.limits(family);
    let extras: f64 = (1..=slots - start).map(|i| base * i as f64).sum();
    let second =
        ((1.05 * (base_line_price(start, slots, base, lines - 1) + extras) - extras) / 100.).ceil()
            * 100.;
    Some((second * (count as f64).powf(2.5) / 100.).ceil() * 150.)
}

pub fn line_quote(facility: &Facility) -> Option<f64> {
    line_quote_at(facility, next_line(facility))
}

pub fn next_line(facility: &Facility) -> usize {
    facility
        .lines
        .iter()
        .position(|line| line.slots.is_empty())
        .unwrap_or(facility.lines.len())
}

pub fn line_quote_at(facility: &Facility, index: usize) -> Option<f64> {
    let price = line_preview_at(facility, index)?;
    let (_, slots, ..) = facility.board.limits(&facility.family);
    if facility.board == Board::Freight
        && (index > facility.lines.len()
            || facility.lines[..index]
                .iter()
                .any(|line| line.slots.len() < slots))
    {
        return None;
    }
    Some(price)
}

pub(crate) fn line_preview_at(facility: &Facility, index: usize) -> Option<f64> {
    let (max_lines, slots, start, base) = facility.board.limits(&facility.family);
    if index == 0
        || index >= max_lines
        || facility
            .lines
            .get(index)
            .is_some_and(|line| !line.slots.is_empty())
    {
        return None;
    }
    let price = if facility.board == Board::Freight {
        900. * (index as f64).powi(2)
    } else {
        base_line_price(start, slots, base, index)
    };
    Some(price * 1.5 * (facility.tier as f64).powi(2))
}

pub fn slot_quote(facility: &Facility, index: usize) -> Option<f64> {
    let count = facility.lines.get(index)?.slots.len();
    slot_quote_at(facility, index, count)
}

pub fn slot_quote_at(facility: &Facility, index: usize, slot: usize) -> Option<f64> {
    let (_, limit, start, base) = facility.board.limits(&facility.family);
    let count = facility.lines.get(index)?.slots.len();
    if count == 0 || slot < count || slot >= limit {
        return None;
    }
    let start = if facility.board == Board::Freight && index > 0 {
        1
    } else {
        start
    };
    Some(base * (slot + 1).saturating_sub(start) as f64 * 1.5 * (facility.tier as f64).powi(2))
}

pub fn resale(card: &Card) -> f64 {
    (((card.paid + card.investment) * 80.) + 1e-7).floor() / 100.
}

pub fn facility_resale(game: &Game, facility: &Facility, include_cards: bool) -> Option<f64> {
    if game
        .facilities
        .iter()
        .filter(|unit| unit.board == facility.board)
        .count()
        <= 1
    {
        return None;
    }
    let mut value = (facility.investment * 60.).floor() / 100.;
    for id in facility.lines.iter().flat_map(|line| &line.slots).flatten() {
        if !include_cards || game.busy(id) {
            return None;
        }
        value += resale(&game.cards[id]);
    }
    Some(money(value))
}

pub fn mk_quote(card: &Card) -> Option<f64> {
    if card.mk >= 99 {
        return None;
    }
    let definition = &catalog().cards[&card.definition];
    if card.mk == 1 {
        return Some(definition.mk2_quote);
    }
    let data = catalog();
    let power_cost = data.resources["coal"].price * 0.01;
    let per_second = match definition.kind.as_str() {
        "energy" => definition.power.unwrap_or_default() * power_cost,
        "freight" => {
            definition.freight_capacity.unwrap_or_default() / definition.transit.unwrap_or(1.)
        }
        _ => definition
            .recipes
            .iter()
            .map(|id| &data.recipes[id])
            .map(|recipe| {
                let expense: f64 = recipe
                    .inputs
                    .iter()
                    .map(|(id, amount)| data.resources[id].price * amount)
                    .sum();
                (recipe.amount * data.resources[&recipe.output].price - expense).max(0.)
                    / recipe.seconds
                    - recipe.power * power_cost
            })
            .fold(0.01, f64::max),
    };
    let level = card.mk + 1;
    let anchors: [(u32, f64); 6] = [
        (2, 180.),
        (10, 600.),
        (30, 3600.),
        (60, 14400.),
        (90, 43200.),
        (99, 86400.),
    ];
    let horizon = anchors
        .windows(2)
        .find(|pair| level <= pair[1].0)
        .map(|pair| {
            let (lo, a) = pair[0];
            let (hi, b) = pair[1];
            a * (b / a).powf((level - lo) as f64 / (hi - lo) as f64)
        })
        .unwrap_or(86400.);
    let capital = 0.25 * definition.base_price * (1. + 0.025 * (card.mk - 1) as f64);
    let quote = capital.max(0.125 * per_second.max(0.01) * horizon);
    Some((quote * 100.).ceil().mul_add(1.5, 0.).round() / 100.)
}

pub const SUPPLY_PERIOD: f64 = 86_400.;

pub fn supply_period(elapsed: f64) -> u64 {
    (elapsed / SUPPLY_PERIOD) as u64
}

pub fn daily_offers(game: &Game) -> Vec<DailyOffer> {
    let day = supply_period(game.elapsed);
    let seed = game.rng_seed;
    let data = catalog();
    let mut offers = Vec::new();
    for freight in [false, true] {
        let category = if freight { "freight" } else { "machine" };
        let mut candidates: Vec<_> = data
            .cards
            .values()
            .filter(|card| (card.kind == "freight") == freight)
            .collect();
        let mut draw = LegacyRandom::new(&format!("{seed}:industrial-supply:{category}:{day}"));
        for _ in 0..4 {
            let index = draw.below(candidates.len() as u32) as usize;
            let card = candidates.swap_remove(index);
            let mut quality = LegacyRandom::new(&format!(
                "{seed}:rarity:uncommon:supply:{category}:{day}:{}",
                card.id
            ));
            let bonus_tenths = 10 + quality.below(41);
            let bonus = bonus_tenths as f64 / 10.;
            let price = (card.base_price * (2.4 + bonus * 0.28) / 5.).round_ties_even() * 7.5;
            offers.push(DailyOffer {
                definition: card.id.clone(),
                bonus,
                price,
            });
        }
    }
    offers
}

impl Game {
    fn facility_index(&self, id: &str) -> Result<usize, String> {
        self.facilities
            .iter()
            .position(|f| f.id == id)
            .ok_or_else(|| "Unknown facility.".into())
    }

    fn slot(&self, at: &Address) -> Result<(usize, Option<String>), String> {
        let index = self.facility_index(&at.facility)?;
        let card = self.facilities[index]
            .lines
            .get(at.line)
            .and_then(|line| line.slots.get(at.slot))
            .ok_or("Unlock this slot first.")?;
        Ok((index, card.clone()))
    }

    fn move_selection(&mut self, sources: Vec<DragSource>, to: Address) -> Result<(), String> {
        let (target, _) = self.slot(&to)?;
        let facility = &self.facilities[target];
        let targets: Vec<_> = facility.lines.iter().enumerate().skip(to.line)
            .flat_map(|(line, row)| {
                let first = if line == to.line { to.slot } else { 0 };
                (first..row.slots.len()).map(move |slot| (target, line, slot))
            })
            .take(sources.len())
            .collect();
        if sources.is_empty() || targets.len() != sources.len() {
            return Err("Not enough unlocked target slots.".into());
        }
        let mut forward = BTreeSet::new();
        let mut reverse = BTreeMap::new();
        let mut assignments = BTreeMap::new();
        let mut cards = BTreeSet::new();
        for (source, destination) in sources.into_iter().zip(targets.iter().copied()) {
            let (index, current) = self.slot(&source.at)?;
            let origin = (index, source.at.line, source.at.slot);
            if current.as_deref() != Some(&source.card) {
                return Err("The source positions changed. Start a new drag.".into());
            }
            if !forward.insert(origin) || !cards.insert(source.card.clone()) ||
                self.facilities[index].board != facility.board {
                return Err("Select distinct cards on the same board.".into());
            }
            reverse.insert(destination, origin);
            assignments.insert(destination, Some(source.card));
        }
        // Close each path by returning its displaced occupant to its first slot.
        for end in targets {
            if forward.contains(&end) {
                continue;
            }
            let mut root = end;
            while let Some(&origin) = reverse.get(&root) {
                root = origin;
            }
            let (index, line, slot) = end;
            assignments.insert(root, self.facilities[index].lines[line].slots[slot].clone());
        }
        let data = catalog();
        for (&(index, _, _), card) in &assignments {
            if let Some(id) = card {
                if self.busy(id) {
                    return Err("A vehicle in transit cannot move.".into());
                }
                let definition = data.cards.get(&self.owned(id)?.definition).ok_or("Unknown card definition.")?;
                if !compatible(&self.facilities[index], definition) {
                    return Err("This card requires a compatible facility.".into());
                }
            }
        }
        for ((index, line, slot), card) in assignments {
            self.facilities[index].lines[line].slots[slot] = card;
        }
        Ok(())
    }

    fn owned(&self, id: &str) -> Result<&Card, String> {
        self.cards.get(id).ok_or_else(|| "Unknown card.".into())
    }

    fn owned_mut(&mut self, id: &str) -> Result<&mut Card, String> {
        self.cards.get_mut(id).ok_or_else(|| "Unknown card.".into())
    }

    fn check_inventory_space(&self, quantity: usize) -> Result<(), String> {
        if self
            .cards
            .len()
            .saturating_sub(self.installed().len())
            .saturating_add(quantity)
            > INVENTORY_LIMIT
        {
            return Err("Inventory holds at most 100 uninstalled cards.".into());
        }
        Ok(())
    }

    pub fn apply(&mut self, action: Action, now: u64) -> Result<(), String> {
        let data = catalog();
        match action {
            Action::Build { board, family } => {
                let (prefix, name) =
                    facility_kind(board, &family).ok_or("Unknown facility type.")?;
                let price =
                    facility_price(self, board, &family).ok_or("Unknown facility price.")?;
                let group = format!("{board:?}:{family}");
                let tier = self
                    .facilities
                    .iter()
                    .filter(|f| f.board == board && f.family == family)
                    .map(|f| f.tier)
                    .max()
                    .unwrap_or(0)
                    .max(self.infrastructure_tiers.get(&group).copied().unwrap_or(0))
                    + 1;
                self.spend(price)?;
                let index = (1..)
                    .find(|index| {
                        !self
                            .facilities
                            .iter()
                            .any(|unit| unit.id == format!("{prefix}-{index}"))
                    })
                    .unwrap();
                let id = format!("{prefix}-{index}");
                let mut unit = Facility::new(&id, &format!("{name} {tier}"), board, &family, tier);
                unit.investment = price;
                self.facilities.push(unit);
                self.infrastructure_tiers.insert(group, tier);
                if board == Board::Resources {
                    self.starter_claimed = true;
                }
                self.note("build", format!("{name} {tier} opened"));
            }
            Action::Rename { facility, name } => {
                let index = self.facility_index(&facility)?;
                let name = name.trim();
                if name.is_empty() || name.chars().count() > 48 {
                    return Err("Use a name from 1 to 48 characters.".into());
                }
                self.facilities[index].name = name.into();
            }
            Action::SellFacility {
                facility,
                include_cards,
            } => {
                let index = self.facility_index(&facility)?;
                let unit = &self.facilities[index];
                let revenue = facility_resale(self, unit, include_cards).ok_or(
                    "Keep one facility per board and finish active shipments before selling.",
                )?;
                let unit = self.facilities.remove(index);
                if let Some(order) = self.building_order.get_mut(&unit.board) {
                    order.retain(|id| id != &unit.id);
                }
                for id in unit.lines.into_iter().flat_map(|line| line.slots).flatten() {
                    self.cards.remove(&id);
                }
                self.cash += revenue;
                self.note("build", format!("{} sold", unit.name));
            }
            Action::ReorderFacilities { board, facilities } => {
                if board == Board::Energy {
                    return Err("This building list cannot be reordered.".into());
                }
                let current: BTreeSet<_> = self
                    .facilities
                    .iter()
                    .filter(|unit| unit.board == board)
                    .map(|unit| unit.id.as_str())
                    .collect();
                if facilities.len() != current.len()
                    || facilities.iter().map(String::as_str).collect::<BTreeSet<_>>() != current
                {
                    return Err("Building list changed. Try moving the building again.".into());
                }
                self.building_order.insert(board, facilities);
            }
            Action::ExpandLine {
                facility,
                line,
                expected_cost,
            } => {
                let index = self.facility_index(&facility)?;
                let unit = &self.facilities[index];
                let line = line.unwrap_or_else(|| next_line(unit));
                let cost =
                    line_quote_at(unit, line).ok_or("Complete available lines or slots first.")?;
                if expected_cost.is_some_and(|quote| quote != cost) {
                    return Err("Purchase price changed. Review the quote again.".into());
                }
                let start = if unit.board == Board::Freight {
                    1
                } else {
                    unit.board.limits(&unit.family).2
                };
                self.spend(cost)?;
                self.facilities[index].investment += cost;
                let lines = &mut self.facilities[index].lines;
                if lines.len() <= line {
                    lines.resize_with(line + 1, || Line::new(0));
                }
                lines[line] = Line::new(start);
            }
            Action::ExpandSlot {
                facility,
                line,
                expected_cost,
            } => {
                let index = self.facility_index(&facility)?;
                let cost = slot_quote(&self.facilities[index], line)
                    .ok_or("No additional slot is available.")?;
                if expected_cost.is_some_and(|quote| quote != cost) {
                    return Err("Purchase price changed. Review the quote again.".into());
                }
                self.spend(cost)?;
                self.facilities[index].investment += cost;
                self.facilities[index].lines[line].slots.push(None);
            }
            Action::Install { at, card } => {
                let (index, existing) = self.slot(&at)?;
                if existing.is_some() || self.installed().contains(card.as_str()) {
                    return Err("Choose a free slot and an inventory card.".into());
                }
                let definition = &data.cards[&self.owned(&card)?.definition];
                if !compatible(&self.facilities[index], definition) {
                    return Err("This card requires a compatible facility.".into());
                }
                self.facilities[index].lines[at.line].slots[at.slot] = Some(card);
            }
            Action::InstallStack { mut slots, card } => {
                let first = self.owned(&card)?;
                let installed = self.installed();
                if slots.is_empty() || installed.contains(card.as_str()) || self.busy(&card) {
                    return Err("Choose free slots and an available inventory card.".into());
                }
                let mut cards: Vec<_> = self
                    .cards
                    .values()
                    .filter(|candidate| {
                        candidate.definition == first.definition
                            && candidate.mk == first.mk
                            && candidate.rarity == first.rarity
                            && candidate.bonus == first.bonus
                            && candidate.paid == first.paid
                            && candidate.investment == first.investment
                            && candidate.paused == first.paused
                            && !installed.contains(candidate.id.as_str())
                            && !self.busy(&candidate.id)
                    })
                    .map(|candidate| candidate.id.clone())
                    .collect();
                cards.sort_by_key(|id| (id != &card, id.clone()));
                slots.sort_by_key(|at| (at.line, at.slot));
                let facility = &slots[0].facility;
                let definition = &data.cards[&first.definition];
                let mut positions = std::collections::BTreeSet::new();
                for at in &slots {
                    let (index, existing) = self.slot(at)?;
                    if &at.facility != facility
                        || existing.is_some()
                        || !compatible(&self.facilities[index], definition)
                        || !positions.insert((at.line, at.slot))
                    {
                        return Err(
                            "The selected slots changed. Select compatible empty slots again."
                                .into(),
                        );
                    }
                }
                let index = self.facility_index(facility)?;
                for (at, id) in slots.into_iter().zip(cards) {
                    self.facilities[index].lines[at.line].slots[at.slot] = Some(id);
                }
            }
            Action::InstallInventory { at, cards } => {
                let mut ordered = cards.into_iter();
                let first = ordered.next().ok_or("Select available inventory cards.")?;
                let preferred = at.facility.clone();
                let mut prepared = self.clone();
                prepared.apply(Action::Install { at, card: first }, now)?;
                for card in ordered {
                    let definition = &data.cards[&prepared.owned(&card)?.definition];
                    let target = prepared
                        .facilities
                        .iter()
                        .filter(|unit| compatible(unit, definition))
                        .filter_map(|unit| {
                            unit.lines.iter().enumerate().find_map(|(line, track)| {
                                let slot = track.slots.iter().position(Option::is_none)?;
                                Some(Address {
                                    facility: unit.id.clone(),
                                    line,
                                    slot,
                                })
                            })
                        })
                        .min_by_key(|at| at.facility != preferred)
                        .ok_or("Not enough compatible free slots for the entire selection.")?;
                    prepared.apply(Action::Install { at: target, card }, now)?;
                }
                *self = prepared;
            }
            Action::InventorySelection {
                cards,
                operation,
                expected_total,
            } => {
                let installed = self.installed();
                let mut unique = std::collections::BTreeSet::new();
                let mut total = 0.;
                if cards.is_empty()
                    || !matches!(operation, CardOperation::Sell | CardOperation::ClearRoute)
                {
                    return Err("Select available inventory cards.".into());
                }
                for id in &cards {
                    let card = self.owned(id)?;
                    if installed.contains(id.as_str()) || self.busy(id) || !unique.insert(id) {
                        return Err("The selected inventory cards changed.".into());
                    }
                    if matches!(operation, CardOperation::ClearRoute)
                        && data.cards[&card.definition].kind != "freight"
                    {
                        return Err("Select only inventory vehicles to reset their routes.".into());
                    }
                    total += resale(card);
                }
                if expected_total.is_some_and(|expected| money(total) != money(expected)) {
                    return Err("The sale quote changed. Review the selection again.".into());
                }
                for card in cards {
                    self.apply(
                        if matches!(operation, CardOperation::Sell) {
                            Action::SellCard { card }
                        } else {
                            Action::ClearRoute { card }
                        },
                        now,
                    )?;
                }
            }
            Action::Move { from, to } => {
                let (from_index, source) = self.slot(&from)?;
                let (to_index, target) = self.slot(&to)?;
                let source = source.ok_or("Select an installed card.")?;
                for (card, index) in std::iter::once((&source, to_index))
                    .chain(target.as_ref().map(|card| (card, from_index)))
                {
                    if self.busy(card) {
                        return Err("A vehicle in transit cannot move.".into());
                    }
                    if !compatible(
                        &self.facilities[index],
                        &data.cards[&self.owned(card)?.definition],
                    ) {
                        return Err("This card requires a compatible facility.".into());
                    }
                }
                self.facilities[from_index].lines[from.line].slots[from.slot] = target;
                self.facilities[to_index].lines[to.line].slots[to.slot] = Some(source);
            }
            Action::MoveSelection { sources, to } => self.move_selection(sources, to)?,
            Action::Uninstall { at } => {
                let (index, card) = self.slot(&at)?;
                let card = card.ok_or("There is no card in this slot.")?;
                if self.busy(&card) {
                    return Err("A vehicle in transit cannot be removed.".into());
                }
                self.check_inventory_space(1)?;
                self.facilities[index].lines[at.line].slots[at.slot] = None;
            }
            Action::Configure { card, recipe } => {
                let option = data.recipes.get(&recipe).ok_or("Unknown recipe.")?;
                if self.owned(&card)?.definition != option.machine || !self.unlocked(option) {
                    return Err("This card cannot run that recipe yet.".into());
                }
                let target = self.owned_mut(&card)?;
                if target.recipe.as_deref() != Some(recipe.as_str()) {
                    target.progress = 0.;
                }
                target.recipe = Some(recipe);
            }
            Action::ConfigureSelection { cards, recipe } => {
                let option = data.recipes.get(&recipe).ok_or("Unknown recipe.")?;
                let installed = self.installed();
                if !self.unlocked(option)
                    || cards.is_empty()
                    || cards.iter().any(|id| !installed.contains(id.as_str()))
                {
                    return Err("The selected machines changed. Reopen recipe selection.".into());
                }
                let compatible: Vec<_> = cards
                    .into_iter()
                    .filter(|id| self.cards[id].definition == option.machine)
                    .collect();
                if compatible.is_empty() {
                    return Err("No selected card can run this recipe.".into());
                }
                for card in compatible {
                    self.apply(
                        Action::Configure {
                            card,
                            recipe: recipe.clone(),
                        },
                        now,
                    )?;
                }
            }
            Action::AssignRoute {
                cards,
                resource,
                destination,
            } => {
                if !self.route_targets(&resource).contains(&destination) {
                    return Err(
                        "No stored cargo or active delivery target remains for this resource."
                            .into(),
                    );
                }
                let installed = self.installed();
                let mut unique = std::collections::BTreeSet::new();
                if cards.is_empty()
                    || cards.iter().any(|id| {
                        !unique.insert(id)
                            || !installed.contains(id.as_str())
                            || self.busy(id)
                            || self
                                .cards
                                .get(id)
                                .is_none_or(|card| data.cards[&card.definition].kind != "freight")
                    })
                {
                    return Err(
                        "Select distinct installed vehicles that are not in transit.".into(),
                    );
                }
                for card in cards {
                    self.apply(
                        Action::Route {
                            card,
                            resource: resource.clone(),
                            destination,
                        },
                        now,
                    )?;
                }
            }
            Action::Route {
                card,
                resource,
                destination,
            } => {
                if self.busy(&card) {
                    return Err("Wait for the current shipment to arrive.".into());
                }
                if !self.installed().contains(card.as_str())
                    || data.cards[&self.owned(&card)?.definition].kind != "freight"
                {
                    return Err("Install a freight vehicle before configuring its route.".into());
                }
                if !data.resources.contains_key(&resource) {
                    return Err("Unknown resource.".into());
                }
                self.owned_mut(&card)?.route = Some(Route {
                    resource,
                    destination,
                });
            }
            Action::ClearRoute { card } => {
                self.owned_mut(&card)?.route = None;
            }
            Action::PauseCard { card } => {
                let card = self.owned_mut(&card)?;
                card.paused = !card.paused;
            }
            Action::PauseLine { facility, line } => {
                let index = self.facility_index(&facility)?;
                let target = self.facilities[index]
                    .lines
                    .get_mut(line)
                    .ok_or("Unknown line.")?;
                target.paused = !target.paused;
            }
            Action::PauseFacility { facility } => {
                let index = self.facility_index(&facility)?;
                self.facilities[index].paused = !self.facilities[index].paused;
            }
            Action::Buy {
                definition,
                quantity,
            } => {
                if quantity == 0 {
                    return Err("Choose a positive quantity.".into());
                }
                let quote = data.cards.get(&definition).ok_or("Unknown supply card.")?;
                self.check_inventory_space(quantity)?;
                self.spend(money(quote.price * quantity as f64))?;
                for _ in 0..quantity {
                    let id = format!("card-{}", self.id());
                    self.cards
                        .insert(id.clone(), Card::new(&id, &definition, quote.price));
                }
            }
            Action::BuyDaily { definition } => {
                let quote = daily_offers(self)
                    .into_iter()
                    .find(|offer| offer.definition == definition)
                    .ok_or("Daily offer changed.")?;
                let category = if data.cards[&definition].kind == "freight" {
                    "freight"
                } else {
                    "machine"
                };
                let period = supply_period(self.elapsed);
                if self.daily_purchases.get(category) == Some(&period) {
                    return Err("This category's daily purchase has been used.".into());
                }
                self.check_inventory_space(1)?;
                self.spend(quote.price)?;
                let id = format!("card-{}", self.id());
                let mut card = Card::new(&id, &definition, quote.price);
                card.rarity = "uncommon".into();
                card.bonus = quote.bonus;
                self.cards.insert(id, card);
                self.daily_purchases.insert(category.into(), period);
            }
            Action::CardSelection { at, operation } => {
                let mut slots = std::collections::BTreeSet::new();
                let mut selected = Vec::new();
                for address in at {
                    let (_, card) = self.slot(&address)?;
                    let card = card.ok_or("One of the selected slots is empty.")?;
                    if !slots.insert(card.clone()) {
                        return Err("Select distinct installed cards.".into());
                    }
                    if self.busy(&card)
                        && matches!(
                            operation,
                            CardOperation::Return | CardOperation::Sell | CardOperation::ClearRoute
                        )
                    {
                        return Err("Wait for the current shipment to arrive.".into());
                    }
                    selected.push((address, card));
                }
                if selected.is_empty() {
                    return Err("Select installed cards.".into());
                }
                if matches!(operation, CardOperation::Return) {
                    self.check_inventory_space(selected.len())?;
                }
                for (at, card) in selected {
                    match operation {
                        CardOperation::Pause | CardOperation::Resume => {
                            self.owned_mut(&card)?.paused =
                                matches!(operation, CardOperation::Pause);
                        }
                        CardOperation::Return => self.apply(Action::Uninstall { at }, now)?,
                        CardOperation::Sell => self.apply(Action::SellCard { card }, now)?,
                        CardOperation::ClearRoute => {
                            self.apply(Action::ClearRoute { card }, now)?
                        }
                    }
                }
            }
            Action::UpgradeSelection { cards } => {
                let installed = self.installed();
                let mut unique = std::collections::BTreeSet::new();
                let mut total = 0.;
                for card in &cards {
                    if !unique.insert(card) || !installed.contains(card.as_str()) {
                        return Err("Select distinct installed cards to upgrade.".into());
                    }
                    total +=
                        mk_quote(self.owned(card)?).ok_or("A selected card has reached MK99.")?;
                }
                if self.cash + crate::model::EPSILON < total {
                    return Err("Insufficient cash.".into());
                }
                for card in cards {
                    self.apply(Action::Upgrade { card }, now)?;
                }
            }
            Action::Upgrade { card } => {
                let price = mk_quote(self.owned(&card)?).ok_or("This card has reached MK99.")?;
                self.spend(price)?;
                let seed = self.rng_seed;
                let card = self.owned_mut(&card)?;
                card.mk += 1;
                card.investment = money(card.investment + price);
                if card.rarity == "common" {
                    let roll =
                        LegacyRandom::new(&format!("{seed}:mk:{}:{}", card.id, card.mk)).fraction();
                    let quality = match roll {
                        x if x < 0.000005 => Some(("legendary", 160)),
                        x if x < 0.000155 => Some(("epic", 110)),
                        x if x < 0.001655 => Some(("rare", 60)),
                        x if x < 0.013655 => Some(("uncommon", 10)),
                        _ => None,
                    };
                    if let Some((rarity, floor)) = quality {
                        card.rarity = rarity.into();
                        let mut quality =
                            LegacyRandom::new(&format!("{seed}:rarity:{rarity}:mk:{}", card.mk));
                        card.bonus = (floor + quality.below(41)) as f64 / 10.;
                    }
                }
            }
            Action::SellCard { card } => {
                if self.busy(&card) {
                    return Err("A vehicle in transit cannot be sold.".into());
                }
                let quote = resale(self.owned(&card)?);
                for slot in self
                    .facilities
                    .iter_mut()
                    .flat_map(|f| &mut f.lines)
                    .flat_map(|line| &mut line.slots)
                {
                    if slot.as_deref() == Some(&card) {
                        *slot = None;
                    }
                }
                self.cards.remove(&card);
                self.cash += quote;
            }
            Action::Duplicate {
                templates,
                facility,
                line,
                expected_total,
            } => {
                let target = self.facility_index(&facility)?;
                if templates.is_empty() {
                    return Err("Copy machines or a populated line first.".into());
                }
                let unit = &self.facilities[target];
                let indexes: Vec<_> = unit
                    .lines
                    .get(line)
                    .ok_or("Unknown line.")?
                    .slots
                    .iter()
                    .enumerate()
                    .filter(|(_, slot)| slot.is_none())
                    .map(|(index, _)| index)
                    .collect();
                if indexes.len() < templates.len() {
                    return Err("There are too few free slots in this line.".into());
                }
                let mut copies = Vec::new();
                let mut total = 0.;
                for template in templates {
                    let definition = data
                        .cards
                        .get(&template.definition)
                        .ok_or("Unknown template card.")?;
                    if !compatible(unit, definition) {
                        return Err("Templates require a compatible facility.".into());
                    }
                    if let Some(id) = &template.recipe {
                        let recipe = data.recipes.get(id).ok_or("Unknown template recipe.")?;
                        if recipe.machine != definition.id || !self.unlocked(recipe) {
                            return Err("Copied recipe must be unlocked and compatible.".into());
                        }
                    }
                    if template.route.as_ref().is_some_and(|route| {
                        definition.kind != "freight"
                            || !data.resources.contains_key(&route.resource)
                    }) {
                        return Err("Invalid copied freight route.".into());
                    }
                    let mut copy = Card::new("", &template.definition, definition.price);
                    copy.recipe = template.recipe;
                    copy.route = template.route;
                    copy.paused = template.paused;
                    total += definition.price;
                    copies.push(copy);
                }
                let total = money(total);
                if expected_total.is_some_and(|expected| expected != total) {
                    return Err("The template price changed. Reopen the purchase confirmation.".into());
                }
                self.spend(total)?;
                for (mut card, index) in copies.into_iter().zip(indexes) {
                    card.id = format!("card-{}", self.id());
                    self.facilities[target].lines[line].slots[index] = Some(card.id.clone());
                    self.cards.insert(card.id.clone(), card);
                }
            }
            Action::ExpandWarehouse => {
                self.spend(self.warehouse_quote())?;
                self.warehouse_level += 1;
                self.warehouse_extra = self.warehouse_extra.max(0.);
            }
            Action::ReadInbox { messages } => {
                for message in &mut self.inbox {
                    if messages.contains(&message.message_id) {
                        message.read = true;
                    }
                }
            }
            Action::Research { node } => {
                let entry = data.research.get(&node).ok_or("Unknown research node.")?;
                if self.research.contains(&node)
                    || !entry
                        .prerequisites
                        .iter()
                        .all(|id| self.research.contains(id))
                    || self.research_earned - self.research_spent() < entry.cost
                {
                    return Err("Research requires its prerequisites and available RP.".into());
                }
                self.research.insert(node);
                self.note("research", format!("{} researched", entry.name));
            }
            Action::Specialize { slot, resource } => {
                let entry = data
                    .specializations
                    .get(&slot)
                    .ok_or("Unknown specialization slot.")?;
                if !self.research.contains(&entry.major_node_id)
                    || self.specialization.contains_key(&slot)
                    || self.research_earned - self.research_spent() < entry.cost
                    || data.domains.get(&resource).map(String::as_str)
                        != entry.tree_id.strip_prefix("industry.")
                {
                    return Err(
                        "Select a product of this completed industry Major and supply its RP cost."
                            .into(),
                    );
                }
                self.specialization.insert(slot, resource);
            }
            Action::Respec => {
                let timestamp = now.max(self.utc_high_water);
                if self.next_respec > timestamp || self.research_spent() == 0 {
                    return Err("Research respec is unavailable.".into());
                }
                self.research.clear();
                self.specialization.clear();
                self.next_respec = timestamp + 86_400;
            }
            Action::AcceptContract {
                kind,
                products,
                repeat,
                expected,
            } => {
                self.check_contract_terms(&kind, &products, now, false, expected)?;
                self.accept_contract(&kind, &products, repeat, now, false)?;
            }
            Action::CancelContract { kind } => self.cancel_contract(&kind)?,
            Action::ContractPriority { kind, priority } => {
                if !["regular", "daily", "weekly"].contains(&kind.as_str()) || priority > 2 {
                    return Err("Invalid priority.".into());
                }
                self.contracts.priorities.insert(kind, priority);
            }
            Action::ContractRepeat { repeat } => {
                if repeat && !self.contracts.active.contains_key("regular") {
                    return Err("Accept a Regular Contract first.".into());
                }
                self.contracts.repeat = if repeat {
                    self.contracts.active["regular"]
                        .requirements
                        .keys()
                        .cloned()
                        .collect()
                } else {
                    Vec::new()
                };
            }
            Action::Consortium { command } => self.consortium_command(command, now)?,
            Action::AcceptConsortiumContract {
                kind,
                products,
                expected,
            } => {
                self.refresh_consortium(now);
                self.start_consortium(&kind, &products, expected, now)?;
            }
            Action::CreateProfile { .. }
            | Action::SwitchProfile { .. }
            | Action::ImportV1 { .. } => {
                return Err("This operation requires a saved company session.".into())
            }
            Action::CompanyName { name } => {
                let name = name.trim();
                if name.is_empty() || name.chars().count() > 48 {
                    return Err("Use a name from 1 to 48 characters.".into());
                }
                self.company_name = name.into();
            }
            Action::ResetCompany => *self = Game::new(),
        }
        Ok(())
    }

    pub fn warehouse_quote(&self) -> f64 {
        (250. * (1. + self.warehouse_level as f64).powi(3) / 10.).round_ties_even() * 10.
    }

    fn check_contract_terms(
        &self,
        kind: &str,
        products: &[String],
        now: u64,
        group: bool,
        expected: Option<ContractTerms>,
    ) -> Result<(), String> {
        if let Some(expected) = expected {
            if self.preview_contract(kind, products, now, group)? != expected {
                return Err("Contract terms changed. Review the updated offer.".into());
            }
        }
        Ok(())
    }
}
