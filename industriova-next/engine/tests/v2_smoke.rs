use industriova_engine::{catalog, Action, Address, Board, Session};
use std::time::{SystemTime, UNIX_EPOCH};

#[test]
fn powered_starter_mine_unlocks_iron_and_survives_reopen() {
    let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let path = std::env::temp_dir().join(format!(
        "industriova-v2-smoke-{}-{}.sqlite",
        std::process::id(),
        timestamp.as_nanos()
    ));
    let mut session = Session::open(&path).unwrap();
    let install = |facility: &str, card: &str| Action::Install {
        at: Address {
            facility: facility.into(),
            line: 0,
            slot: 0,
        },
        card: card.into(),
    };

    for action in [
        Action::Build {
            board: Board::Resources,
            family: "machine.extractor".into(),
        },
        install("plant-1", "test-solar-common-001"),
        install("site-1", "test-drill-common-001"),
        Action::Configure {
            card: "test-drill-common-001".into(),
            recipe: "resource.iron_ore".into(),
        },
    ] {
        session.apply(action).unwrap();
    }

    let iron_recipe = &catalog().recipes["recipe.processor.iron"];
    let before = session.snapshot();
    assert!(before.state.starter_claimed);
    assert!(!before.state.unlocked(iron_recipe));

    session.advance(120.0);
    let produced = session.snapshot();
    session.save().unwrap();
    drop(session);

    let reopened = Session::open(&path).unwrap().snapshot();
    std::fs::remove_file(path).unwrap();

    assert!(produced.state.stock["iron_ore"] > before.state.stock["iron_ore"]);
    assert!(produced.state.produced["iron_ore"] > 0.0);
    assert!(produced.state.unlocked(iron_recipe));
    assert!(reopened.state.starter_claimed);
    assert_eq!(
        reopened.state.stock["iron_ore"],
        produced.state.stock["iron_ore"]
    );
    assert_eq!(
        reopened.state.produced["iron_ore"],
        produced.state.produced["iron_ore"]
    );
    assert!(reopened.state.unlocked(iron_recipe));
}
