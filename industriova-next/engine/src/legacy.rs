//! Read-only import of the current Python playtest's SQLite state.
use crate::{
    actions::compatible,
    catalog::catalog,
    consortium::{
        Consortium, Deal, GroupEvent, Identity, Member, Network, Policy, Request, Reward, Status,
    },
    contracts::{period, Contract},
    model::{Board, Card, Destination, Facility, Game, HistorySample, Line, Route, Shipment},
};
use rusqlite::{Connection, OpenFlags};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

const RULESET: &str = "contract-priority-auto-v1";
type Fields = BTreeMap<String, Value>;
type CargoIds = BTreeMap<String, u64>;

fn decode<T: DeserializeOwned + Default>(value: &Value) -> Result<T, String> {
    if value.is_null() {
        return Ok(T::default());
    }
    serde_json::from_value(value.clone()).map_err(|error| format!("Invalid V1 data: {error}"))
}
fn fields(value: &Value) -> Result<Fields, String> {
    decode(value)
}
fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}
fn time(value: &Value) -> u64 {
    value.as_f64().unwrap_or_default().ceil() as u64
}
fn num(value: &Value) -> f64 {
    value.as_f64().unwrap_or_default()
}
fn qty(value: &Value) -> u32 {
    value.as_u64().unwrap_or_default().min(u64::from(u32::MAX)) as u32
}
fn flag(value: &Value) -> bool {
    value.as_bool().unwrap_or_default()
}
fn amounts(value: &Value) -> Result<BTreeMap<String, f64>, String> {
    let rows: BTreeMap<String, f64> = decode(value)?;
    if rows.iter().any(|(id, value)| {
        !catalog().resources.contains_key(id) || !value.is_finite() || *value < 0.
    }) {
        return Err("The V1 save contains an unknown resource or invalid quantity.".into());
    }
    Ok(rows)
}

fn route(value: &Value) -> Result<Route, String> {
    let resource = text(&value["resource_id"]);
    if !catalog().resources.contains_key(resource) {
        return Err(format!("Unknown freight resource: {resource}"));
    }
    let destination = match text(&value["destination_kind"]) {
        "market" => Destination::Market,
        "contract" => Destination::Contract,
        "consortium" => Destination::Consortium,
        _ => return Err("Unknown V1 freight destination.".into()),
    };
    Ok(Route {
        resource: resource.into(),
        destination,
    })
}

fn target(ids: &mut CargoIds, key: &str, sequence: &mut u64) -> u64 {
    *ids.entry(key.to_owned()).or_insert_with(|| {
        *sequence += 1;
        *sequence
    })
}

fn default_path() -> Result<PathBuf, String> {
    let root = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("APPDATA"))
        .ok_or("Enter the path to your V1 SQLite save.")?;
    Ok(PathBuf::from(root).join("Industriova/playtests/contract-auto-test/saves/company.sqlite"))
}

pub fn read_v1(path: &Path, company: String) -> Result<Game, String> {
    let path = if path.as_os_str().is_empty() {
        default_path()?
    } else {
        path.to_owned()
    };
    let mut db = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| format!("Open V1 save {}: {error}", path.display()))?;
    let source = db
        .transaction()
        .map_err(|error| format!("Read V1 snapshot: {error}"))?;
    let payload: String = source
        .query_row(
            "SELECT state_json FROM saves WHERE slot = 'company'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("No Python company save found: {error}"))?;
    let payload: Value =
        serde_json::from_str(&payload).map_err(|error| format!("Invalid V1 snapshot: {error}"))?;
    if text(&payload["game_ruleset"]) != RULESET
        || qty(&payload["state_schema_version"]) != 9
        || qty(&payload["economy_version"]) != 2
    {
        return Err("Select a current V1 contract-auto-test save (schema 9, economy 2).".into());
    }
    let mut game = from_v1(&payload, company)?;
    import_history(&source, &payload, &mut game)?;
    import_delivery_history(&payload["freight"]["delivery_statistics"], &mut game)?;
    Ok(game)
}

