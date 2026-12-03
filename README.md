# Industriova V2

**A Windows industrial production simulation by Özay Kocak.** Start with a free extraction site, supply it with power, and turn raw materials into inventory, production unlocks and freight. V2 puts that loop in a command deck with a shared readout for cash, energy, storage and company progression.

[Download the Windows x64 playtest](https://github.com/oezay-kocak/industriova/releases) · [V2 case study](docs/CASE_STUDY_V2.md) · [V1 documentation](README.v1.md) · [V1 source archive](https://github.com/oezay-kocak/industriova/tree/22a91f643810ea8e64039ee71c5a98bc84fe4acc)

![Industriova V2 Resources board with an active iron ore extractor, energy and storage readouts, and expansion slots](docs/images/v2/02-ore-production.png)

*The Resources board shows one extractor running at Mining Complex 1. The command deck shows its power draw against available generation and the amount held in shared storage.*

## Play the Windows build

Download and extract the entire release ZIP to a writable folder. Open **Industriova Next.exe** with **WebView2Loader.dll** beside it. The system Microsoft Edge WebView2 Runtime must be installed. The playtest uses local company profiles and in-game currency. No account or development tools are required.

1. Choose **Mining Complex** in the free starter-site picker.
2. Install a solar array on **Energy**. Return to **Resources**, install an extractor and assign the **Iron Ore** recipe.
3. Watch the running card and storage readout. Open the command deck’s **Storage** readout to inspect shared stock. **Inventory** manages equipment cards. Producing enough ore opens the next processing step.
4. Use **Freight** to assign a route and **Contracts** to check targets and terms. The engine checks available stock and active targets before dispatch and settles cargo on arrival. Research offers a separate tree of prerequisites and effects.

## V2 views

![The Choose Starting Site dialog with Mining Complex selected beside Drilling Field and Agricultural Estate](docs/images/v2/01-starter-site.png)

*Starter site. The three choices establish the company's first extraction route. Mining Complex is selected here.*

![Inventory cards for extractors, freight trucks and processors beneath the shared storage readout](docs/images/v2/03-inventory.png)

*Inventory. Inventory lists equipment held by the company. The command deck still shows the shared storage total and the first-production event above it.*

![The Industriova V2 research interface with a tree of research choices](docs/images/v2/04-research.png)

*Research. The tree presents the company's research choices and prerequisites in a dedicated view.*

The starter picker was recaptured from the corrected V2 Windows build. The other images show the original V2 playtest. Both sessions used synthetic companies. See [capture and QA evidence](docs/CASE_STUDY_V2.md#verification) for the build, scenario and test scope.

## What changed from V1

| Area | V1 | V2 |
| --- | --- | --- |
| Desktop UI | Python with PySide6/Qt boards and dialogs | React and TypeScript in a Tauri/WebView2 shell, with PixiJS for animated production tracks |
| Simulation boundary | Python rules and desktop screens in the same application | Rust owns commands and state. The UI invokes typed Tauri commands and renders returned snapshots |
| Player workflow | Facility boards, production configuration and logistics dialogs | A shared command deck keeps cash, energy, storage and progression visible across Resources, Factory, Energy, Freight, Inventory, Contracts and Research |
| Data and continuity | Original Python definitions and SQLite saves | A resolved V1-derived catalog and an importer for supported V1 saves that creates a separate V2 company |
| Persistence | Python-managed SQLite | Rust session snapshots in SQLite, with an atomic, revision-checked snapshot update to prevent stale writes |

V1 remains a runnable historical edition with its own [README](README.v1.md) and [case study](docs/CASE_STUDY.md). The V2 port preserves selected rules and verifies them against synthetic V1 references. The test scope is described in the [V2 case study](docs/CASE_STUDY_V2.md).

## Source and development

- [React application](industriova-next/src/App.tsx) and [facility boards](industriova-next/src/BoardView.tsx)
- [Typed frontend bridge](industriova-next/src/bridge.ts) and [Tauri commands](industriova-next/src-tauri/src/main.rs)
- [Simulation](industriova-next/engine/src/simulation.rs), [contracts](industriova-next/engine/src/contracts.rs) and [catalog](industriova-next/engine/data/catalog.json)
- [SQLite session](industriova-next/engine/src/session.rs), [V1 importer](industriova-next/engine/src/legacy.rs) and [engine tests](industriova-next/engine/src/tests.rs)

On Windows x64, install WebView2, Node 22 or newer, pnpm, Rust and a Windows C toolchain. The standard Tauri setup uses MSVC and a Windows SDK. With MinGW, keep tool and build paths free of spaces.

```powershell
cd industriova-next
pnpm install --frozen-lockfile
pnpm build
pnpm tauri dev
pnpm tauri build --no-bundle
```

For engine parity tests, first set up the V1 Python environment using [the V1 instructions](README.v1.md). Then regenerate the synthetic fixture locally and run the locked tests.

```powershell
cd industriova-next
../.venv/Scripts/python.exe scripts/v1_reference.py
cargo test --locked -p industriova-engine
```

To check the starter dialog in a built Windows playtest, run `node scripts/test-starter-dialog.mjs "<extracted app directory>"` from `industriova-next`. The check opens the desktop build hidden with a fresh test save.

Özay defined the product, prioritized the requirements and directed and reviewed the development work. Codex implemented the software. The [case study](docs/CASE_STUDY_V2.md) traces requirements to code and acceptance evidence. See [V2 rights and provenance](industriova-next/RIGHTS.md) for the artwork, catalog and dependencies.
