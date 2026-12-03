use crate::{
    catalog::catalog,
    model::{Destination, Game},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};

pub(crate) const STOCK_INTERVAL: f64 = 300.;
pub(crate) const STOCK_RETENTION: f64 = 72. * 3600.;
pub(crate) const MAX_STOCK_SAMPLES: usize = 865;
const DELIVERY_WINDOW: f64 = 60.;
pub(crate) const DELIVERY_RETENTION: i64 = 600;
type Buckets = BTreeMap<i64, BTreeMap<String, [f64; 4]>>;

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct StockHistory {
    pub(crate) elapsed: f64,
    pub(crate) last: Option<f64>,
    pub(crate) samples: BTreeMap<String, VecDeque<(f64, f64)>>,
}

impl StockHistory {
    pub(crate) fn observe(&mut self, elapsed: f64, stock: &BTreeMap<String, f64>) {
        self.elapsed += elapsed;
        if self
            .last
            .is_some_and(|last| self.elapsed - last < STOCK_INTERVAL)
        {
            return;
        }
        for resource in stock.keys() {
            self.samples.entry(resource.clone()).or_default();
        }
        let cutoff = self.elapsed - STOCK_RETENTION;
        for (resource, points) in &mut self.samples {
            while points.front().is_some_and(|point| point.0 < cutoff)
                || points.len() >= MAX_STOCK_SAMPLES
            {
                points.pop_front();
            }
            points.push_back((
                self.elapsed,
                stock.get(resource).copied().unwrap_or(0.).max(0.),
            ));
        }
        self.last = Some(self.elapsed);
    }