fn import_delivery_history(payload: &Value, game: &mut Game) -> Result<(), String> {
    let history = &mut std::sync::Arc::make_mut(&mut game.telemetry).deliveries;
    history.elapsed = num(&payload["seconds"]);
    type Bucket = (i64, Vec<(String, f64, f64, f64, f64)>);
    for (epoch, entries) in decode::<Vec<Bucket>>(&payload["resource_buckets"])? {
        if epoch < 0 || epoch > history.elapsed.floor() as i64 {
            return Err("Invalid V1 delivery history timestamp.".into());
        }
        for (id, market, contract, consortium, event) in entries {
            let channels = [market, contract, consortium, event];
            if catalog().resources.contains_key(&id)
                && channels
                    .iter()
                    .all(|amount| amount.is_finite() && *amount >= 0.)
            {
                history.record(epoch as f64, &id, channels);
            }
        }
    }
    type FacilityBucket = (i64, Vec<(Option<String>, Option<String>, f64, f64, f64)>);
    for (epoch, entries) in decode::<Vec<FacilityBucket>>(&payload["buckets"])? {
        if epoch < 0 || epoch > history.elapsed.floor() as i64 {
            return Err("Invalid V1 delivery history timestamp.".into());
        }
        for (card, facility, market, contract, consortium) in entries {
            let channels = [market, contract, consortium, 0.];
            if channels.iter().all(|amount| amount.is_finite() && *amount >= 0.) {
                if let Some(facility) = facility {
                    history.record_facility(epoch as f64, &facility, channels);
                }
                if let Some(card) = card {
                    history.record_card(epoch as f64, &card, channels);
                }
            }
        }
    }
    Ok(())
}

fn history_blocks(
    source: &Connection,
    references: &str,
    limit: usize,
) -> Result<Vec<(f64, f64)>, String> {
    use sha2::{Digest, Sha256};
    let keys: Vec<String> = serde_json::from_str(references).map_err(|err| err.to_string())?;
    let mut points = Vec::new();
    for digest in keys.iter().rev() {
        if points.len() >= limit {
            break;
        }
        let raw: Vec<u8> = source
            .query_row(
                "SELECT data FROM save_history_blocks WHERE slot='company' AND digest=?1",
                [digest],
                |row| row.get(0),
            )
            .map_err(|err| err.to_string())?;
        let hash = Sha256::digest(&raw);
        let digest_hex: String = hash.iter().map(|byte| format!("{byte:02x}")).collect();
        if raw.len() < 4 || digest_hex != *digest {
            return Err("Corrupt V1 history block.".into());
        }
        let count = u32::from_le_bytes(raw[..4].try_into().unwrap()) as usize;
        if count == 0 || count > (raw.len() - 4) / 16 || raw.len() != 4 + count * 16 {
            return Err("Invalid V1 history block size.".into());
        }
        let number = |i| f64::from_le_bytes(raw[i..i + 8].try_into().unwrap());
        points.extend(
            (0..count)
                .rev()
                .take(limit - points.len())
                .map(|i| (number(4 + i * 8), number(4 + (count + i) * 8))),
        );
    }
    points.reverse();
    Ok(points)
}

