use crate::{
    actions::{daily_offers, facility_price, line_preview_at, mk_quote, slot_quote, slot_quote_at, DragSource},
    catalog,
    contracts::{capacity, Contract},
    model::{Board, Destination},
    Action, Address, Game, Session,
};

const NOW: u64 = 1_794_986_000;
const DRILL: &str = "test-drill-common-001";
const SOLAR: &str = "test-solar-common-001";
const PROCESSOR: &str = "test-furnace-common-001";
const TRUCK: &str = "starter-truck-common-001";

fn at(facility: &str, slot: usize) -> Address {
    Address {
        facility: facility.into(),
        line: 0,
        slot,
    }
}

fn install(facility: &str, slot: usize, card: &str) -> Action {
    Action::Install {
        at: at(facility, slot),
        card: card.into(),
    }
}

fn build_mining() -> Action {
    Action::Build {
        board: Board::Resources,
        family: "machine.extractor".into(),
    }
}

fn configure(card: &str, output: &str) -> Action {
    let recipe = catalog()
        .recipes
        .values()
        .find(|recipe| recipe.output == output)
        .unwrap();
    Action::Configure {
        card: card.into(),
        recipe: recipe.id.clone(),
    }
}

fn route(card: &str, resource: &str, destination: Destination) -> Action {
    Action::Route {
        card: card.into(),
        resource: resource.into(),
        destination,
    }
}

#[test]
fn dragging_a_selection_closes_overlapping_swaps_and_rejects_stale_origins() {
    let mut game = Game::new();
    let facility = "hall-1";
    let cards = [PROCESSOR, "drag-processor-2", "drag-processor-3"];
    let definition = game.cards[PROCESSOR].definition.clone();
    for (slot, id) in cards.into_iter().enumerate() {
        game.cards.entry(id.into()).or_insert_with(|| crate::model::Card::new(id, &definition, 0.));
        game.apply(install(facility, slot, id), NOW).unwrap();
    }
    game.cards.get_mut(PROCESSOR).unwrap().progress = 2.;
    let drag = |to| Action::MoveSelection {
        sources: cards[..2].iter().enumerate().map(|(slot, card)| DragSource {
            at: at(facility, slot), card: (*card).into(),
        }).collect(),
        to: at(facility, to),
    };
    let original = game.facilities[0].lines[0].slots.clone();
    assert!(game.apply(drag(2), NOW).is_err());
    assert_eq!(game.facilities[0].lines[0].slots, original);
    game.apply(drag(1), NOW).unwrap();
    let swapped = [cards[2], cards[0], cards[1]].map(|id| Some(id.into()));
    assert_eq!(game.facilities[0].lines[0].slots, swapped);
    assert!(game.apply(drag(0), NOW).is_err());
    assert_eq!(game.facilities[0].lines[0].slots, swapped);
    assert_eq!(game.cards[PROCESSOR].progress, 2.);
}

#[test]
fn freight_drag_leaves_all_slots_untouched_when_a_displaced_vehicle_is_busy() {
    let mut game = Game::new();
    let facility = "garage-1";
    let second = "starter-truck-common-002";
    game.apply(install(facility, 0, TRUCK), NOW).unwrap();
    game.apply(Action::ExpandSlot { facility: facility.into(), line: 0, expected_cost: None }, NOW).unwrap();
    game.apply(install(facility, 1, second), NOW).unwrap();
    game.stock.insert("iron_ore".into(), 250.);
    game.apply(route(second, "iron_ore", Destination::Market), NOW).unwrap();
    game.advance(1., NOW);
    assert!(game.busy(second));
    let index = game.facilities.iter().position(|unit| unit.id == facility).unwrap();
    let previous = game.facilities[index].lines[0].slots.clone();
    assert!(game.apply(Action::MoveSelection {
        sources: vec![DragSource { at: at(facility, 0), card: TRUCK.into() }],
        to: at(facility, 1),
    }, NOW).is_err());
    assert_eq!(game.facilities[index].lines[0].slots, previous);
}

#[test]
fn first_site_is_free_once_and_infrastructure_uses_live_price_schedule() {
    for family in [
        "machine.extractor",
        "machine.drilling",
        "machine.agriculture",
    ] {
        let mut game = Game::new();
        assert_eq!(facility_price(&game, Board::Resources, family), Some(0.));
        game.apply(
            Action::Build {
                board: Board::Resources,
                family: family.into(),
            },
            NOW,
        )
        .unwrap();
        assert_eq!(game.cash, 1250.);
        assert_eq!(facility_price(&game, Board::Resources, family), Some(6000.));
        assert_eq!(facility_price(&game, Board::Factory, ""), Some(22800.));
        assert_eq!(slot_quote(&game.facilities[0], 0), Some(60.));
        assert_eq!(game.warehouse_quote(), 250.);
        assert_eq!(mk_quote(&game.cards[SOLAR]), Some(67.5));
    }
}