    fn for_resource(&self, id: &str) -> Vec<(f64, f64)> {
        self.samples
            .get(id)
            .into_iter()
            .flatten()
            .copied()
            .filter(|(at, _)| *at >= self.elapsed - STOCK_RETENTION && *at <= self.elapsed)
            .collect()
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct DeliveryHistory {
    pub(crate) elapsed: f64,
    buckets: Buckets,
    #[serde(default)]
    facilities: Buckets,
    #[serde(default)]
    cards: Buckets,
}

impl DeliveryHistory {
    pub(super) fn advance(&mut self, seconds: f64) {
        let previous = self.elapsed.floor() as i64;
        self.elapsed += seconds;
        if self.elapsed.floor() as i64 != previous {
            let cutoff = self.elapsed.floor() as i64 - DELIVERY_RETENTION;
            self.buckets.retain(|time, _| *time > cutoff);
            self.facilities.retain(|time, _| *time > cutoff);
            self.cards.retain(|time, _| *time > cutoff);
        }
    }

    pub(crate) fn record(&mut self, at: f64, resource: &str, channels: [f64; 4]) {
        Self::record_into(&mut self.buckets, self.elapsed, at, resource, channels);
    }

    pub(crate) fn record_facility(&mut self, at: f64, facility: &str, channels: [f64; 4]) {
        Self::record_into(&mut self.facilities, self.elapsed, at, facility, channels);
    }

    pub(crate) fn record_card(&mut self, at: f64, card: &str, channels: [f64; 4]) {
        Self::record_into(&mut self.cards, self.elapsed, at, card, channels);
    }

    fn record_into(buckets: &mut Buckets, now: f64, at: f64, owner: &str, channels: [f64; 4]) {
        let bucket = at.floor() as i64;
        if channels.iter().all(|amount| *amount <= 0.)
            || bucket <= now.floor() as i64 - DELIVERY_RETENTION
        {
            return;
        }
        let totals = buckets
            .entry(bucket)
            .or_default()
            .entry(owner.into())
            .or_default();
        for (total, amount) in totals.iter_mut().zip(channels) {
            *total += amount;
        }
    }

    pub(super) fn record_arrival(
        &mut self,
        at: f64,
        resource: &str,
        facility: &str,
        card: &str,
        destination: Destination,
        delivered: f64,
        sold: f64,
    ) {
        let channels = [
            sold,
            if destination == Destination::Contract {
                delivered
            } else {
                0.
            },
            if destination == Destination::Consortium {
                delivered
            } else {
                0.
            },
            0.,
        ];
        self.record(at, resource, channels);
        self.record_facility(at, facility, channels);
        self.record_card(at, card, channels);
    }

    fn observing(&self) -> f64 {
        self.elapsed.min(DELIVERY_WINDOW)
    }

    fn rates(&self, buckets: &Buckets) -> BTreeMap<String, [f64; 4]> {
        let mut rates = BTreeMap::<String, [f64; 4]>::new();
        let observing = self.observing();
        if observing <= 0. {
            return rates;
        }
        let now = self.elapsed.floor() as i64;
        for (_, entries) in buckets.range((now - DELIVERY_WINDOW as i64 + 1)..=now) {
            for (id, totals) in entries {
                for (channel, amount) in rates.entry(id.clone()).or_default().iter_mut().zip(totals)
                {
                    *channel += amount;
                }
            }
        }
        for totals in rates.values_mut() {
            for amount in totals {
                *amount *= DELIVERY_WINDOW / observing;
            }
        }
        rates
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct Telemetry {
    pub(crate) stock_history: StockHistory,
    pub(crate) deliveries: DeliveryHistory,
}

pub(crate) fn no_telemetry(data: &Telemetry) -> bool {
    data.stock_history.elapsed == 0. && data.deliveries.elapsed == 0.
}

#[derive(Clone, Copy, Default, Serialize)]
pub struct ResourceFlow {
    pub produced: f64,
    pub consumed: f64,
    pub net: f64,
    pub delivered: [f64; 4],
}

#[derive(Serialize)]
pub struct ResourceOverview {
    pub flows: BTreeMap<String, ResourceFlow>,
    pub measuring: bool,
    pub observing: f64,
    pub freight_facilities: BTreeMap<String, [f64; 4]>,
    pub freight_cards: BTreeMap<String, [f64; 4]>,
}

#[derive(Serialize)]
pub struct LocalPlayerProfile {
    name: String,
    level: u32,
    title: String,
    consortium: String,
    role: Option<crate::consortium::Role>,
    earnings: f64,
    lifetime_production: f64,
    resource: Option<(String, f64)>,
    stock: Option<(String, f64)>,
    inventory_history: Vec<(f64, f64)>,
    inventory_history_now: f64,
    contribution: Option<f64>,
}

fn strongest(amounts: &BTreeMap<String, f64>) -> Option<(String, f64)> {
    amounts
        .iter()
        .filter(|(_, value)| **value > 0.)
        .max_by(|(a, left), (b, right)| left.total_cmp(right).then_with(|| b.cmp(a)))
        .map(|(id, value)| (id.clone(), *value))
}

impl Game {
    pub fn resource_overview(&self) -> ResourceOverview {
        let data = catalog();
        let mut flows = BTreeMap::<String, ResourceFlow>::new();
        let speed = self.multiplier("production_speed", None);
        for card in self
            .facilities
            .iter()
            .filter(|unit| unit.board != crate::model::Board::Freight)
            .flat_map(|unit| &unit.lines)
            .flat_map(|line| &line.slots)
            .filter_map(|slot| self.cards.get(slot.as_ref()?))
            .filter(|card| !card.paused)
        {
            let definition = &data.cards[&card.definition];
            if let Some(fuel) = &definition.fuel {
                flows.entry(fuel.clone()).or_default().consumed +=
                    definition.fuel_per_minute.unwrap_or_default() * card.scale();
            }
            if let Some(recipe) = card
                .recipe
                .as_ref()
                .and_then(|id| data.recipes.get(id))
                .filter(|recipe| recipe.machine == card.definition)
            {
                let cycles = 60. / recipe.seconds.max(0.001) * speed;
                flows.entry(recipe.output.clone()).or_default().produced +=
                    recipe.amount * card.output_scale() * cycles;
                for (id, amount) in &recipe.inputs {
                    flows.entry(id.clone()).or_default().consumed += amount * cycles * card.scale();
                }
            }
        }
        let history = &self.telemetry.deliveries;
        let observing = history.observing();
        for (id, totals) in history.rates(&history.buckets) {
            flows.entry(id).or_default().delivered = totals;
        }
        for flow in flows.values_mut() {
            flow.net = flow.produced - flow.consumed;
        }
        ResourceOverview {
            flows,
            measuring: observing < DELIVERY_WINDOW,
            observing,
            freight_facilities: history.rates(&history.facilities),
            freight_cards: history.rates(&history.cards),
        }
    }

    pub fn local_player_profile(&self) -> LocalPlayerProfile {
        let group = self.consortium.membership(&self.company_id);
        let member = group.and_then(|group| group.members.get(&self.company_id));
        let stock = strongest(&self.stock);
        let history = &self.telemetry.stock_history;
        LocalPlayerProfile {
            name: self.company_name.clone(),
            level: self.level,
            title: self.title().into(),
            consortium: group
                .map(|item| item.name.clone())
                .unwrap_or_else(|| "Independent company".into()),
            role: member.map(|entry| entry.role),
            earnings: self.earnings,
            lifetime_production: self
                .produced
                .values()
                .filter(|value| **value > 0.)
                .fold(0., |sum, value| sum + value),
            resource: strongest(&self.produced),
            inventory_history: stock
                .as_ref()
                .map(|(id, _)| history.for_resource(id))
                .unwrap_or_default(),
            stock,
            inventory_history_now: history.elapsed,
            contribution: member.map(|entry| entry.lifetime),
        }
    }
}