fn import_history(source: &Connection, data: &Value, game: &mut Game) -> Result<(), String> {
    use crate::telemetry::{MAX_STOCK_SAMPLES, STOCK_RETENTION};
    use rusqlite::OptionalExtension;
    const KEYS: [&str; 3] = ["cash", "energy.generated", "energy.consumed"];
    let external = !data["_history_storage"].is_null();
    let mut metadata = Value::Null;
    if external {
        if data["_history_storage"].as_u64() != Some(1) {
            return Err("Unsupported V1 history storage format.".into());
        }
        let (revision, header): (String, String) = source
            .query_row(
                "SELECT revision, metadata_json FROM save_history_header WHERE slot='company'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|error| format!("Read V1 history revision: {error}"))?;
        if Some(revision.as_str()) != data["_history_revision"].as_str() {
            return Err("The V1 company and history are from different save revisions.".into());
        }
        metadata = serde_json::from_str(&header)
            .map_err(|err| format!("Invalid V1 history metadata: {err}"))?;
    }
    let stock = if external {
        &metadata["inventory_history"]
    } else {
        &data["inventory_history"]
    };
    let history = &mut std::sync::Arc::make_mut(&mut game.telemetry).stock_history;
    history.elapsed = num(&stock["elapsed_seconds"]);
    history.last = stock["last_sample_at"].as_f64();
    let mut records = BTreeMap::<String, Vec<(f64, f64)>>::new();
    if external {
        let mut query = source.prepare(
            "SELECT metric_id, chunks_json FROM save_history_records WHERE slot='company' AND kind='inventory'"
        ).map_err(|err| err.to_string())?;
        let rows = query
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|err| err.to_string())?;
        for row in rows {
            let (id, references) = row.map_err(|err| err.to_string())?;
            if catalog().resources.contains_key(&id) {
                records.insert(id, history_blocks(source, &references, MAX_STOCK_SAMPLES)?);
            }
        }
    } else {
        records = decode(&stock["samples"])?;
    }
    let cutoff = history.elapsed - STOCK_RETENTION;
    for (id, points) in records {
        if !catalog().resources.contains_key(&id) {
            continue;
        }
        let retained: Vec<_> = points
            .into_iter()
            .filter(|(at, value)| {
                at.is_finite()
                    && value.is_finite()
                    && *at >= cutoff
                    && *at <= history.elapsed
                    && *value >= 0.
            })
            .collect();
        let offset = retained.len().saturating_sub(MAX_STOCK_SAMPLES);
        history
            .samples
            .insert(id, retained.into_iter().skip(offset).collect());
    }

    let mut series = Vec::new();
    for metric in KEYS {
        if external {
            let blocks: Option<String> = source.query_row(
                "SELECT chunks_json FROM save_history_records WHERE slot='company' AND kind='metric' AND metric_id=?1",
                [metric], |row| row.get(0)).optional().map_err(|err| err.to_string())?;
            series.push(match blocks {
                Some(references) => history_blocks(source, &references, 720)?,
                None => Vec::new(),
            });
        } else {
            let row = &data["history"][metric];
            let xs: Vec<f64> = decode(&row["timestamps"])?;
            let ys: Vec<f64> = decode(&row["values"])?;
            series.push(xs.into_iter().zip(ys).collect());
        }
    }
    let mut points = series[0].iter().map(|point| point.0).collect::<Vec<_>>();
    points.extend(series[1].iter().map(|point| point.0));
    points.extend(series[2].iter().map(|point| point.0));
    points.sort_by(f64::total_cmp);
    points.dedup();
    let sample = |series: &[(f64, f64)], at, fallback| {
        let end = series.partition_point(|point| point.0 <= at);
        if end > 0 {
            series[end - 1].1
        } else {
            fallback
        }
    };
    game.history = points
        .iter()
        .skip(points.len().saturating_sub(720))
        .filter(|at| at.is_finite())
        .map(|&at| HistorySample {
            at,
            cash: sample(&series[0], at, game.cash),
            stored: 0.,
            generated: sample(&series[1], at, game.generated),
            consumed: sample(&series[2], at, game.consumed),
        })
        .collect();
    Ok(())
}

