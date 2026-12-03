use crate::{
    catalog::{catalog, Recipe},
    contracts::vehicle_stats,
    model::{Board, CompanyMessage, Destination, Game, HistorySample, Shipment, EPSILON},
};
use std::{collections::BTreeSet, sync::Arc};

impl Game {
    pub fn advance(&mut self, elapsed: f64, now: u64) {
        if !elapsed.is_finite() || elapsed <= 0. {
            return;
        }
        let mut remaining = elapsed;
        let mut unlocked = BTreeSet::new();
        while remaining > EPSILON {
            let step = remaining.min(1.);
            remaining -= step;
            self.step(
                step,
                now.saturating_sub(remaining.floor() as u64),
                &mut unlocked,
            );
        }
        if let Some(first) = unlocked.first() {
            self.note_production_unlocks(&unlocked);
            self.inbox.push_front(CompanyMessage {
                message_id: format!("next-{first}"),
                item_ids: unlocked.into_iter().collect(),
                read: false,
            });
            self.inbox.truncate(100);
        }
    }

    pub(super) fn note_production_unlocks(&mut self, unlocked: &BTreeSet<String>) {
        let roots = unlocked.iter().filter(|id| id.starts_with("resource.")).count();
        if roots <= 1 && unlocked.len() <= 4 {
            for id in unlocked {
                self.note("unlock", format!("{} unlocked", catalog().recipes[id].name));
            }
        } else {
            let recipes = unlocked.len() - roots;
            if roots > 0 {
                self.note(
                    "unlock",
                    format!("New resource family · {roots} primary-production resources"),
                );
            }
            if recipes > 0 {
                self.note("unlock", format!("Production expanded · {recipes} recipes"));
            }
        }
    }

    fn ordered_cards(&self, freight: bool) -> Vec<(String, String, bool)> {
        let mut units: Vec<_> = self
            .facilities
            .iter()
            .filter(|facility| (facility.board == Board::Freight) == freight)
            .collect();
        units.sort_by_key(|unit| unit.board.rank());
        units
            .into_iter()
            .flat_map(|unit| {
                unit.lines.iter().flat_map(move |line| {
                    line.slots.iter().filter_map(move |slot| {
                        slot.as_ref()
                            .map(|card| (unit.id.clone(), card.clone(), unit.paused || line.paused))
                    })
                })
            })
            .collect()
    }