#[test]
fn infrastructure_panel_quotes_the_full_row_and_purchases_only_the_clicked_slot() {
    let mut game = Game::new();
    assert_eq!(slot_quote_at(&game.facilities[0], 0, 3), Some(60.));
    assert_eq!(slot_quote_at(&game.facilities[0], 0, 4), Some(120.));
    assert_eq!(slot_quote_at(&game.facilities[0], 0, 9), Some(420.));
    assert_eq!(slot_quote_at(&game.facilities[0], 0, 10), None);
    let unlock = |quote| Action::ExpandSlot {
        facility: "hall-1".into(),
        line: 0,
        expected_cost: Some(quote),
    };
    assert!(game.apply(unlock(120.), NOW).is_err());
    game.apply(unlock(60.), NOW).unwrap();
    assert!(game.apply(unlock(60.), NOW).is_err());
    assert_eq!(game.facilities[0].lines[0].slots.len(), 4);
    assert_eq!(game.cash, 1190.);
}

#[test]
fn freight_shows_the_next_fleet_price_before_the_purchase_is_available() {
    let mut game = Game::new();
    game.cash = 10_000.;
    let garage = game
        .facilities
        .iter()
        .position(|unit| unit.id == "garage-1")
        .unwrap();
    let preview = line_preview_at(&game.facilities[garage], 1).unwrap();
    assert_eq!(preview, 1350.);
    let expand = || Action::ExpandLine {
        facility: "garage-1".into(),
        line: Some(1),
        expected_cost: Some(preview),
    };
    assert!(game.apply(expand(), NOW).is_err());
    assert_eq!(game.cash, 10_000.);

    let (_, capacity, ..) = Board::Freight.limits(&game.facilities[garage].family);
    game.facilities[garage].lines[0]
        .slots
        .resize(capacity, None);
    game.apply(expand(), NOW).unwrap();
    assert_eq!(game.cash, 10_000. - preview);
    assert_eq!(game.facilities[garage].lines[1].slots.len(), 1);
}

#[test]
fn stack_install_keeps_quality_and_leaves_excess_selected_slots_empty() {
    let mut game = Game::new();
    game.cards.retain(|id, _| id == PROCESSOR);
    let card = game.cards[PROCESSOR].clone();
    for (id, investment) in [("card-identical", card.investment), ("card-different", 50.)] {
        game.cards.insert(
            id.into(),
            crate::model::Card {
                id: id.into(),
                investment,
                ..card.clone()
            },
        );
    }
    game.apply(
        Action::InstallStack {
            slots: vec![at("hall-1", 2), at("hall-1", 0), at("hall-1", 1)],
            card: PROCESSOR.into(),
        },
        NOW,
    )
    .unwrap();
    assert_eq!(
        game.facilities[0].lines[0].slots,
        [Some(PROCESSOR.into()), Some("card-identical".into()), None]
    );
}

#[test]
fn inventory_install_uses_the_chosen_slot_and_rolls_back_if_any_card_cannot_fit() {
    let mut game = Game::new();
    let install_both = || Action::InstallInventory {
        at: at("hall-1", 2),
        cards: vec![PROCESSOR.into(), DRILL.into()],
    };
    assert!(game.apply(install_both(), NOW).is_err());
    assert_eq!(game.facilities[0].lines[0].slots, [None, None, None]);
    game.apply(build_mining(), NOW).unwrap();
    game.apply(install_both(), NOW).unwrap();
    assert_eq!(
        game.facilities[0].lines[0].slots[2].as_deref(),
        Some(PROCESSOR)
    );
    assert_eq!(
        game.facilities.last().unwrap().lines[0].slots[0].as_deref(),
        Some(DRILL)
    );
}

#[test]
fn freight_target_confirmation_requires_stock_and_an_active_target() {
    let mut game = Game::new();
    let resource = "iron_ore";
    game.apply(install("garage-1", 0, TRUCK), NOW).unwrap();
    game.stock.remove(resource);
    let action = |destination| Action::AssignRoute {
        cards: vec![TRUCK.into()],
        resource: resource.into(),
        destination,
    };
    assert!(game.apply(action(Destination::Market), NOW).is_err());
    game.stock.insert(resource.into(), 50.);
    assert!(game.apply(action(Destination::Contract), NOW).is_err());
    game.apply(action(Destination::Market), NOW).unwrap();
    assert!(game.cards[TRUCK].route.as_ref().unwrap().destination == Destination::Market);
}