fn from_v1(data: &Value, company: String) -> Result<Game, String> {
    let mut game = Game::new();
    game.company_id = company;
    let name = text(&data["consortium"]["current_company_name"]);
    if !name.is_empty() {
        game.company_name = name.into();
    }
    game.rng_seed = data["rng_seed"].as_u64().ok_or("Missing V1 world seed.")?;
    game.cash = num(&data["cash"]["amount"]);
    game.earnings = num(&data["statistics"]["total_earnings"]);
    game.elapsed = num(&data["market"]["elapsed_seconds"]);
    game.level = qty(&data["company"]["level"]);
    game.selected_title = data["company"]["selected_title"]
        .as_str()
        .map(str::to_owned);
    game.xp = num(&data["company"]["current_xp"]);
    if game.level == 0 || game.cash < 0. || game.elapsed < 0. || game.xp < 0. {
        return Err("Invalid saved company balance or clock.".into());
    }
    game.generated = num(&data["energy"]["generated"]);
    game.consumed = num(&data["energy"]["consumed"]);
    game.starter_claimed = data
        .get("resource_starter_claimed")
        .map(flag)
        .unwrap_or(true);
    game.warehouse_level = qty(&data["inventory_storage_level"]);
    game.warehouse_extra = num(&data["warehouse_capacity"]) - game.warehouse_capacity();
    let progress = &data["production_progress"];
    let xp = &data["company_xp_progress"];
    game.produced = amounts(&progress["lifetime_produced"])?;
    game.first_produced = decode(&progress["first_produced_resource_ids"])?;
    game.grandfathered_unlocks = decode(&progress["unlocked_production_ids"])?;
    game.grandfathered_unlocks
        .retain(|id| catalog().recipes.contains_key(id));
    game.mastered = decode(&progress["mastered_family_ids"])?;
    game.production_value = num(&xp["efficiency_production_value"]);
    game.milestones = decode::<Vec<u32>>(&xp["efficiency_milestones"])?.len();
    game.xp_sources = decode(&xp["xp_by_source"])?;
    let research = &data["research"];
    game.research_earned = qty(&research["total_earned"]);
    game.research = decode(&research["unlocked_node_ids"])?;
    game.specialization = decode(&research["specializations"])?;
    if game
        .research
        .iter()
        .any(|id| !catalog().research.contains_key(id))
        || game.specialization.iter().any(|(id, product)| {
            !catalog().specializations.contains_key(id)
                || !catalog().resources.contains_key(product)
        })
        || game.research_spent() > game.research_earned
    {
        return Err("Saved research is incompatible with the current catalog.".into());
    }
    game.utc_high_water =
        time(&xp["utc_high_water_timestamp"]).max(time(&research["utc_high_water_timestamp"]));
    game.next_respec = time(&research["respec_available_at"]);
    let resources = fields(&data["resources"])?;
    game.stock = amounts(
        &serde_json::to_value(
            resources
                .iter()
                .filter_map(|(id, row)| {
                    let amount = num(&row["amount"]);
                    (amount != 0.).then_some((id, amount))
                })
                .collect::<BTreeMap<_, _>>(),
        )
        .map_err(|err| err.to_string())?,
    )?;
    game.cards.clear();
    for (id, saved) in fields(&data["cards"])? {
        let old = text(&saved["definition_id"]);
        let definition = match old {
            "machine.mining_drill" => "machine.extractor",
            "machine.furnace" | "machine.blast_furnace" => "machine.processor",
            _ => old,
        };
        let model = catalog()
            .cards
            .get(definition)
            .ok_or_else(|| format!("Incompatible V1 card {old}."))?;
        let mut card = Card::new(&id, definition, num(&saved["acquisition_cost"]));
        card.mk = qty(&saved["mk_level"]).max(1);
        card.rarity = text(&saved["rarity"]).into();
        card.bonus = num(&saved["output_bonus_percent"]);
        card.investment = num(&saved["upgrade_investment"]);
        card.paused = flag(&saved["paused"]);
        let production = &data["machine_production"][&id];
        if let Some(recipe) = production["selected_production_id"].as_str() {
            let stored = catalog()
                .recipes
                .get(recipe)
                .or_else(|| {
                    catalog().recipes.values().find(|recipe| {
                        recipe.machine == definition
                            && recipe.output == text(&production["target_resource_id"])
                    })
                })
                .filter(|recipe| model.recipes.contains(&recipe.id))
                .ok_or("Incompatible saved production recipe.")?;
            card.recipe = Some(stored.id.clone());
            card.progress = num(&production["progress_seconds"]);
            card.status = text(&production["status"]).into();
        }
        let assignment = &data["freight"]["assignments"][&id];
        if !assignment.is_null() {
            card.route = Some(route(assignment)?);
        }
        game.cards.insert(id, card);
    }
    load_facilities(data, &mut game)?;
    let mut company_targets = CargoIds::new();
    let book = &data["contracts"];
    game.contracts.priorities = decode(&book["priorities"])?;
    game.contracts.last = decode(&book["last_status"])?;
    game.contracts.completed = qty(&data["statistics"]["contract_completions"]) as u64;
    if flag(&book["regular_auto"]["enabled"]) {
        game.contracts.repeat = decode(&book["regular_auto"]["resource_ids"])?;
    }
    for (kind, slot) in fields(&book["active"])? {
        let offer = &slot["offer"];
        let stage = text(&slot["status"]);
        let expires = offer["expires_at"].as_f64().map(|n| n.ceil() as u64);
        if stage == "completed" {
            if let Some(end) = expires {
                game.contracts
                    .finished_periods
                    .insert(kind.clone(), period(&kind, end.saturating_sub(1)));
            }
        } else if stage == "active" {
            let contract = Contract {
                id: target(
                    &mut company_targets,
                    text(&offer["contract_id"]),
                    &mut game.serial,
                ),
                requirements: amounts(&offer["requirements"])?,
                delivered: amounts(&slot["delivered"])?,
                cash: num(&offer["reward_cash"]),
                xp: num(&offer["reward_xp"]),
                rp: offer["reward_rp"].as_u64().unwrap_or(if kind == "daily" {
                    1
                } else if kind == "weekly" {
                    3
                } else {
                    0
                }) as u32,
                group_xp: 0.,
                period: expires
                    .map(|end| period(&kind, end.saturating_sub(1)))
                    .unwrap_or_default(),
                expires,
            };
            game.contracts.active.insert(kind, contract);
        }
    }
    let mut group_targets = CargoIds::new();
    load_network(&data["consortium"], &mut game, &mut group_targets)?;
    for row in fields(&data["freight"]["outbound_shipments"])?.into_values() {
        if flag(&row["economic_processed"])
            || (!flag(&row["active"]) && text(&row["destination_kind"]) != "consortium")
        {
            continue;
        }
        let route = route(&row)?;
        let quantity = num(&row["quantity"]);
        let mut allocations = BTreeMap::new();
        let mut cancelled_prices = BTreeMap::new();
        let saved_target = text(&row["target_id"]);
        match route.destination {
            Destination::Market => {}
            Destination::Contract => {
                let mut saved: BTreeMap<String, f64> = decode(&row["contract_allocations"])?;
                if saved.is_empty() && !saved_target.is_empty() {
                    saved.insert(saved_target.into(), quantity);
                }
                let cancelled: BTreeMap<String, f64> = decode(&row["cancelled_contract_prices"])?;
                for (key, amount) in saved {
                    let id = target(&mut company_targets, &key, &mut game.serial);
                    allocations.insert(id, amount);
                    if let Some(price) = cancelled.get(&key) {
                        cancelled_prices.insert(id, *price);
                    }
                }
            }
            Destination::Consortium => {
                let id = target(
                    &mut group_targets,
                    saved_target,
                    &mut game.consortium.next_deal,
                );
                allocations.insert(id, quantity);
            }
        }
        let remaining = num(&row["remaining_seconds"]).max(0.);
        let id = game.id();
        game.shipments.push(Shipment {
            id,
            card: text(&row["freight_card_id"]).into(),
            facility: text(&row["source_facility_id"]).into(),
            route,
            quantity,
            unit_price: num(&row["market_price"]),
            started: (game.elapsed + remaining - num(&row["transport_time_seconds"])).max(0.),
            due: game.elapsed + remaining,
            allocations,
            cancelled_prices,
        });
    }
    for category in ["freight", "machine"] {
        if let Some(index) =
            data["supply"][format!("{category}_daily_purchased_period_index")].as_u64()
        {
            game.daily_purchases.insert(category.into(), index);
        }
    }
    game.inbox = decode::<Vec<crate::model::CompanyMessage>>(&data["communications"]["messages"])?
        .into_iter()
        .rev()
        .take(100)
        .collect();
    Ok(game)
}