    fn step(&mut self, step: f64, now: u64, unlocked: &mut BTreeSet<String>) {
        let now = self.sync_utc(now);
        let data = catalog();
        let cards = self.ordered_cards(false);
        let speed = self.multiplier("production_speed", None);
        let power_bonus = self.multiplier("energy_output", None);
        let end = self.elapsed + step;
        let mut stored = self.stored();
        let capacity = self.warehouse_capacity();
        self.generated = 0.;
        self.consumed = 0.;

        for (_, id, line_paused) in &cards {
            let card = &self.cards[id];
            let definition = &data.cards[&card.definition];
            let Some(power) = definition.power else {
                continue;
            };
            let mut fuel = None;
            let status = if *line_paused || card.paused {
                "paused"
            } else if let Some(resource) = &definition.fuel {
                let required =
                    definition.fuel_per_minute.unwrap_or_default() * step / 60. * card.scale();
                if required > self.stock_of(resource) + EPSILON {
                    "missing_input"
                } else {
                    fuel = Some((resource, required));
                    "running"
                }
            } else {
                "running"
            };
            if status == "running" {
                self.generated += power * card.output_scale() * power_bonus;
                if let Some((resource, burn)) = fuel {
                    self.remove_stock(resource, burn);
                    stored -= burn;
                }
            }
            self.cards.get_mut(id).unwrap().status = status.into();
        }

        self.elapsed = end;
        for (_, id, line_paused) in &cards {
            let card = &self.cards[id];
            if data.cards[&card.definition].kind != "machine" {
                continue;
            }
            let selected = card.recipe.as_ref().map(|recipe| &data.recipes[recipe]);
            let scale = card.scale();
            let output_scale = card.output_scale();
            let power_scale = card.power_scale();
            let mut progress = card.progress;
            let (status, total) = match selected {
                _ if *line_paused || card.paused => ("paused", 0.),
                None => {
                    progress = 0.;
                    ("unconfigured", 0.)
                }
                Some(recipe) => {
                    let output = recipe.amount * output_scale;
                    let released = recipe.inputs.values().sum::<f64>() * scale;
                    let required_power = recipe.power * power_scale;
                    let readiness = |game: &Game, stored: f64| {
                        if output > (capacity - stored + released).max(0.) + EPSILON {
                            return "storage_full";
                        }
                        if !recipe.inputs.iter().all(|(resource, need)| {
                            game.stock_of(resource) + EPSILON >= need * scale
                        }) {
                            return "missing_input";
                        }
                        "running"
                    };
                    let mut status = readiness(self, stored);
                    let mut total = 0.;
                    if status == "running"
                        && required_power > self.generated - self.consumed + EPSILON
                    {
                        status = "no_power";
                    }
                    if status == "running" {
                        self.consumed += required_power;
                        progress += step * speed;
                        while progress + EPSILON >= recipe.seconds {
                            status = readiness(self, stored);
                            if status != "running" {
                                break;
                            }
                            for (resource, amount) in &recipe.inputs {
                                self.remove_stock(resource, amount * scale);
                            }
                            stored += output - released;
                            *self.stock.entry(recipe.output.clone()).or_default() += output;
                            total += output;
                            progress = (progress - recipe.seconds).max(0.);
                            if output > (capacity - stored + released).max(0.) + EPSILON {
                                status = "storage_full";
                                break;
                            }
                        }
                    }
                    (status, total)
                }
            };
            let card = self.cards.get_mut(id).unwrap();
            card.progress = progress;
            card.status = status.into();
            if let Some(recipe) = selected.filter(|_| total > 0.) {
                self.record_production(recipe, total, unlocked);
            }
        }

        self.expire_contracts(now);
        Arc::make_mut(&mut self.telemetry).deliveries.advance(step);
        let mut arrivals: Vec<_> = self
            .shipments
            .extract_if(.., |ship| ship.due <= end + EPSILON)
            .collect();
        arrivals.sort_by(|left, right| left.due.total_cmp(&right.due).then(left.id.cmp(&right.id)));
        for shipment in arrivals {
            self.settle(shipment);
        }
        self.renew_regular(now);
        self.dispatch();
        Arc::make_mut(&mut self.telemetry)
            .stock_history
            .observe(step, &self.stock);
        if self
            .history
            .back()
            .is_none_or(|sample| end - sample.at >= 10.)
        {
            self.history.push_back(HistorySample {
                at: end,
                cash: self.cash,
                stored: self.stored(),
                generated: self.generated,
                consumed: self.consumed,
            });
            if self.history.len() > 720 {
                self.history.pop_front();
            }
        }
    }

    fn record_production(&mut self, recipe: &Recipe, amount: f64, unlocked: &mut BTreeSet<String>) {
        self.production_value += recipe.value * amount;
        for threshold in [25., 100., 300., 750.].into_iter().skip(self.milestones) {
            if self.production_value + EPSILON < threshold {
                break;
            }
            self.milestones += 1;
            self.award_xp("efficiency", 500.);
        }
        let quantity = self.produced.entry(recipe.output.clone()).or_default();
        let previous = *quantity;
        *quantity += amount;
        if previous < 100. - EPSILON && *quantity >= 100. - EPSILON {
            unlocked.extend(
                catalog()
                    .recipes
                    .values()
                    .filter(|option| {
                        option.inputs.contains_key(&recipe.output)
                            && !self.grandfathered_unlocks.contains(&option.id)
                            && self.unlocked(option)
                    })
                    .map(|option| option.id.clone()),
            );
        }
        if self.first_produced.insert(recipe.output.clone()) {
            let xp = match recipe.stage.as_str() {
                "assembler" => 100.,
                "fabricator" => 60.,
                "processor" => 40.,
                _ => 25.,
            };
            self.award_xp("first_production", xp);
            self.note("production", format!("First production · {}", recipe.name));
        }
        for family in &catalog().families {
            if self.mastered.contains(&family.id) || !family.resources.contains(&recipe.output) {
                continue;
            }
            if family
                .resources
                .iter()
                .all(|id| self.produced.get(id).copied().unwrap_or_default() >= 120.)
            {
                self.mastered.insert(family.id.clone());
                self.award_xp("family_mastery", 250.);
                self.note("production", format!("{} mastered", family.name));
            }
        }
    }

