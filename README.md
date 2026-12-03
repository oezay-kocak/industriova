# Industriova

**Industriova V2 (Industriova Next)** is a local Windows desktop playtest of an industrial production simulation. Build a starter mining site, provide power, configure extraction, and use inventory, freight, contracts and research to develop the company.

## Architecture

- `industriova-next/src/` contains the React and TypeScript interface. Vite builds the application bundle, with PixiJS handling animated production tracks.
- `industriova-next/src-tauri/` hosts the interface in WebView2 and connects it to Rust through typed Tauri commands.
- `industriova-next/engine/` owns production, inventory, power, freight, contracts and progression. The standalone V2 catalog is derived from V1's resolved game definitions.
- SQLite stores local profiles, company state and pending freight. Transactions and revision checks protect the save from stale writers. The default V2 save is `%LOCALAPPDATA%\com.industriova.next\company.sqlite`.

The local consortium and leaderboard use local company profiles. Play uses an in-game economy and requires no account or game server. A V1 import is available from the company profile for the supported V1 ruleset. The import reads the V1 database and creates a separate V2 company.

## Develop and test V2

Use Windows x64 with WebView2, Node 22 or later, pnpm (11.25.0 in the reviewed dependency cache), Rust and a Windows C toolchain. Tauri's standard Windows setup uses MSVC and a Windows SDK. If using MinGW, keep tool and build paths free of spaces.

```powershell
cd industriova-next
pnpm install --frozen-lockfile
pnpm build
pnpm tauri dev
pnpm tauri build --no-bundle
```

The desktop build uses the system WebView2 runtime. The frontend bundle requires the Tauri backend for gameplay.

### Engine tests

Set up the V1 Python development environment as described in [the V1 README](README.v1.md), then regenerate the synthetic comparison database before running the tests.

```powershell
cd industriova-next
..\.venv\Scripts\python.exe scripts1_reference.py
cargo test --locked -p industriova-engine
```

## V1

The original Python/PySide6 Windows project remains at the repository root. Its setup, tests and rights notice are documented in the [V1 README](README.v1.md). The [archived V1 source](https://github.com/oezay-kocak/industriova/tree/22a91f643810ea8e64039ee71c5a98bc84fe4acc) links directly to the preserved commit.

See [the V2 case study](docs/CASE_STUDY_V2.md) for implementation and QA evidence. See [the V2 rights and provenance notice](industriova-next/RIGHTS.md) for artwork, catalog and dependency information.