fn load_facilities(data: &Value, game: &mut Game) -> Result<(), String> {
    game.facilities.clear();
    let mut installed = BTreeSet::new();
    for (key, board, order_key) in [
        ("halls", Board::Factory, "factory"),
        ("resource_sites", Board::Resources, "resources"),
        ("energy_plants", Board::Energy, "energy"),
        ("freight", Board::Freight, "freight"),
    ] {
        let rows = if board == Board::Freight {
            fields(&data[key]["facilities"])?
        } else {
            fields(&data[key])?
        };
        let mut order: Vec<String> = decode(&data["building_order"][order_key])?;
        order.retain(|id| rows.contains_key(id));
        if !order.is_empty() {
            game.building_order.insert(board, order);
        }
        for (id, row) in rows {
            let family = if board == Board::Freight {
                text(&row["facility_type"])
            } else {
                text(&row["specialization"])
            };
            let family = if board == Board::Resources && family.is_empty() {
                "machine.extractor"
            } else {
                family
            };
            let tier = qty(&row["expansion_tier"]).max(1);
            let mut unit = Facility::new(&id, text(&row["name"]), board, family, tier);
            unit.investment = num(&row["building_investment"]);
            unit.paused = flag(&row["paused"]);
            let slots: BTreeMap<usize, Option<String>> = decode::<Vec<Value>>(&row["slots"])?
                .into_iter()
                .map(|slot| {
                    (
                        qty(&slot["index"]) as usize,
                        slot["card_id"].as_str().map(ToOwned::to_owned),
                    )
                })
                .collect();
            unit.lines.clear();
            if board == Board::Freight {
                let size = qty(&row["line_capacity"]).max(1) as usize;
                let purchased: Vec<usize> = decode(&row["purchased_slot_indexes"])?;
                let paused: BTreeSet<usize> = decode(&row["paused_lines"])?;
                for index in purchased {
                    let line = index / size;
                    if unit.lines.len() <= line {
                        unit.lines.resize_with(line + 1, || Line::new(0));
                    }
                    unit.lines[line].paused = paused.contains(&line);
                    unit.lines[line]
                        .slots
                        .push(slots.get(&index).cloned().flatten());
                }
            } else {
                for line in decode::<Vec<Value>>(&row["production_lines"])? {
                    if !flag(&line["unlocked"]) {
                        unit.lines.push(Line::new(0));
                        continue;
                    }
                    let indexes: Vec<usize> = decode(&line["slot_indexes"])?;
                    unit.lines.push(Line {
                        paused: flag(&line["paused"]),
                        slots: indexes
                            .iter()
                            .map(|i| slots.get(i).cloned().flatten())
                            .collect(),
                    });
                }
                while unit.lines.last().is_some_and(|line| line.slots.is_empty()) {
                    unit.lines.pop();
                }
            }
            for card in unit.lines.iter().flat_map(|line| &line.slots).flatten() {
                let item = game
                    .cards
                    .get(card)
                    .ok_or("A saved facility references an unknown card.")?;
                if !installed.insert(card.clone())
                    || !compatible(&unit, &catalog().cards[&item.definition])
                {
                    return Err(
                        "A saved facility contains a duplicate or incompatible card.".into(),
                    );
                }
            }
            game.facilities.push(unit);
        }
    }
    for (key, tier) in decode::<BTreeMap<String, u32>>(&data["infrastructure_tiers"])? {
        let (board, family) = key.split_once(':').unwrap_or((&key, ""));
        let board = match board {
            "factory" => Board::Factory,
            "resources" => Board::Resources,
            "energy" => Board::Energy,
            "freight" => Board::Freight,
            _ => continue,
        };
        game.infrastructure_tiers
            .insert(format!("{board:?}:{family}"), tier);
    }
    Ok(())
}