#[test]
fn python_reference_first_iron_chain_and_market_sale() {
    let mut game = Game::new();
    for action in [
        build_mining(),
        install("plant-1", 0, SOLAR),
        install("site-1", 0, DRILL),
        configure(DRILL, "iron_ore"),
    ] {
        game.apply(action, NOW).unwrap();
    }
    let recipe = catalog()
        .recipes
        .values()
        .find(|recipe| recipe.output == "iron")
        .unwrap();
    assert!(
        !game.unlocked(recipe),
        "starting stocks don't establish production"
    );
    game.advance(120., NOW);
    assert!(game.unlocked(recipe));
    let message = game
        .inbox
        .front()
        .expect("production crossing creates an inbox message");
    assert!(message.item_ids.contains(&recipe.id));
    assert!(!message.read);
    game.apply(
        Action::ReadInbox {
            messages: vec![message.message_id.clone()],
        },
        NOW,
    )
    .unwrap();
    assert!(game.inbox.front().unwrap().read);
    for action in [
        install("hall-1", 0, PROCESSOR),
        configure(PROCESSOR, "iron"),
        install("garage-1", 0, TRUCK),
        route(TRUCK, "iron", Destination::Market),
    ] {
        game.apply(action, NOW).unwrap();
    }
    game.advance(30., NOW);
    assert_eq!(game.cash, 1250.);
    assert_eq!(game.shipments.len(), 1);
    game.advance(90., NOW);
    assert_eq!(game.produced["iron_ore"], 480.);
    assert_eq!(game.produced["iron"], 120.);
    assert_eq!(game.cash, 1274.);
    assert!((game.xp_sources["market_sales"] - 2.4).abs() < 1e-9);
    let shipment_earnings: f64 = game
        .activity
        .iter()
        .filter(|entry| entry.kind == "freight")
        .filter_map(|entry| entry.amount)
        .sum();
    assert_eq!(shipment_earnings, 24.);
    let shipment_xp: f64 = game
        .activity
        .iter()
        .filter(|entry| entry.kind == "xp" && entry.label.as_deref() == Some("market sales"))
        .filter_map(|entry| entry.amount)
        .sum();
    assert!((shipment_xp - 2.4).abs() < 1e-9);
    assert!(game
        .activity
        .iter()
        .zip(game.activity.iter().skip(1))
        .all(|(newer, older)| newer.serial > older.serial));
    let overview = game.resource_overview();
    assert!(!overview.measuring);
    assert_eq!(overview.flows["iron_ore"].produced, 120.);
    assert!(overview.flows["iron_ore"].consumed > 0.);
    assert_eq!(overview.flows["iron"].delivered, [6., 0., 0., 0.]);
    assert_eq!(
        game.inbox
            .iter()
            .filter(|message| message.item_ids.contains(&recipe.id))
            .count(),
        1
    );
}

#[test]
fn inventory_history_uses_only_the_leading_resource_across_save_round_trips() {
    let mut game = Game::new();
    game.stock.clear();
    game.stock.insert("iron_ore".into(), 400.);
    game.stock.insert("copper_ore".into(), 40.);
    game.advance(1., NOW);
    game.stock.insert("iron_ore".into(), 250.);
    game.advance(300., NOW);
    game.stock.insert("iron_ore".into(), 230.);
    let saved = serde_json::to_vec(&game).unwrap();
    let restored: Game = serde_json::from_slice(&saved).unwrap();
    let profile = serde_json::to_value(restored.local_player_profile()).unwrap();
    assert_eq!(profile["stock"], serde_json::json!(["iron_ore", 230.]));
    assert_eq!(
        profile["inventory_history"],
        serde_json::json!([[1., 400.], [301., 250.]])
    );
    assert_eq!(profile["inventory_history_now"], 301.);
    assert_eq!(serde_json::to_vec(&restored).unwrap(), saved);
}

#[test]
fn daily_supply_matches_reference_draw_bonus_and_quote() {
    let game = Game::new();
    let rows = daily_offers(&game);
    let actual: Vec<_> = rows
        .iter()
        .map(|row| (row.definition.as_str(), row.bonus, row.price))
        .collect();
    assert_eq!(
        actual,
        [
            ("energy.coal_power_plant", 1.7, 2242.5),
            ("energy.gas_power_plant", 4.2, 6435.),
            ("machine.extractor", 1.8, 1477.5),
            ("machine.drilling", 1.5, 1440.),
            ("freight.train", 3.4, 3270.),
            ("freight.aircraft", 3.5, 25275.),
            ("freight.ship", 4.8, 83985.),
            ("freight.truck", 3.8, 1065.),
        ]
    );
}

#[test]
fn daily_supply_countdown_and_purchase_limit_share_the_rotation_boundary() {
    use crate::actions::SUPPLY_PERIOD;

    let mut company = Session::open(":memory:").unwrap();
    company
        .apply(Action::BuyDaily {
            definition: "freight.truck".into(),
        })
        .unwrap();
    company.advance(SUPPLY_PERIOD - 1.);
    let before = serde_json::to_value(company.snapshot()).unwrap();
    assert_eq!(before["supply_period"], 0);
    assert_eq!(before["supply_reset_seconds"], 1.);
    assert_eq!(before["state"]["daily_purchases"]["freight"], 0);

    company.advance(1.);
    let after = serde_json::to_value(company.snapshot()).unwrap();
    assert_eq!(after["supply_period"], 1);
    assert_eq!(after["supply_reset_seconds"], SUPPLY_PERIOD);
    assert_ne!(after["daily_offers"], before["daily_offers"]);
    assert_ne!(
        after["state"]["daily_purchases"]["freight"],
        after["supply_period"]
    );
}

