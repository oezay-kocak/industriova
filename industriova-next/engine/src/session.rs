use crate::{
    actions::{
        self, daily_offers, facility_kind, facility_price, line_quote, mk_quote, resale,
        slot_quote, Action,
    },
    catalog::catalog,
    consortium::{Identity, InvitationPreview, Role},
    contracts::{capacity, vehicle_stats, ContractKind, ContractTerms, GROUP, PERSONAL},
    model::{Board, Card, DailyOffer, Destination, Game, INVENTORY_LIMIT},
    telemetry::{LocalPlayerProfile, ResourceOverview},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const SAVE_VERSION: u32 = 2;

#[derive(Clone, Deserialize, Serialize)]
struct SavedSession {
    game: Game,
    profiles: BTreeMap<String, Game>,
}

pub struct Session {
    game: Game,
    profiles: BTreeMap<String, Game>,
    db: Connection,
    revision: u64,
    last_saved_at: f64,
    save_error: Option<String>,
    last_capacity_check: u64,
}

#[derive(Serialize)]
pub struct BuildQuote {
    board: Board,
    family: &'static str,
    name: &'static str,
    price: f64,
}

#[derive(Serialize)]
pub struct FacilityQuotes {
    line: Option<f64>,
    next_line: usize,
    locked_lines: BTreeMap<usize, f64>,
    slots: Vec<Option<f64>>,
    locked_slots: Vec<BTreeMap<usize, f64>>,
    resale: Option<f64>,
    resale_with_cards: Option<f64>,
}

#[derive(Serialize)]
pub struct CardQuotes {
    upgrade: Option<f64>,
    resale: f64,
    output: Option<f64>,
    power: Option<f64>,
    cycle_progress: f64,
    freight_capacity: Option<f64>,
    transit: Option<f64>,
    base: CardPerformance,
    inputs: BTreeMap<String, f64>,
    fuel_cycle: Option<f64>,
    freight_per_cycle: Option<f64>,
    freight_per_minute: Option<f64>,
}

#[derive(Serialize)]
struct CardPerformance {
    output: Option<f64>,
    power: Option<f64>,
    generation: Option<f64>,
    freight_capacity: Option<f64>,
    transit: Option<f64>,
    freight_per_cycle: Option<f64>,
    fuel_cycle: Option<f64>,
}

const CYCLE_MINUTES: f64 = 6. / 60.;

impl CardPerformance {
    fn from_card(card: &Card) -> Self {
        let model = &catalog().cards[&card.definition];
        let freight_capacity = model.freight_capacity.map(|value| value * card.output_scale());
        let transit = model.transit.map(|seconds| seconds * (1. + card.bonus / 200.));
        Self {
            output: model.base_output.map(|amount| amount * card.output_scale()),
            power: model.base_power.map(|power| power * card.power_scale()),
            generation: model.power.map(|power| power * card.output_scale()),
            freight_capacity,
            transit,
            freight_per_cycle: freight_capacity.zip(transit).filter(|(_, seconds)| *seconds > 0.)
                .map(|(capacity, seconds)| capacity * 60. * CYCLE_MINUTES / seconds),
            fuel_cycle: model.fuel_per_minute.map(|amount| amount * CYCLE_MINUTES),
        }
    }
}

#[derive(Serialize)]
pub struct Snapshot {
    pub state: Game,
    pub profiles: Vec<Identity>,
    pub consortium_levels: BTreeMap<String, ConsortiumLevel>,
    storage: f64,
    stored: f64,
    warehouse_quote: f64,
    warehouse_next: f64,
    inventory_count: usize,
    inventory_limit: usize,
    xp_target: f64,
    title: String,
    available_rp: u32,
    unlocked: Vec<String>,
    build: Vec<BuildQuote>,
    facility_quotes: BTreeMap<String, FacilityQuotes>,
    route_targets: BTreeMap<String, Vec<Destination>>,
    card_quotes: BTreeMap<String, CardQuotes>,
    capacities: BTreeMap<String, f64>,
    contract_candidates: Vec<String>,
    contract_resets: [u64; 2],
    contract_finished: [bool; 2],
    sale_prices: BTreeMap<String, f64>,
    resource_overview: ResourceOverview,
    contracts: [ContractKind; 3],
    group_contracts: [ContractKind; 2],
    daily_offers: Vec<DailyOffer>,
    daily_card_stats: BTreeMap<String, CardPerformance>,
    supply_period: u64,
    supply_reset_seconds: f64,
    respec_seconds: u64,
    save_error: Option<String>,
    now: u64,
}

#[derive(Serialize)]
pub struct ConsortiumLevel {
    level: u32,
    member_capacity: usize,
    current_xp: f64,
    required_xp: f64,
    next_capacity: Option<(u32, usize)>,
}

fn database_error(error: rusqlite::Error) -> String {
    format!("SQLite: {error}")
}

pub fn utc_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

impl Session {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        let db = Connection::open(path).map_err(database_error)?;
        db.busy_timeout(Duration::from_secs(3))
            .map_err(database_error)?;
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS company (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                schema_version INTEGER NOT NULL,
                revision INTEGER NOT NULL,
                snapshot TEXT NOT NULL
            );",
        )
        .map_err(database_error)?;
        let entry = db
            .query_row(
                "SELECT schema_version, revision, snapshot FROM company WHERE id = 1",
                [],
                |row| {
                    Ok((
                        row.get::<_, u32>(0)?,
                        row.get::<_, u64>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(database_error)?;
        let (mut saved, revision) = match entry {
            Some((SAVE_VERSION, revision, payload)) => (
                serde_json::from_str::<SavedSession>(&payload)
                    .map_err(|error| format!("Invalid company save: {error}"))?,
                revision,
            ),
            Some((1, revision, payload)) => (
                SavedSession {
                    game: crate::legacy::upgrade_next(&payload)?,
                    profiles: BTreeMap::new(),
                },
                revision,
            ),
            Some((version, _, _)) => {
                return Err(format!(
                    "Unsupported Industriova Next save schema {version}."
                ))
            }
            None => {
                let saved = SavedSession {
                    game: Game::new(),
                    profiles: BTreeMap::new(),
                };
                let payload = serde_json::to_string(&saved).map_err(|error| error.to_string())?;
                db.execute(
                    "INSERT INTO company VALUES (1, ?1, 0, ?2)",
                    params![SAVE_VERSION, payload],
                )
                .map_err(database_error)?;
                (saved, 0)
            }
        };
        let now = utc_seconds().max(saved.game.utc_high_water);
        saved.game.claim_consortium_rewards();
        saved.game.refresh_consortium(now);
        let last_saved_at = saved.game.elapsed;
        Ok(Self {
            game: saved.game,
            profiles: saved.profiles,
            db,
            revision,
            last_saved_at,
            save_error: None,
            last_capacity_check: now,
        })
    }

    pub fn apply(&mut self, action: Action) -> Result<Snapshot, String> {
        let now = utc_seconds().max(self.game.utc_high_water);
        let mut saved = self.saved();
        match action {
            Action::CreateProfile { name } => {
                let mut profile = Game::new();
                profile.company_id = saved.next_company_id();
                profile.apply(Action::CompanyName { name }, now)?;
                saved.swap_profile(profile);
            }
            Action::SwitchProfile { company } => {
                if company == saved.game.company_id {
                    return Ok(self.snapshot());
                }
                let profile = saved
                    .profiles
                    .remove(&company)
                    .ok_or("Unknown local company.")?;
                saved.swap_profile(profile);
            }
            Action::ImportV1 { path } => {
                let mut profile = crate::legacy::read_v1(path.as_ref(), saved.next_company_id())?;
                let mut network = std::mem::take(&mut saved.game.consortium);
                crate::legacy::merge_network(&mut network, &mut profile)?;
                saved.game.consortium = network;
                saved.swap_profile(profile);
            }
            Action::ResetCompany => {
                let id = saved.game.company_id.clone();
                if let Some(group) = saved.game.consortium.membership(&id) {
                    let command = if group.members[&id].role == Role::Chairman {
                        crate::consortium::Command::Disband {
                            group: group.id.clone(),
                        }
                    } else {
                        crate::consortium::Command::Leave {
                            group: group.id.clone(),
                        }
                    };
                    saved.game.consortium_command(command, now)?;
                }
                saved.game.consortium.pending.remove(&id);
                let network = std::mem::take(&mut saved.game.consortium);
                saved.game = Game::new();
                saved.game.company_id = id;
                saved.game.consortium = network;
            }
            action => saved.game.apply(action, now)?,
        }
        saved.game.claim_consortium_rewards();
        saved.game.refresh_consortium(now);
        self.commit(&saved)?;
        self.last_capacity_check = now;
        self.last_saved_at = saved.game.elapsed;
        self.game = saved.game;
        self.profiles = saved.profiles;
        self.save_error = None;
        Ok(self.snapshot())
    }

    fn saved(&self) -> SavedSession {
        SavedSession {
            game: self.game.clone(),
            profiles: self.profiles.clone(),
        }
    }

    fn commit(&mut self, saved: &SavedSession) -> Result<(), String> {
        let payload = serde_json::to_string(saved).map_err(|error| error.to_string())?;
        let rows = self.db.execute("UPDATE company SET revision = revision + 1, snapshot = ?1, schema_version = ?3 WHERE id = 1 AND revision = ?2",
            params![payload, self.revision, SAVE_VERSION]).map_err(database_error)?;
        if rows != 1 {
            return Err("The company was changed by another instance. Reopen this window to load the latest save.".into());
        }
        self.revision += 1;
        Ok(())
    }

    pub fn advance(&mut self, elapsed: f64) {
        let now = utc_seconds().max(self.game.utc_high_water);
        self.game.advance(elapsed, now);
        if now > self.last_capacity_check
            && self
                .game
                .consortium
                .membership(&self.game.company_id)
                .is_some()
        {
            self.game.refresh_consortium(now);
            self.last_capacity_check = now;
        }
        if self.game.elapsed - self.last_saved_at > 30. {
            if let Err(error) = self.save() {
                self.report_save_error(error);
                self.last_saved_at = self.game.elapsed;
            }
        }
    }

    pub fn save(&mut self) -> Result<(), String> {
        let snapshot = self.saved();
        self.commit(&snapshot)?;
        self.last_saved_at = self.game.elapsed;
        self.save_error = None;
        Ok(())
    }

    pub fn report_save_error(&mut self, error: String) {
        self.save_error = Some(error);
    }

    pub fn invitation_preview(
        &self,
        group: &str,
        query: &str,
    ) -> Result<InvitationPreview, String> {
        self.game
            .consortium
            .invitation_preview(&self.game.company_id, group, query)
    }

    pub fn contract_quote(
        &self,
        kind: &str,
        products: &[String],
        group: bool,
    ) -> Result<ContractTerms, String> {
        self.game.preview_contract(
            kind,
            products,
            utc_seconds().max(self.game.utc_high_water),
            group,
        )
    }

    pub fn player_profile(&self) -> LocalPlayerProfile {
        self.game.local_player_profile()
    }

    pub fn snapshot(&self) -> Snapshot {
        let game = &self.game;
        let data = catalog();
        let now = utc_seconds().max(game.utc_high_water);
        let build = [
            (Board::Resources, "machine.extractor"),
            (Board::Resources, "machine.agriculture"),
            (Board::Resources, "machine.drilling"),
            (Board::Factory, ""),
            (Board::Energy, ""),
            (Board::Freight, "garage_depot"),
            (Board::Freight, "rail_station"),
            (Board::Freight, "harbor"),
            (Board::Freight, "airport"),
        ]
        .into_iter()
        .filter_map(|(board, family)| {
            Some(BuildQuote {
                board,
                family,
                name: facility_kind(board, family)?.1,
                price: facility_price(game, board, family)?,
            })
        })
        .collect();
        let facility_quotes = game
            .facilities
            .iter()
            .map(|unit| {
                let (max_lines, max_slots, ..) = unit.board.limits(&unit.family);
                let visible_lines = if unit.board == Board::Freight {
                    unit.lines.len() + 1
                } else {
                    max_lines
                };
                (
                    unit.id.clone(),
                    FacilityQuotes {
                        line: line_quote(unit),
                        next_line: actions::next_line(unit),
                        locked_lines: (0..visible_lines)
                            .filter_map(|i| {
                                actions::line_preview_at(unit, i).map(|price| (i, price))
                            })
                            .collect(),
                        slots: (0..unit.lines.len())
                            .map(|line| slot_quote(unit, line))
                            .collect(),
                        locked_slots: unit
                            .lines
                            .iter()
                            .enumerate()
                            .map(|(line, row)| {
                                (row.slots.len()..max_slots)
                                    .filter_map(|slot| {
                                        actions::slot_quote_at(unit, line, slot)
                                            .map(|cost| (slot, cost))
                                    })
                                    .collect()
                            })
                            .collect(),
                        resale: actions::facility_resale(game, unit, false),
                        resale_with_cards: actions::facility_resale(game, unit, true),
                    },
                )
            })
            .collect();
        let card_quotes = game
            .cards
            .values()
            .map(|card| {
                let model = &data.cards[&card.definition];
                let (freight_capacity, transit) = if model.kind == "freight" {
                    let (load, seconds) = vehicle_stats(game, card);
                    (Some(load), Some(seconds))
                } else {
                    (None, None)
                };
                let recipe = card.recipe.as_ref().map(|id| &data.recipes[id]);
                (
                    card.id.clone(),
                    CardQuotes {
                        upgrade: mk_quote(card),
                        resale: resale(card),
                        output: recipe.map(|r| r.amount * card.output_scale()),
                        power: recipe.map(|r| r.power * card.power_scale()).or_else(|| {
                            model.power.map(|power| {
                                power * card.output_scale() * game.multiplier("energy_output", None)
                            })
                        }),
                        cycle_progress: recipe
                            .map(|r| (card.progress / r.seconds).min(1.))
                            .unwrap_or_default(),
                        freight_capacity,
                        transit,
                        base: CardPerformance::from_card(card),
                        inputs: recipe.map(|r| r.inputs.iter().map(|(id, amount)| (id.clone(), amount * card.scale())).collect()).unwrap_or_default(),
                        fuel_cycle: model.fuel_per_minute.map(|amount| amount * card.scale() * CYCLE_MINUTES),
                        freight_per_cycle: freight_capacity.zip(transit).filter(|(_, seconds)| *seconds > 0.)
                            .map(|(capacity, seconds)| capacity * 60. * CYCLE_MINUTES / seconds),
                        freight_per_minute: freight_capacity.zip(transit).filter(|(_, seconds)| *seconds > 0.)
                            .map(|(capacity, seconds)| capacity * 60. / seconds),
                    },
                )
            })
            .collect();
        let capacities = capacity(game);
        let mut state = game.clone();
        state.telemetry = Default::default();
        let daily_offers = daily_offers(game);
        let supply_period = actions::supply_period(game.elapsed);
        let daily_card_stats = daily_offers.iter().map(|offer| {
            let mut card = Card::new("", &offer.definition, offer.price);
            card.bonus = offer.bonus;
            (offer.definition.clone(), CardPerformance::from_card(&card))
        }).collect();
        Snapshot {
            consortium_levels: game
                .consortium
                .groups
                .iter()
                .map(|(id, group)| {
                    let (current_xp, required_xp, next_capacity) = group.level_progress();
                    (
                        id.clone(),
                        ConsortiumLevel {
                            level: group.level(),
                            member_capacity: group.member_capacity(),
                            current_xp,
                            required_xp,
                            next_capacity,
                        },
                    )
                })
                .collect(),
            profiles: std::iter::once(game.identity())
                .chain(self.profiles.values().map(Game::identity))
                .collect(),
            state,
            storage: game.warehouse_capacity(),
            stored: game.stored(),
            warehouse_quote: game.warehouse_quote(),
            warehouse_next: game.next_warehouse_capacity(),
            inventory_count: game.cards.len() - game.installed().len(),
            inventory_limit: INVENTORY_LIMIT,
            xp_target: game.xp_target(),
            title: game.title().into(),
            available_rp: game.research_earned - game.research_spent(),
            unlocked: data
                .recipes
                .values()
                .filter(|recipe| game.unlocked(recipe))
                .map(|recipe| recipe.id.clone())
                .collect(),
            build,
            facility_quotes,
            route_targets: game
                .stock
                .keys()
                .filter_map(|resource| {
                    let targets = game.route_targets(resource);
                    (!targets.is_empty()).then(|| (resource.clone(), targets))
                })
                .collect(),
            card_quotes,
            contract_candidates: game.contract_candidates(&capacities),
            contract_resets: ["daily", "weekly"]
                .map(|kind| crate::contracts::cutoff(kind, now).unwrap()),
            contract_finished: ["daily", "weekly"].map(|kind| {
                game.contracts.finished_periods.get(kind)
                    == Some(&crate::contracts::period(kind, now))
            }),
            capacities,
            sale_prices: data
                .resources
                .keys()
                .map(|id| (id.clone(), game.sale_price(id)))
                .collect(),
            resource_overview: game.resource_overview(),
            contracts: PERSONAL,
            group_contracts: GROUP,
            daily_offers,
            daily_card_stats,
            supply_period,
            supply_reset_seconds: (supply_period as f64 + 1.) * actions::SUPPLY_PERIOD - game.elapsed,
            respec_seconds: game.next_respec.saturating_sub(now),
            save_error: self.save_error.clone(),
            now,
        }
    }
}

impl SavedSession {
    fn next_company_id(&self) -> String {
        (1..)
            .map(|n| format!("company.local-{n}"))
            .find(|id| {
                self.game.company_id != *id
                    && !self.profiles.contains_key(id)
                    && !self.game.consortium.identities.contains_key(id)
            })
            .expect("unused local company ID")
    }

    fn swap_profile(&mut self, mut profile: Game) {
        profile.consortium = std::mem::take(&mut self.game.consortium);
        let previous = std::mem::replace(&mut self.game, profile);
        self.profiles.insert(previous.company_id.clone(), previous);
    }
}