fn old_identity(row: &Value, id: &str) -> Identity {
    Identity {
        id: id.into(),
        name: text(&row["company_name"]).into(),
        level: qty(&row["company_level"]).max(1),
    }
}

fn load_network(data: &Value, game: &mut Game, targets: &mut CargoIds) -> Result<(), String> {
    let old_local = text(&data["current_company_id"]);
    let local = game.company_id.clone();
    let company_id = |id: &str| {
        if id == old_local {
            local.clone()
        } else {
            format!("{local}/v1/{id}")
        }
    };
    let mut network = Network::default();
    for (source, row) in fields(&data["consortiums"])? {
        let mut group = Consortium {
            id: source.clone(),
            name: text(&row["name"]).into(),
            created_at: time(&row["created_at"]),
            policy: decode(&row["join_policy"])?,
            minimum_level: qty(&row["minimum_company_level"]).max(1),
            xp: num(&row["consortium_xp"]),
            ..Default::default()
        };
        for (id, member) in fields(&row["members"])? {
            let id = company_id(&id);
            let identity = old_identity(&member, &id);
            let accepts_snapshot =
                text(&member["capacity_signature"]).starts_with("freight-only-v1:");
            network.identities.insert(id.clone(), identity.clone());
            group.members.insert(
                id,
                Member {
                    identity,
                    role: decode(&member["role"])?,
                    lifetime: num(&member["lifetime_contribution"]),
                    joined_at: time(&member["joined_at"]),
                    observed_at: member["capacity_observed_at"]
                        .as_f64()
                        .map(|n| n.ceil() as u64),
                    rates: if accepts_snapshot {
                        amounts(&member["capacity_rates"])?
                    } else {
                        BTreeMap::new()
                    },
                    prices: amounts(&member["sale_prices"])?,
                },
            );
        }
        for (key, requests) in [
            ("applications", &mut group.applications),
            ("invitations", &mut group.invitations),
        ] {
            for (id, request) in fields(&row[key])? {
                let id = company_id(&id);
                let identity = old_identity(&request, &id);
                network.identities.insert(id.clone(), identity.clone());
                requests.insert(
                    id,
                    Request {
                        identity,
                        created_at: time(&request["created_at"]),
                        invited_by: request["invited_by"].as_str().map(company_id),
                    },
                );
            }
        }
        for (kind, deal) in fields(&row["contracts"])? {
            let key = format!("{source}|{kind}|{}", text(&deal["contract_id"]));
            let id = target(targets, &key, &mut network.next_deal);
            group.deals.insert(
                kind,
                old_deal(
                    &deal,
                    id,
                    &company_id,
                    &data["reward_receipts"][text(&deal["contract_id"])],
                )?,
            );
        }
        for row in decode::<Vec<Value>>(&row["contract_history"])?
            .into_iter()
            .rev()
            .take(40)
        {
            let kind = text(&row["kind"]);
            let id = target(
                targets,
                &format!("{source}|{kind}|{}", text(&row["contract_id"])),
                &mut network.next_deal,
            );
            group
                .history
                .push_back((kind.into(), old_deal(&row, id, &company_id, &Value::Null)?));
        }
        for entry in decode::<Vec<Value>>(&row["activity"])?
            .into_iter()
            .rev()
            .take(100)
        {
            group.activity.push_back(GroupEvent {
                event: text(&entry["event_type"]).into(),
                label: text(&entry["label"]).into(),
                at: time(&entry["created_at"]),
            });
        }
        network.groups.insert(source, group);
    }
    game.consortium = network;
    Ok(())
}