#[test]
fn building_order_survives_reopen_without_reordering_the_simulation() {
    let path = std::env::temp_dir().join(format!(
        "industriova-building-order-{}.sqlite",
        std::process::id()
    ));
    {
        let mut company = Session::open(&path).unwrap();
        company.apply(build_mining()).unwrap();
        company
            .apply(Action::Build {
                board: Board::Resources,
                family: "machine.drilling".into(),
            })
            .unwrap();
        let before = company.snapshot().state;
        assert!(company
            .apply(Action::ReorderFacilities {
                board: Board::Resources,
                facilities: vec!["site-2".into(), "site-2".into()],
            })
            .is_err());
        let after = company
            .apply(Action::ReorderFacilities {
                board: Board::Resources,
                facilities: vec!["site-2".into(), "site-1".into()],
            })
            .unwrap()
            .state;
        assert_eq!(after.cash, before.cash);
        assert_eq!(
            serde_json::to_value(after.facilities).unwrap(),
            serde_json::to_value(before.facilities).unwrap()
        );
    }
    {
        let company = Session::open(&path).unwrap();
        assert_eq!(
            company.snapshot().state.building_order[&Board::Resources],
            ["site-2", "site-1"]
        );
    }
    std::fs::remove_file(path).unwrap();
}

#[test]
fn facility_resale_uses_paid_investment_and_keeps_infrastructure_tiers() {
    let mut game = Game::new();
    game.cash = 50_000.;
    let build = || Action::Build {
        board: Board::Factory,
        family: String::new(),
    };
    game.apply(build(), NOW).unwrap();
    game.apply(
        Action::ExpandSlot {
            facility: "hall-2".into(),
            line: 0,
            expected_cost: Some(240.),
        },
        NOW,
    )
    .unwrap();
    assert_eq!(game.cash, 50_000. - 22_800. - 240.);
    game.apply(
        Action::SellFacility {
            facility: "hall-2".into(),
            include_cards: false,
        },
        NOW,
    )
    .unwrap();
    assert_eq!(game.cash, 50_000. - 22_800. - 240. + 13_824.);
    game.apply(build(), NOW).unwrap();
    assert_eq!(
        game.facilities
            .iter()
            .find(|unit| unit.id == "hall-2")
            .unwrap()
            .tier,
        3
    );
}

#[test]
fn changed_contract_terms_cannot_accept_a_stale_quote() {
    let mut game = Game::new();
    game.apply(build_mining(), NOW).unwrap();
    let products = vec!["iron_ore".into(), "coal".into()];
    let mut expected = game
        .preview_contract("regular", &products, NOW, false)
        .unwrap();
    expected.cash += 1.;
    assert!(game
        .apply(
            Action::AcceptContract {
                kind: "regular".into(),
                products,
                repeat: true,
                expected: Some(expected)
            },
            NOW
        )
        .is_err());
    assert!(game.contracts.active.is_empty());
    assert!(game.contracts.repeat.is_empty());
}

#[test]
fn two_contracts_share_one_physical_load_and_arrival_pays_once() {
    let mut game = Game::new();
    game.apply(install("garage-1", 0, TRUCK), NOW).unwrap();
    game.apply(route(TRUCK, "iron_ore", Destination::Contract), NOW)
        .unwrap();
    let accepted = |id, amount, cash| Contract {
        id,
        requirements: [("iron_ore".into(), amount)].into(),
        delivered: Default::default(),
        cash,
        xp: cash,
        rp: 0,
        group_xp: 0.,
        period: 0,
        expires: None,
    };
    game.contracts
        .active
        .insert("regular".into(), accepted(1001, 15., 75.));
    game.contracts
        .active
        .insert("daily".into(), accepted(1002, 30., 90.));
    game.advance(1., NOW);
    let ship = &game.shipments[0];
    assert_eq!(ship.quantity, 40.);
    assert_eq!(ship.allocations, [(1001, 15.), (1002, 25.)].into());
    assert_eq!(game.stock_of("iron_ore"), 105.);
    game.advance(60., NOW + 60);
    assert_eq!(game.cash, 1325.);
    assert_eq!(game.delivery.contracts, 40.);
    assert_eq!(game.shipments[0].quantity, 5.);
    game.advance(120., NOW + 180);
    assert_eq!(game.cash, 1415.);
    assert_eq!(game.delivery.contracts, 45.);
    assert_eq!(game.contracts.completed, 2);
    assert!(!game.xp_sources.contains_key("market_sales"));
    let rewards: Vec<_> = game
        .activity
        .iter()
        .filter(|entry| entry.kind == "contract")
        .filter_map(|entry| entry.amount)
        .collect();
    assert_eq!(rewards, [90., 75.]);
    let deliveries: Vec<_> = game
        .activity
        .iter()
        .filter(|entry| entry.kind == "delivery")
        .filter_map(|entry| entry.amount)
        .collect();
    assert_eq!(deliveries, [5., 25., 15.]);
    let sources: std::collections::BTreeSet<_> = game
        .activity
        .iter()
        .filter(|entry| entry.kind == "delivery")
        .filter_map(|entry| entry.group_key.as_deref())
        .collect();
    assert_eq!(sources, ["contract:1001:iron_ore", "contract:1002:iron_ore"].into());
}

