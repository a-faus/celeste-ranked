# Celeste Ranked browser launcher

**Play online:** [Celeste Ranked](https://a-faus.github.io/celeste-ranked/) · [Open the game](https://a-faus.github.io/celeste-ranked/game/)

This repository publishes one Celeste browser launcher for Celeste Ranked. The game runs in desktop Chrome or Edge through the Webleste WebAssembly port. The launcher prepares the Celeste game data, installs Everest, places Celeste Ranked and its required helpers in an isolated mod folder, then starts the game. Old map mods from the shared game directory are no longer copied into Ranked's mod folder.

The first browser launch downloads about 868 MB of Celeste game data from the existing [a-faus Celeste browser package](https://github.com/a-faus/celeste-browser). The launcher installs the verified official Everest 1.6722.0 stable runtime from the bundled package before applying the browser patch. Ranked requires Everest 1.6662.0 or newer.

## Included mod archives

The launcher installs only these 13 mod archives into its private browser mod folder. Versions and SHA-256 hashes are recorded in [`public-site/game/package-manifest.json`](public-site/game/package-manifest.json). Each archive is verified before installation.

| Mod | Version | Why it is included |
| --- | --- | --- |
| Celeste Ranked | 0.2.2 | The game mode, with startup auto-updates disabled for the mounted browser mod folder |
| RankedLobby | 1.1.0 | Ranked multiplayer lobby |
| CommunalHelper | 1.25.10 | RankedLobby dependency |
| CrystallineHelper | 1.17.3 | RankedLobby dependency |
| ExtendedVariantMode | 0.51.3 | RankedLobby dependency |
| FemtoHelper | 1.16.9 | RankedLobby dependency |
| FrostHelper | 1.81.2 | RankedLobby dependency |
| HonlyHelper | 1.7.5 | RankedLobby dependency |
| KoseiHelper | 1.24.2.0 | RankedLobby dependency |
| MaxHelpingHand | 1.40.12 | RankedLobby dependency |
| OutbackHelper | 1.7.3 | RankedLobby dependency |
| Pandora's Box | 1.0.49 | RankedLobby dependency |
| VivHelper | 1.14.10 | RankedLobby dependency |

Everest 1.6722.0 is installed from the verified `public-site/game/data/everest-framework.tar.gz` package. It is runtime support, not a mod archive in the private mod folder.

The browser-published Celeste Ranked archive disables its own request to turn startup updates back on. That keeps Everest from trying to replace an archive in the browser's mounted, read-only mod folder. The shared Celeste save profile is not changed by this compatibility patch.

## Browser storage

Game files and Ranked's mod folder use an isolated OPFS namespace so this launcher does not replace the mod folders in the other a-faus pages. Saves use the shared browser-local Celeste save folder and are not uploaded or synced. Keep only one browser Celeste game open while playing.

## Deploying

GitHub Pages deploys the contents of `public-site` using the workflow in `.github/workflows/pages.yml`. The game data is fetched from the Celeste browser package at runtime. The browser bootstrap verifies every downloaded game chunk and mod archive with SHA-256 before saving it.

The browser runtime is based on [Webleste](https://github.com/MercuryWorkshop/celeste-wasm). Cross-origin isolation is provided by `coi-serviceworker`, under the included MIT license. Everest's license notice is also included in `public-site`.

## Browser compatibility

The browser package skips Celeste Ranked's custom pause/options menu hooks and room-mirror hooks because they use unsupported runtime detours in this WebAssembly build. Its MaxHelpingHand archive also skips one Everest module-registration detour that crashes during browser startup. The helper's regular load and content hooks remain enabled. Celeste Ranked skips the Steamworks-backed server connection, which this browser runtime cannot provide. Ranked-instance startup, local ranked run mechanics, and the level timer remain enabled. Online ranked services and lobbies require a desktop build.
