<p align="center"><img src="web/icon-512.png" width="160" alt=""></p>

# MH Wilds Loadout Optimizer

A small build search tool for Monster Hunter Wilds. Pick the skills you want, and it looks for the
armor, charm, and decorations that get you there. It runs in the browser, in English, Simplified
Chinese, and Traditional Chinese. Simplified Chinese is supported best, since that's the language I
play the game in. The site is linked in this repository's About section.

## AI disclosure

I vibe coded this whole thing with an AI assistant (Claude Code) and am sharing it in case it helps
someone. Tests compare the search against brute force on random cases, but there are surely bugs left
in the search, the data, or the UI. Double-check anything important in game.

## Game data

Game data comes from MHDB and may lag behind game updates; the site shows which game version it
matches. To refresh it:

```sh
go run ./cmd/fetch -game-version <version>
```

## Running locally

```sh
go run .                      # local server at http://127.0.0.1:8377
go run ./cmd/site -out dist   # build the static site, where the search runs as WebAssembly
go test ./...
```

Pushing to `main` builds and deploys the static site to GitHub Pages.

## Credits

- Game data: [MHDB (Monster Hunter DB)](https://docs.wilds.mhdb.io), extracted from the game files by
  its contributors with [mhdb-wilds-data](https://github.com/LartTyler/mhdb-wilds-data).
- Design inspired by [bmon's Wilds builder](https://wilds.bmon.tw).
- This is an unofficial fan project, not affiliated with or endorsed by CAPCOM.

## License

The source code is under the [MIT License](LICENSE). The game data in `data/mhdb` is not covered by it.