#[test]
fn production_unlock_activity_uses_v1_summary_after_four_recipes() {
    let mut game = Game::new();
    game.note_production_unlocks(&["recipe.processor.iron".to_owned()].into());
    assert_eq!(game.activity[0].message, "Iron unlocked");
    let unlocks = catalog::catalog()
        .recipes
        .keys()
        .filter(|id| id.starts_with("recipe."))
        .take(5)
        .cloned()
        .collect();
    game.note_production_unlocks(&unlocks);
    assert_eq!(game.activity[0].message, "Production expanded · 5 recipes");
    assert_eq!(game.activity.len(), 2);
}

#[test]
fn capacity_depends_on_paid_slots_and_power_and_regular_repeat_requotes() {
    let mut game = Game::new();
    assert!(capacity(&game).is_empty());
    game.apply(build_mining(), NOW).unwrap();
    assert!(capacity(&game)["iron_ore"] > 0.);
    let products = vec!["iron_ore".into(), "coal".into()];
    game.accept_contract("regular", &products, true, NOW, false)
        .unwrap();
    let accepted = game.contracts.active["regular"].clone();
    for (id, quantity) in accepted.requirements {
        game.receive(accepted.id, &id, quantity, false);
    }
    game.advance(1., NOW);
    assert_ne!(game.contracts.active["regular"].id, accepted.id);
    assert_eq!(game.contracts.repeat, products);
}

#[test]
fn sqlite_preserves_cargo_and_rejects_a_stale_second_writer() {
    let path = std::env::temp_dir().join(format!("industriova-next-{}.sqlite", std::process::id()));
    {
        let mut company = Session::open(&path).unwrap();
        let mut stale = Session::open(&path).unwrap();
        company.apply(install("garage-1", 0, TRUCK)).unwrap();
        assert!(stale.apply(Action::ExpandWarehouse).is_err());
        company
            .apply(route(TRUCK, "iron_ore", Destination::Market))
            .unwrap();
        company.advance(1.);
        company.save().unwrap();
    }
    {
        let mut company = Session::open(&path).unwrap();
        assert_eq!(company.snapshot().state.shipments[0].quantity, 40.);
        assert_eq!(company.snapshot().state.cash, 1250.);
        company.advance(60.);
        assert!(company.snapshot().state.cash > 1250.);
        assert_eq!(company.snapshot().state.delivery.market, 40.);
    }
    std::fs::remove_file(path).unwrap();
}

fn v1_fixture() -> (Game, serde_json::Value) {
    let data = serde_json::from_str(include_str!("../tests/fixtures/v1-reference.json")).unwrap();
    let source =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/v1-company.sqlite");
    let bytes = std::fs::read(&source).unwrap();
    let game = crate::legacy::read_v1(&source, "reference".into()).unwrap();
    assert_eq!(std::fs::read(source).unwrap(), bytes);
    (game, data)
}

#[test]
fn v1_sqlite_and_live_quotes_match_python_outputs() {
    let (mut game, reference) = v1_fixture();
    assert_eq!(game.company_name, "Reference Foundry");
    assert_eq!(game.cash, 1250.);
    assert_eq!(game.warehouse_capacity(), 75_280.);
    assert_eq!(game.shipments.len(), 1);
    assert_eq!(
        game.shipments[0].quantity,
        reference["market_manifest"].as_f64().unwrap()
    );
    assert_eq!(
        serde_json::to_value(capacity(&game)).unwrap(),
        reference["local_rates"]
    );

    let products: Vec<String> = serde_json::from_value(reference["products"].clone()).unwrap();
    for (kind, slots) in [("regular", 2), ("daily", 3), ("weekly", 4)] {
        let mut test = game.clone();
        test.accept_contract(kind, &products[..slots], false, NOW, false)
            .unwrap();
        let actual = &test.contracts.active[kind];
        let expected = &reference["personal"][kind];
        assert_eq!(
            serde_json::to_value(&actual.requirements).unwrap(),
            expected["requirements"]
        );
        assert_eq!(serde_json::to_value(actual.cash).unwrap(), expected["cash"]);
        assert_eq!(serde_json::to_value(actual.xp).unwrap(), expected["xp"]);
        assert_eq!(
            serde_json::to_value(actual.expires).unwrap(),
            expected["expires"]
        );
    }

    use crate::consortium::Command;
    let group = game.consortium.membership("reference").unwrap().id.clone();
    let member = "reference/v1/partner";
    assert_eq!(
        game.consortium.groups[&group].members[member].role,
        crate::consortium::Role::BoardMember
    );
    game.consortium
        .groups
        .get_mut(&group)
        .unwrap()
        .deals
        .clear();
    game.refresh_consortium(NOW);
    let quote = game.consortium_quote("weekly", &products, NOW).unwrap();
    assert_eq!(
        serde_json::to_value(&quote.requirements).unwrap(),
        reference["group_requirements"]
    );
    assert_eq!(
        serde_json::to_value(quote.cash).unwrap(),
        reference["group_pool"]["cash"]
    );
    assert_eq!(
        serde_json::to_value(quote.xp).unwrap(),
        reference["group_pool"]["xp"]
    );
    assert_eq!(
        serde_json::to_value(quote.group_xp).unwrap(),
        reference["group_xp"]
    );
    game.start_consortium("weekly", &products, Some(quote), NOW)
        .unwrap();
    let deal = &game.consortium.groups[&group].deals["weekly"];
    for resource in &products {
        assert_eq!(
            serde_json::to_value(deal.rates[resource]).unwrap(),
            reference["group_rates"][resource]
        );
    }
    assert_eq!(
        serde_json::to_value(deal.minimum_shares[member]).unwrap(),
        reference["rp_shares"]["partner"]
    );
    assert!(game
        .consortium_command(
            Command::Renew {
                group,
                kind: "weekly".into()
            },
            NOW
        )
        .is_err());
}

