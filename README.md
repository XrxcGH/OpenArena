# Fieldside

**Event production for robotics events:** scoring, match timing, rankings, and audience displays. FTC first, with FRC and more to follow.

> **BETA, for in-house testing only.** Fieldside is not ready for public events. Expect missing pieces, rough edges, and changes to saved data between betas. Windows only for now.

Fieldside runs on one laptop at the event. It keeps an append-only event log, serves audience screens and scorer tablets over the event network, and gives the desk one operator screen. It never needs the internet.

## What works in this beta

This first build is the foundation the beta features are built on:

- **Desktop app.** Starts the Fieldside core, restarts it if it stops (at most 3 times in 10 minutes), keeps the screen awake, and asks before it stops.
- **Event log.** Every change is validated, written, and flushed to disk before it takes effect. Sequence numbers survive restarts. A damaged log is never rewritten; Fieldside starts a new one that names the old one. State is rebuilt from the log, byte for byte.
- **LAN server.** Serves the front page, audience surfaces, the operator UI, and a live feed with resume. It answers only the routes it lists, binds to this computer until an operator picks a network, and loads nothing from the internet.
- **Domain model.** Events, teams, matches, alliances, score breakdowns, results, corrections, rankings, roles, and the match state machine, shared by every part of the app.
- **Programs as data.** Program profiles (FTC, FRC, table play, and a fictional test program) and season packs with validators. A fictional demo game is included.
- **Never-blank screens.** Every surface shows the last picture or a line that says why, and the emergency banner shows everywhere until it is cleared.

Coming in this beta: schedule generation with quality checks, the match timer and sounds, scorer pages, head referee review and commit, audited corrections, rankings with tiebreakers, result exports, backup and restore, roles and codes, the field system mode badge, and the 2026-27 FTC season pack.

## Robot control: experimental and unverified

Fieldside includes the rules for FTC robot control (one relay per robot, or a single team's Driver Station), with a fake Robot Controller for tests. **This feature is experimental and unverified.** It has not passed bench tests B0 to B16, and nothing in Fieldside claims it is safe.

- It is **off by default**.
- It cannot be turned on until an admin sets a Settings switch labeled unverified, with the admin code.
- Even then, it works only at a Groundwork in-house event, in all-in-one mode, never at an official event, and with a named adult field lead.
- Every Driver Station STOP is passed on at once, never delayed or changed.

Do not rely on it to keep anyone safe. Keep a person at every robot's power switch.

## Install

Download the installer and `SHA256SUMS.txt` from the latest release. Releases are not signed yet, so Windows SmartScreen warns on first run. Check the file before you run it:

```powershell
Get-FileHash .\Fieldside-0.1.0-beta.1-win-x64.exe -Algorithm SHA256
```

The hash must match the line in `SHA256SUMS.txt`.

## Build from source

You need Node.js 22.

```sh
npm install
npm run typecheck
npm test
npm run build
npm run dist:win    # Windows installer and SHA256SUMS.txt in release/
```

`npm run dev` opens the app with live reload for the operator UI.

## What is in this repository

| Folder | What it is |
|---|---|
| `apps/desktop` | The Electron app: starts and supervises the core, opens the operator UI. |
| `apps/core` | The Fieldside core: event log, state, snapshots, and the LAN server. |
| `apps/ui` | The operator UI (React and Vite), served by the core at `/app/`. |
| `packages/event-log` | The shared event-log envelope (draft, `schemaVersion` 0): types, validator, canonical JSON, and ids. |
| `packages/schemas` | Program profile and season pack types, validators, and the built-in data. |
| `packages/domain` | The shared domain model, the match state machine, scoring, robot-control rules, and the message catalog. |
| `surfaces` | Web surfaces for screens and tablets: the front page and the display. |
| `scripts` | Dev, Windows packaging, and the name check run in CI. |

## Privacy

Fieldside shows team numbers and team names only. It stores no student names, contacts, or photos, and no surface shows people.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution and [TRADEMARKS.md](TRADEMARKS.md) for the names the license does not cover. Contributions are welcome under the [DCO](CONTRIBUTING.md#sign-your-work-dco).

Maintained by Eric Dean.

<p align="center"><a href="https://groundworkrobotics.org"><sub>A GROUNDWORK ROBOTICS PROJECT</sub></a></p>
