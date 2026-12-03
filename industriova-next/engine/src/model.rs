use crate::catalog::{catalog, Recipe};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::Arc;

pub const EPSILON: f64 = 1e-9;
pub const INVENTORY_LIMIT: usize = 100;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Board {
    Resources,
    Factory,
    Energy,
    Freight,
}

impl Board {
    pub fn rank(self) -> u8 {
        match self {
            Self::Factory => 0,
            Self::Resources => 1,
            Self::Energy => 2,
            Self::Freight => 3,
        }
    }

    pub fn limits(self, family: &str) -> (usize, usize, usize, f64) {
        match self {
            Self::Resources => (3, 10, 1, 90.),
            Self::Factory => (5, 10, 3, 40.),
            Self::Energy => (3, 5, 1, 100.),
            Self::Freight => (
                usize::MAX,
                8,
                if family == "garage_depot" { 3 } else { 2 },
                60.,
            ),
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Facility {
    pub id: String,
    pub name: String,
    pub board: Board,
    pub family: String,
    pub tier: u32,
    #[serde(default)]
    pub investment: f64,
    pub paused: bool,
    pub lines: Vec<Line>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Line {
    pub paused: bool,
    pub slots: Vec<Option<String>>,
}

impl Line {
    pub fn new(slots: usize) -> Self {
        Self {
            paused: false,
            slots: vec![None; slots],
        }
    }
}

impl Facility {
    pub fn new(id: &str, name: &str, board: Board, family: &str, tier: u32) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            board,
            family: family.into(),
            tier,
            investment: 0.,
            paused: false,
            lines: vec![Line::new(board.limits(family).2)],
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Card {
    pub id: String,
    pub definition: String,
    pub mk: u32,
    pub rarity: String,
    pub bonus: f64,
    pub paid: f64,
    pub investment: f64,
    pub recipe: Option<String>,
    pub route: Option<Route>,
    pub paused: bool,
    pub progress: f64,
    pub status: String,
}

impl Card {
    pub fn new(id: &str, definition: &str, paid: f64) -> Self {
        Self {
            id: id.into(),
            definition: definition.into(),
            mk: 1,
            rarity: "common".into(),
            bonus: 0.,
            paid,
            investment: 0.,
            recipe: None,
            route: None,
            paused: false,
            progress: 0.,
            status: "unconfigured".into(),
        }
    }

    pub fn scale(&self) -> f64 {
        1. + 0.25 * (self.mk as f64 - 1.)
    }
    pub fn output_scale(&self) -> f64 {
        self.scale() * (1. + self.bonus / 100.)
    }
    pub fn power_scale(&self) -> f64 {
        self.scale() * (1. + self.bonus / 200.)
    }
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Destination {
    Market,
    Contract,
    Consortium,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Route {
    pub resource: String,
    pub destination: Destination,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Shipment {
    pub id: u64,
    pub card: String,
    pub facility: String,
    pub route: Route,
    pub quantity: f64,
    pub unit_price: f64,
    pub started: f64,
    pub due: f64,
    pub allocations: BTreeMap<u64, f64>,
    pub cancelled_prices: BTreeMap<u64, f64>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Activity {
    pub kind: String,
    pub message: String,
    pub at: f64,
    #[serde(default)]
    pub serial: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amount: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_key: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct CompanyMessage {
    pub message_id: String,
    pub item_ids: Vec<String>,
    pub read: bool,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct HistorySample {
    pub at: f64,
    pub cash: f64,
    pub stored: f64,
    pub generated: f64,
    pub consumed: f64,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct DeliveryTotals {
    pub market: f64,
    pub contracts: f64,
    pub consortium: f64,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct DailyOffer {
    pub definition: String,
    pub bonus: f64,
    pub price: f64,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Game {
    pub cash: f64,
    pub elapsed: f64,
    pub warehouse_level: u32,
    #[serde(default)]
    pub warehouse_extra: f64,
    #[serde(default = "default_seed")]
    pub rng_seed: u64,
    pub starter_claimed: bool,
    pub company_name: String,
    #[serde(default = "default_company_id")]
    pub company_id: String,
    pub level: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_title: Option<String>,
    pub xp: f64,
    pub xp_sources: BTreeMap<String, f64>,
    pub earnings: f64,
    pub research_earned: u32,
    pub research: BTreeSet<String>,
    pub specialization: BTreeMap<String, String>,
    pub next_respec: u64,
    pub utc_high_water: u64,
    pub stock: BTreeMap<String, f64>,
    pub produced: BTreeMap<String, f64>,
    #[serde(default)]
    pub grandfathered_unlocks: BTreeSet<String>,
    #[serde(default)]
    pub first_produced: BTreeSet<String>,
    pub production_value: f64,
    pub milestones: usize,
    pub mastered: BTreeSet<String>,
    pub facilities: Vec<Facility>,
    #[serde(default)]
    pub building_order: BTreeMap<Board, Vec<String>>,
    #[serde(default)]
    pub infrastructure_tiers: BTreeMap<String, u32>,
    pub cards: BTreeMap<String, Card>,
    pub shipments: Vec<Shipment>,
    pub generated: f64,
    pub consumed: f64,
    pub delivery: DeliveryTotals,
    pub contracts: crate::contracts::ContractBook,
    #[serde(default)]
    pub consortium: crate::consortium::Network,
    pub daily_purchases: BTreeMap<String, u64>,
    pub activity: VecDeque<Activity>,
    #[serde(default)]
    pub inbox: VecDeque<CompanyMessage>,
    pub history: VecDeque<HistorySample>,
    #[serde(default, skip_serializing_if = "crate::telemetry::no_telemetry")]
    pub(crate) telemetry: Arc<crate::telemetry::Telemetry>,
    pub serial: u64,
}

pub fn default_company_id() -> String {
    "company.local".into()
}
fn default_seed() -> u64 {
    1001
}

impl Game {
    pub fn new() -> Self {
        let cards = [
            ("test-drill-common-001", "machine.extractor"),
            ("test-drill-common-002", "machine.extractor"),
            ("test-drill-common-003", "machine.extractor"),
            ("test-solar-common-001", "energy.solar_array"),
            ("test-furnace-common-001", "machine.processor"),
            ("test-blast-furnace-common-001", "machine.processor"),
            ("starter-truck-common-001", "freight.truck"),
            ("starter-truck-common-002", "freight.truck"),
        ]
        .into_iter()
        .map(|(id, definition)| (id.into(), Card::new(id, definition, 0.)))
        .collect();
        Self {
            cash: 1250.,
            elapsed: 0.,
            warehouse_level: 0,
            warehouse_extra: 0.,
            rng_seed: default_seed(),
            starter_claimed: false,
            company_name: "ZERO INDUSTRIES".into(),
            company_id: default_company_id(),
            level: 1,
            selected_title: None,
            xp: 0.,
            xp_sources: BTreeMap::new(),
            earnings: 0.,
            research_earned: 0,
            research: BTreeSet::new(),
            specialization: BTreeMap::new(),
            next_respec: 0,
            utc_high_water: 0,
            stock: [
                ("iron_ore".into(), 145.),
                ("coal".into(), 70.),
                ("copper_ore".into(), 88.),
            ]
            .into(),
            produced: BTreeMap::new(),
            grandfathered_unlocks: BTreeSet::new(),
            first_produced: BTreeSet::new(),
            production_value: 0.,
            milestones: 0,
            mastered: BTreeSet::new(),
            facilities: vec![
                Facility::new("hall-1", "Hall 1", Board::Factory, "", 1),
                Facility::new("plant-1", "Plant 1", Board::Energy, "", 1),
                Facility::new("garage-1", "Garage 1", Board::Freight, "garage_depot", 1),
            ],
            building_order: BTreeMap::new(),
            infrastructure_tiers: BTreeMap::new(),
            cards,
            shipments: Vec::new(),
            generated: 0.,
            consumed: 0.,
            delivery: DeliveryTotals {
                market: 0.,
                contracts: 0.,
                consortium: 0.,
            },
            contracts: Default::default(),
            consortium: Default::default(),
            daily_purchases: BTreeMap::new(),
            activity: VecDeque::new(),
            inbox: VecDeque::new(),
            history: VecDeque::new(),
            telemetry: Arc::default(),
            serial: 0,
        }
    }

    pub fn id(&mut self) -> u64 {
        self.serial += 1;
        self.serial
    }

    pub fn stored(&self) -> f64 {
        self.stock.values().sum()
    }

    pub fn warehouse_capacity(&self) -> f64 {
        self.warehouse_capacity_at(self.warehouse_level)
    }

    pub fn next_warehouse_capacity(&self) -> f64 {
        self.warehouse_capacity_at(self.warehouse_level.saturating_add(1))
            + (-self.warehouse_extra).max(0.) * self.multiplier("storage_capacity", None)
    }

    fn warehouse_capacity_at(&self, level: u32) -> f64 {
        (catalog().warehouse * 1.25_f64.powi(level as i32) + self.warehouse_extra)
            * self.multiplier("storage_capacity", None)
    }

    pub fn unlocked(&self, recipe: &Recipe) -> bool {
        self.grandfathered_unlocks.contains(&recipe.id)
            || recipe
                .inputs
                .keys()
                .all(|input| self.produced.get(input).copied().unwrap_or(0.) >= 100. - EPSILON)
    }

    pub fn stock_of(&self, resource: &str) -> f64 {
        self.stock.get(resource).copied().unwrap_or(0.)
    }

    pub fn sync_utc(&mut self, requested: u64) -> u64 {
        let now = requested.max(self.utc_high_water);
        if self.utc_high_water > 0 && now / 86_400 > self.utc_high_water / 86_400 {
            self.production_value = 0.;
            self.milestones = 0;
        }
        self.utc_high_water = now;
        now
    }

    pub fn remove_stock(&mut self, resource: &str, amount: f64) {
        if let Some(entry) = self.stock.get_mut(resource) {
            *entry = (*entry - amount).max(0.);
            if *entry < EPSILON {
                self.stock.remove(resource);
            }
        }
    }

    pub fn installed(&self) -> BTreeSet<&str> {
        self.facilities
            .iter()
            .flat_map(|facility| &facility.lines)
            .flat_map(|line| &line.slots)
            .filter_map(|slot| slot.as_deref())
            .collect()
    }

    pub fn busy(&self, card: &str) -> bool {
        self.shipments.iter().any(|shipment| shipment.card == card)
    }

    pub fn research_spent(&self) -> u32 {
        let data = catalog();
        self.research
            .iter()
            .map(|id| data.research[id].cost)
            .sum::<u32>()
            + self
                .specialization
                .keys()
                .map(|id| data.specializations[id].cost)
                .sum::<u32>()
    }

    pub fn multiplier(&self, effect: &str, resource: Option<&str>) -> f64 {
        let data = catalog();
        let domain = resource.and_then(|id| data.domains.get(id));
        let general: f64 = self
            .research
            .iter()
            .map(|id| &data.research[id])
            .filter(|node| {
                node.effect_type == effect
                    && match node.effect_scope.as_str() {
                        "global" => node.effect_target == "*",
                        "product" => resource == Some(&node.effect_target),
                        "domain" => domain == Some(&node.effect_target),
                        _ => false,
                    }
            })
            .map(|node| node.effect_value)
            .sum();
        let specialized: f64 = if effect == "value" {
            self.specialization
                .iter()
                .filter(|(_, product)| Some(product.as_str()) == resource)
                .map(|(id, _)| data.specializations[id].value_bonus)
                .sum()
        } else {
            0.
        };
        1. + general + specialized
    }

    pub fn sale_price(&self, resource: &str) -> f64 {
        catalog().resources[resource].price * self.multiplier("value", Some(resource))
    }

    pub fn title(&self) -> &str {
        self.selected_title.as_deref().unwrap_or(match self.level {
            100.. => "Magnate",
            75.. => "Industry Leader",
            50.. => "Manufacturer",
            25.. => "Industrialist",
            10.. => "Entrepreneur",
            _ => "Founder",
        })
    }

    pub fn xp_target(&self) -> f64 {
        let level = self.level as f64;
        if level < 100. {
            500. + 125. * level + 18. * level * level
        } else {
            let prestige = level - 99.;
            250_000. + 9_000. * prestige + 450. * prestige * prestige
        }
    }

    pub fn award_xp(&mut self, source: &str, amount: f64) {
        if amount <= 0. {
            return;
        }
        self.xp += amount;
        *self.xp_sources.entry(source.into()).or_default() += amount;
        if source != "continuity" && amount > 0.01 {
            self.note_amount(
                "xp",
                format!("+{amount:.2} XP"),
                source.replace('_', " "),
                amount,
                None,
            );
        }
        while self.xp >= self.xp_target() {
            self.xp -= self.xp_target();
            self.level += 1;
            self.research_earned += 1;
            self.note("research", format!("Company level {} · +1 RP", self.level));
        }
    }

    pub fn note(&mut self, kind: &str, message: String) {
        self.push_activity(kind, message, None, None, None);
    }

    pub fn note_amount(
        &mut self,
        kind: &str,
        message: String,
        label: String,
        amount: f64,
        group_key: Option<String>,
    ) {
        self.push_activity(kind, message, Some(label), Some(amount), group_key);
    }

    fn push_activity(
        &mut self,
        kind: &str,
        message: String,
        label: Option<String>,
        amount: Option<f64>,
        group_key: Option<String>,
    ) {
        let serial = self
            .activity
            .front()
            .map_or(1, |entry| entry.serial.saturating_add(1));
        self.activity.push_front(Activity {
            kind: kind.into(),
            message,
            at: self.elapsed,
            serial,
            amount,
            label,
            group_key,
        });
        self.activity.truncate(80);
    }

    pub fn spend(&mut self, amount: f64) -> Result<(), String> {
        if !amount.is_finite() || amount < 0. {
            return Err("Invalid price.".into());
        }
        if self.cash + EPSILON < amount {
            return Err("Insufficient cash.".into());
        }
        self.cash -= amount;
        Ok(())
    }
}

impl Default for Game {
    fn default() -> Self {
        Self::new()
    }
}