#[test]
fn v1_group_pays_two_separate_company_wallets_once_at_arrival() {
    let (mut founder, reference) = v1_fixture();
    let id = founder
        .consortium
        .membership("reference")
        .unwrap()
        .id
        .clone();
    let mut partner = founder.clone();
    partner.shipments.clear();
    partner.company_id = "reference/v1/partner".into();
    partner.consortium = std::mem::take(&mut founder.consortium);
    partner.stock.insert("iron_ore".into(), 40.);
    partner
        .apply(route(TRUCK, "iron_ore", Destination::Consortium), NOW)
        .unwrap();
    partner.advance(1., NOW);
    assert_eq!(partner.cash, 1250.);
    assert_eq!(
        partner.consortium.groups[&id].deals["weekly"]
            .delivered
            .len(),
        0
    );
    partner.advance(60., NOW);
    assert_eq!(partner.delivery.consortium, 40.);
    assert_eq!(partner.cash, 1250.);
    founder.consortium = std::mem::take(&mut partner.consortium);
    founder
        .apply(Action::ClearRoute { card: TRUCK.into() }, NOW)
        .unwrap();
    founder.advance(60., NOW);
    assert_eq!(founder.cash, 1290.);

    let goods = founder.consortium.groups[&id].deals["weekly"]
        .requirements
        .clone();
    for resource in goods.keys() {
        let remaining = founder.consortium.groups[&id].deals["weekly"].needed(resource);
        founder.stock.insert(resource.clone(), remaining);
        founder
            .apply(route(TRUCK, resource, Destination::Consortium), NOW)
            .unwrap();
        founder.advance(1. + (remaining / 40.).ceil() * 60., NOW);
    }
    let group = &founder.consortium.groups[&id];
    let deal = &group.deals["weekly"];
    assert_eq!(deal.status, crate::consortium::Status::Completed);
    assert_eq!(
        serde_json::to_value(group.xp).unwrap(),
        reference["group_xp"]
    );
    assert_eq!(
        serde_json::to_value(&deal.receipts["reference"]).unwrap(),
        reference["receipts"]["company.local"]
    );
    assert_eq!(
        serde_json::to_value(&deal.receipts[&partner.company_id]).unwrap(),
        reference["receipts"]["partner"]
    );
    assert_eq!(founder.cash, 1290. + 95_950.);
    assert_eq!(founder.research_earned, 3);
    partner.consortium = std::mem::take(&mut founder.consortium);
    partner.claim_consortium_rewards();
    partner.claim_consortium_rewards();
    assert_eq!(partner.cash, 1300.);
    assert_eq!(partner.research_earned, 0);
}