    fn settle(&mut self, shipment: Shipment) {
        let resource = shipment.route.resource.as_str();
        let mut accounted = 0.;
        let mut delivered_total: f64 = 0.;
        let mut sold = 0.;
        let market = shipment.route.destination == Destination::Market;
        let fallback_price = if market {
            shipment.unit_price
        } else {
            self.sale_price(resource)
        };
        for (target, quantity) in shipment.allocations {
            let group = shipment.route.destination == Destination::Consortium;
            let delivered = self.receive(target, resource, quantity, group);
            delivered_total += delivered;
            sold += (quantity - delivered).max(0.);
            if group {
                self.delivery.consortium += delivered;
            } else {
                self.delivery.contracts += delivered;
            }
            self.sell_cargo(
                resource,
                quantity - delivered,
                shipment
                    .cancelled_prices
                    .get(&target)
                    .copied()
                    .unwrap_or(fallback_price),
            );
            accounted += quantity;
        }
        let unallocated = (shipment.quantity - accounted).max(0.);
        self.sell_cargo(resource, unallocated, fallback_price);
        if shipment.route.destination == Destination::Consortium && delivered_total > EPSILON {
            let label = format!("{} delivery", catalog().resources[resource].name);
            self.note_amount("delivery", label.clone(), label, delivered_total, None);
        }
        let deliveries = &mut Arc::make_mut(&mut self.telemetry).deliveries;
        let at = (deliveries.elapsed - (self.elapsed - shipment.due).max(0.)).max(0.);
        deliveries.record_arrival(
            at,
            resource,
            &shipment.facility,
            &shipment.card,
            shipment.route.destination,
            delivered_total,
            sold + unallocated,
        );
    }

    fn sell_cargo(&mut self, resource: &str, quantity: f64, price: f64) {
        if quantity <= EPSILON {
            return;
        }
        let cash = quantity * price;
        self.cash += cash;
        self.earnings += cash;
        self.delivery.market += quantity;
        self.award_xp("market_sales", cash * 0.1);
        let label = format!("{} shipment", catalog().resources[resource].name);
        self.note_amount(
            "freight",
            format!("{label} · +${cash:.2}"),
            label,
            cash,
            None,
        );
    }

    fn dispatch(&mut self) {
        let cards = self.ordered_cards(true);
        for destination in [
            Destination::Market,
            Destination::Contract,
            Destination::Consortium,
        ] {
            for (facility, id, line_paused) in &cards {
                let card = &self.cards[id];
                if *line_paused || card.paused || self.busy(id) {
                    continue;
                }
                let Some(route) = card
                    .route
                    .clone()
                    .filter(|route| route.destination == destination)
                else {
                    continue;
                };
                let (capacity, transit) = vehicle_stats(self, card);
                let available = self.stock_of(&route.resource).min(capacity);
                if available <= EPSILON {
                    continue;
                }
                let allocations = if destination == Destination::Market {
                    Default::default()
                } else {
                    self.cargo(destination, &route.resource, available)
                };
                let quantity = if destination == Destination::Market {
                    available
                } else {
                    allocations.values().sum()
                };
                if quantity <= EPSILON {
                    continue;
                }
                self.remove_stock(&route.resource, quantity);
                let id_number = self.id();
                self.shipments.push(Shipment {
                    id: id_number,
                    card: id.clone(),
                    facility: facility.clone(),
                    quantity,
                    unit_price: self.sale_price(&route.resource),
                    route,
                    started: self.elapsed,
                    due: self.elapsed + transit,
                    allocations,
                    cancelled_prices: Default::default(),
                });
            }
        }
    }
}
