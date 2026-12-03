# Industriova V2 case study

Industriova turns extraction, power, production, storage and transport into one local company simulation. The V2 port carried supported V1 game data and rules into a Windows desktop application with a TypeScript interface and a Rust engine. Its first acceptance path is small enough to trace from the UI to the engine and back to a persisted save.

## Product direction and implementation

Özay Kocak originated the game, defined the gameplay and domain rules, set feature priorities, directed implementation and reviewed results against the intended player experience. He requested the V2 Windows playtest, selected how the two generations should be presented and reviewed the public portfolio material. Codex implemented the software and prepared the automated and headless evidence described below. The resulting repository provides the source, a public Windows playtest and a separately preserved V1 portfolio.

## The first production loop

The player selects a free Mining Complex, assigns generating capacity in Energy, and installs and configures an extractor in Resources. The command deck puts the effect of that choice in view: demand and generation, available storage and company progression. The Storage readout opens the shared resource stock, Inventory shows the equipment cards held by the company, and the production guide makes recipe dependencies inspectable. After enough qualifying iron ore production the engine unlocks the iron processing recipe.

This loop also sets up logistics. The [simulation](../industriova-next/engine/src/simulation.rs) advances production and deliveries. [Action rules](../industriova-next/engine/src/actions.rs) check where equipment can be installed and require stock and an active target when confirming a freight route. [Contract rules](../industriova-next/engine/src/contracts.rs) separate quoted terms, allocation and settlement. Engine tests cover stale quotes and two contracts drawing on one physical load with settlement only once on arrival. Research is a separate progression view, backed by the [resolved catalog](../industriova-next/engine/data/catalog.json).

## Port architecture and continuity

V1 used Python/PySide6 to run its desktop experience and domain logic. V2's [React and TypeScript view](../industriova-next/src/App.tsx) calls a [typed bridge](../industriova-next/src/bridge.ts). [Tauri commands](../industriova-next/src-tauri/src/main.rs) translate those requests to Rust actions and snapshots. PixiJS handles animated production tracks in the view layer. Production, reservations and contract state remain engine decisions.

A local [SQLite session](../industriova-next/engine/src/session.rs) stores company state, including pending cargo. The persistence code saves a revisioned snapshot with a conditional update so a stale writer cannot overwrite a newer revision. The [V1 importer](../industriova-next/engine/src/legacy.rs) reads a supported V1 save and creates a separate V2 company. The [reference generator](../industriova-next/scripts/v1_reference.py) recreates synthetic comparison data from Python rules. It does not use or publish personal saves.

## Verification

| Evidence | Result and scope |
| --- | --- |
| [Engine suite](../industriova-next/engine/src/tests.rs) | 27 tests passed against the regenerated synthetic fixture. Cases included the Python-reference iron chain and market sale, freight reservations, stale contract quotes, SQLite reopen and a stale second writer. |
| Build comparison | TypeScript checked successfully. All 491 files from the reviewed frontend rebuild matched the Windows build inputs byte for byte. This was a reproducibility check with the reviewed dependencies. |
| [Public Windows package](https://github.com/oezay-kocak/industriova/releases/tag/v0.1.0-windows-playtest.1) | The extracted x64 build passed startup, iron ore production, recipe unlock and SQLite autosave reload with Windows-only PATH entries. The public ZIP was downloaded and its SHA-256 matched the published checksum. |
| [Starter layout regression](../industriova-next/scripts/test-starter-dialog.mjs) | The old Windows release fails the label-bounds check. The corrected executable keeps every label and whole word within its button at 320, 360, 480, 620, 840, 1024 and 1400 CSS pixels, then accepts a selected site through the normal entry dialog. |
| Screenshot session | Four 1400 × 900 WebView2 captures show the corrected starter picker, running extractor, inventory and Research. The starter image was recaptured after the layout fix. The other three show the original public playtest. Both sessions used fresh synthetic companies. The captures record application views, while the automated assertions cover the tested game rules. |

The automation and screenshots do not establish a controlled V1/V2 speed, memory or rendering benchmark. The [V1 release report](PORTFOLIO_RELEASE_REPORT.md) documents the Python edition's separate validation. [Browse the preserved V1 source](https://github.com/oezay-kocak/industriova/tree/22a91f643810ea8e64039ee71c5a98bc84fe4acc).