#[test]
fn local_profiles_share_directory_but_keep_separate_saves_and_permissions() {
    use crate::consortium::{Command, Policy, Role};
    let mut session = Session::open(":memory:").unwrap();
    let action = |command| Action::Consortium { command };
    session
        .apply(action(Command::Create {
            name: "Alpine Works".into(),
            policy: Policy::Application,
            minimum_level: 1,
        }))
        .unwrap();
    let id = "consortium-1".to_owned();
    let app = session
        .apply(Action::CreateProfile {
            name: "Partner Works".into(),
        })
        .unwrap();
    let partner = app.state.company_id;
    assert!(app.state.consortium.membership(&partner).is_none());
    assert!(session.invitation_preview(&id, "Partner Works").is_err());
    session
        .apply(action(Command::Apply { group: id.clone() }))
        .unwrap();
    assert!(session
        .apply(action(Command::Join { group: id.clone() }))
        .is_err());
    session
        .apply(Action::SwitchProfile {
            company: "company.local".into(),
        })
        .unwrap();
    let preview =
        serde_json::to_value(session.invitation_preview(&id, "Partner Works").unwrap()).unwrap();
    assert_eq!(preview["identity"]["id"], partner.as_str());
    assert_eq!(preview["eligible"], true);
    assert!(session.snapshot().state.consortium.groups[&id]
        .invitations
        .is_empty());
    session
        .apply(action(Command::ApplicationDecision {
            group: id.clone(),
            company: partner.clone(),
            accept: true,
        }))
        .unwrap();
    session
        .apply(action(Command::ChangeRole {
            group: id.clone(),
            company: partner.clone(),
            role: Role::BoardMember,
        }))
        .unwrap();
    let preview = serde_json::to_value(session.invitation_preview(&id, &partner).unwrap()).unwrap();
    assert_eq!(preview["eligible"], false);
    session
        .apply(Action::SwitchProfile {
            company: partner.clone(),
        })
        .unwrap();
    assert!(session
        .apply(action(Command::Disband { group: id.clone() }))
        .is_err());
    assert!(session
        .apply(action(Command::Invite {
            group: id.clone(),
            query: "Invented Identity".into()
        }))
        .is_err());
    session.apply(Action::ExpandWarehouse).unwrap();
    session
        .apply(Action::SwitchProfile {
            company: "company.local".into(),
        })
        .unwrap();
    let state = session
        .apply(action(Command::Transfer {
            group: id.clone(),
            company: partner.clone(),
        }))
        .unwrap()
        .state;
    assert_eq!(state.cash, 1250.);
    assert_eq!(
        state.consortium.groups[&id].members[&partner].role,
        Role::Chairman
    );
    session
        .apply(action(Command::Leave { group: id.clone() }))
        .unwrap();
    session
        .apply(Action::SwitchProfile { company: partner })
        .unwrap();
    assert_eq!(session.snapshot().state.cash, 1000.);
    assert!(session
        .apply(action(Command::Leave { group: id.clone() }))
        .is_err());
    session
        .apply(action(Command::Disband { group: id }))
        .unwrap();
}

#[test]
fn invitation_expiry_and_limits_match_v1_for_each_request_kind() {
    use crate::consortium::{Command, Identity, Network, Policy};
    let mut network = Network::default();
    let identity = |id: &str| Identity {
        id: id.into(),
        name: id.into(),
        level: 20,
    };
    let lead = identity("lead");
    network
        .command(
            lead.clone(),
            Command::Create {
                name: "North Plant".into(),
                policy: Policy::Application,
                minimum_level: 10,
            },
            NOW,
        )
        .unwrap();
    let id = "consortium-1".to_owned();
    for n in 0..3 {
        let applicant = identity(&format!("applicant-{n}"));
        network
            .command(applicant, Command::Apply { group: id.clone() }, NOW)
            .unwrap();
        let invitee = identity(&format!("invitee-{n}"));
        network
            .identities
            .insert(invitee.id.clone(), invitee.clone());
        network
            .command(
                lead.clone(),
                Command::Invite {
                    group: id.clone(),
                    query: invitee.id,
                },
                NOW,
            )
            .unwrap();
    }
    assert!(network
        .command(
            identity("fourth"),
            Command::Apply { group: id.clone() },
            NOW
        )
        .is_err());
    network.expire(NOW + 43_199);
    assert_eq!(network.groups[&id].applications.len(), 3);
    assert_eq!(network.groups[&id].invitations.len(), 3);
    network.expire(NOW + 43_200);
    assert!(network.groups[&id].applications.is_empty());
    assert!(network.groups[&id].invitations.is_empty());
    assert_eq!(network.groups[&id].members.len(), 1);
}