fn old_deal(
    row: &Value,
    id: u64,
    company: &impl Fn(&str) -> String,
    receipts: &Value,
) -> Result<Deal, String> {
    let remap = |key| -> Result<BTreeSet<String>, String> {
        Ok(decode::<Vec<String>>(&row[key])?
            .iter()
            .map(|id| company(id))
            .collect())
    };
    let reward = |row: &Value| Reward {
        cash: num(&row["cash"]),
        xp: num(&row["company_xp"]),
        rp: qty(&row["research_points"]),
    };
    let requirements = amounts(&row["requirements"])?;
    let mut unit_prices = amounts(&row["unit_prices"])?;
    for resource in requirements.keys() {
        unit_prices
            .entry(resource.clone())
            .or_insert(catalog().resources[resource].price);
    }
    Ok(Deal {
        id,
        status: decode(&row["status"])?,
        created_at: time(&row["created_at"]),
        expires: time(&row["expires_at"]),
        started_at: row["started_at"].as_f64().map(|t| t.ceil() as u64),
        completed_at: row["completed_at"].as_f64().map(|t| t.ceil() as u64),
        rates: amounts(&row["capacity_rates"])?,
        quoted_level: qty(&row["quoted_level"]),
        unit_prices,
        member_prices: fields(&row["member_unit_prices"])?
            .into_iter()
            .map(|(id, prices)| Ok((company(&id), amounts(&prices)?)))
            .collect::<Result<_, String>>()?,
        contributions: fields(&row["contributions"])?
            .into_iter()
            .map(|(id, amounts_by_good)| Ok((company(&id), amounts(&amounts_by_good)?)))
            .collect::<Result<_, String>>()?,
        delivered: amounts(&row["delivered"])?,
        requirements,
        eligible: remap("eligible_member_ids")?,
        forfeited: remap("forfeited_member_ids")?,
        minimum_shares: decode::<BTreeMap<String, f64>>(&row["rp_minimum_shares"])?
            .into_iter()
            .map(|(id, share)| (company(&id), share))
            .collect(),
        pool: reward(&row["personal_reward"]),
        group_xp: num(&row["consortium_xp_reward"]),
        legacy_rewards: qty(&row["balance_version"]) == 0,
        receipts: fields(receipts)?
            .into_iter()
            .map(|(id, entry)| (company(&id), reward(&entry)))
            .collect(),
        ..Default::default()
    })
}