#[test]
fn late_and_rejoined_members_can_supply_freight_but_cannot_receive_rewards() {
    use crate::consortium::{Command, Identity, Reward, Status};
    let (mut founder, _reference) = v1_fixture();
    let founder_id = founder.company_id.clone();
    let group = founder
        .consortium
        .membership(&founder_id)
        .unwrap()
        .id
        .clone();
    let partner = "reference/v1/partner".to_owned();
    let late = "company.late".to_owned();
    founder.shipments.clear();
    {
        let deal = founder
            .consortium
            .groups
            .get_mut(&group)
            .unwrap()
            .deals
            .get_mut("weekly")
            .unwrap();
        deal.requirements = [("iron_ore".into(), 120.)].into();
        deal.pool = Reward {
            cash: 120.,
            xp: 120.,
            rp: 1,
        };
    }
    founder
        .consortium
        .command(
            Identity {
                id: late.clone(),
                name: "Late Works".into(),
                level: 1,
            },
            Command::Apply {
                group: group.clone(),
            },
            NOW,
        )
        .unwrap();
    let approval = |company| Command::ApplicationDecision {
        group: group.clone(),
        company,
        accept: true,
    };
    founder
        .consortium_command(approval(late.clone()), NOW)
        .unwrap();
    founder
        .consortium_command(
            Command::Remove {
                group: group.clone(),
                company: partner.clone(),
            },
            NOW,
        )
        .unwrap();
    founder
        .consortium
        .command(
            Identity {
                id: partner.clone(),
                name: "Reference Partner".into(),
                level: 1,
            },
            Command::Apply {
                group: group.clone(),
            },
            NOW,
        )
        .unwrap();
    founder
        .consortium_command(approval(partner.clone()), NOW)
        .unwrap();

    let send = |game: &mut Game| {
        game.stock.insert("iron_ore".into(), 40.);
        game.apply(route(TRUCK, "iron_ore", Destination::Consortium), NOW)
            .unwrap();
        game.advance(61., NOW);
    };
    for id in [late.clone(), partner.clone()] {
        let mut member = founder.clone();
        member.company_id = id;
        member.consortium = std::mem::take(&mut founder.consortium);
        send(&mut member);
        founder.consortium = std::mem::take(&mut member.consortium);
    }
    send(&mut founder);
    let deal = &founder.consortium.groups[&group].deals["weekly"];
    assert_eq!(deal.status, Status::Completed);
    assert!(deal.contributions.contains_key(&late) && deal.contributions.contains_key(&partner));
    assert_eq!(deal.receipts.keys().collect::<Vec<_>>(), [&founder_id]);
    assert_eq!(deal.receipts[&founder_id].cash, 40.);
    assert_eq!(founder.cash, 1290.);
}

#[test]
fn disbanded_consortium_cargo_sells_once_on_arrival() {
    use crate::consortium::Command;
    let (mut game, _) = v1_fixture();
    let group = game
        .consortium
        .membership(&game.company_id)
        .unwrap()
        .id
        .clone();
    game.shipments.clear();
    game.apply(route(TRUCK, "iron_ore", Destination::Consortium), NOW)
        .unwrap();
    game.advance(1., NOW);
    assert_eq!(game.shipments.len(), 1);
    assert_eq!(game.cash, 1250.);
    game.consortium_command(Command::Disband { group }, NOW)
        .unwrap();
    game.advance(120., NOW);
    assert_eq!(game.cash, 1290.);
    assert_eq!(game.delivery.market, 40.);
    assert_eq!(game.delivery.consortium, 0.);
}

#[test]
fn efficiency_milestones_reset_at_utc_midnight_but_first_production_does_not() {
    let references: serde_json::Value =
        serde_json::from_str(include_str!("../tests/fixtures/v1-reference.json")).unwrap();
    let mut game = Game::new();
    for action in [
        build_mining(),
        install("plant-1", 0, SOLAR),
        install("site-1", 0, DRILL),
        configure(DRILL, "iron_ore"),
    ] {
        game.apply(action, NOW).unwrap();
    }
    game.advance(1_500., NOW);
    assert_eq!(game.produced["iron_ore"], 3_000.);
    game.advance(1_500., NOW + 86_400);
    assert_eq!(game.produced["iron_ore"], 6_000.);
    assert_eq!(
        serde_json::to_value(game.xp_sources).unwrap(),
        references["two_day_xp"]
    );
}

#[test]
fn imported_profile_and_its_outbound_cargo_survive_switch_and_reopen() {
    let destination = std::env::temp_dir().join(format!(
        "industriova-v1-import-{}.sqlite",
        std::process::id()
    ));
    let source =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/v1-company.sqlite");
    let source_bytes = std::fs::read(&source).unwrap();
    let profile_id;
    {
        let mut session = Session::open(&destination).unwrap();
        let imported = session
            .apply(Action::ImportV1 {
                path: source.to_string_lossy().into_owned(),
            })
            .unwrap();
        profile_id = imported.state.company_id;
        assert_eq!(imported.profiles.len(), 2);
        assert_eq!(imported.state.shipments.len(), 1);
        session
            .apply(Action::ClearRoute { card: TRUCK.into() })
            .unwrap();
        session
            .apply(Action::SwitchProfile {
                company: "company.local".into(),
            })
            .unwrap();
        session.advance(400.);
        assert_eq!(session.snapshot().state.cash, 1250.);
    }
    {
        let mut session = Session::open(&destination).unwrap();
        let imported = session
            .apply(Action::SwitchProfile {
                company: profile_id,
            })
            .unwrap()
            .state;
        assert_eq!(imported.cash, 1250.);
        assert_eq!(imported.shipments.len(), 1);
        session.advance(60.);
        session.save().unwrap();
        assert_eq!(session.snapshot().state.cash, 1290.);
    }
    let mut reopened = Session::open(&destination).unwrap();
    reopened.advance(120.);
    assert_eq!(reopened.snapshot().state.cash, 1290.);
    drop(reopened);
    assert_eq!(std::fs::read(source).unwrap(), source_bytes);
    std::fs::remove_file(destination).unwrap();
}