pub fn merge_network(network: &mut Network, profile: &mut Game) -> Result<(), String> {
    let old = std::mem::take(&mut profile.consortium);
    let base = network.next_deal;
    network.next_deal = base
        .checked_add(old.next_deal)
        .ok_or("Too many imported contracts.")?;
    network.identities.extend(old.identities);
    for mut group in old.groups.into_values() {
        network.next_group += 1;
        group.id = format!("consortium-{}", network.next_group);
        for deal in group
            .deals
            .values_mut()
            .chain(group.history.iter_mut().map(|(_, deal)| deal))
        {
            deal.id += base;
        }
        network.groups.insert(group.id.clone(), group);
    }
    for ship in &mut profile.shipments {
        if ship.route.destination == Destination::Consortium {
            ship.allocations = std::mem::take(&mut ship.allocations)
                .into_iter()
                .map(|(id, amount)| (id + base, amount))
                .collect();
        }
    }
    Ok(())
}

pub fn upgrade_next(payload: &str) -> Result<Game, String> {
    #[derive(Default, Deserialize)]
    struct OldConsortium {
        name: Option<String>,
        xp: f64,
        active: BTreeMap<String, Contract>,
    }
    let mut game: Game = serde_json::from_str(payload)
        .map_err(|error| format!("Invalid original Next save: {error}"))?;
    game.first_produced.extend(game.produced.keys().cloned());
    let raw: Value = serde_json::from_str(payload).map_err(|error| error.to_string())?;
    let Some(old) = raw
        .get("consortium")
        .filter(|entry| entry.get("name").is_some())
    else {
        return Ok(game);
    };
    let old: OldConsortium = decode(old)?;
    if let Some(name) = old.name {
        let now = crate::session::utc_seconds().max(game.utc_high_water);
        game.consortium_command(
            crate::consortium::Command::Create {
                name,
                policy: Policy::Open,
                minimum_level: 1,
            },
            now,
        )?;
        let current = game.company_id.clone();
        let group = game.consortium.groups.values_mut().next().unwrap();
        group.xp = old.xp;
        for (kind, active) in old.active {
            game.consortium.next_deal = game.consortium.next_deal.max(active.id);
            group.deals.insert(
                kind,
                Deal {
                    id: active.id,
                    status: Status::Active,
                    created_at: now,
                    expires: active.expires.unwrap_or(now + 86_400),
                    eligible: [current.clone()].into(),
                    contributions: [(current.clone(), active.delivered.clone())].into(),
                    delivered: active.delivered,
                    requirements: active.requirements,
                    pool: Reward {
                        cash: active.cash,
                        xp: active.xp,
                        rp: active.rp,
                    },
                    group_xp: active.group_xp,
                    legacy_rewards: true,
                    ..Default::default()
                },
            );
        }
    }
    Ok(game)
}
