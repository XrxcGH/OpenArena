# OpenArena

OpenArena, a Groundwork Robotics project.

**Event production for robotics events:** scoring, match timing, rankings, and audience displays. FTC first, with FRC and more to follow.

> **BETA, for in-house testing only.** OpenArena is not ready for public events. Expect missing pieces, rough edges, and changes to saved data between betas. Windows only for now.

OpenArena runs on one laptop at the event. It keeps an append-only event log, serves audience screens and scorer tablets over the event network, and gives the desk one operator screen. It never needs the internet; it only uses it to look for updates of OpenArena itself.

## What works in this beta

- **Desktop app.** Starts the OpenArena core, restarts it if it stops (at most 3 times in 10 minutes), keeps the screen awake, and asks before it stops.
- **Event log.** Every change is validated, written, and flushed to disk before OpenArena confirms it. Only a stop, the end of a match, and an emergency act first and are saved right after. Sequence numbers survive restarts. A damaged log is never rewritten; OpenArena starts a new one that names the old one. State is rebuilt from the log, byte for byte.
- **LAN server.** Serves the front page, audience surfaces, the operator UI, and a live feed with resume. It answers only the routes it lists, binds to this computer until an operator picks a network, and loads nothing from the internet.
- **Domain model.** Events, teams, matches, alliances, score breakdowns, results, corrections, rankings, roles, and the match state machine, shared by every part of the app.
- **Programs as data.** Program profiles (FTC, FRC, table play, and a fictional test program) and season packs with validators. A fictional demo game is included.
- **Never-blank screens.** Every surface shows the last picture or a line that says why, and the emergency banner stays on every public screen and tablet until it is cleared.
- **Setup and the operator UI.** A first-run wizard (the admin code, whose event, program and field system mode, name and dates, network, and teams) with no defaults where a person must choose. Pages for the event, teams (CSV import that refuses unknown columns), schedule, roles and access, sources and health, settings, and About. The field system mode badge is always on screen, and Switch mode works only between matches, with the admin code and a reason.
- **One admin code.** Every device signs in with the same code, and the role it signs in as decides what it may do. Setup fills in 2027, and the operator keeps it or types another. OpenArena never locks anyone out for wrong codes, and tries are unlimited. It answers each wrong code a little late and checks only a few at a time, so on a network that others can join, a short code can be guessed: one computer can try all 10,000 four digit codes in about half an hour, or in about 15 minutes if it uses several network addresses. Use a longer code there, at least 8 characters and more than a common word with numbers. The desk shows how many wrong codes came in during the last 10 minutes, and the Ready check warns from 30 on.
- **Displays.** OpenArena serves the event network over HTTPS on the networks an admin picks, never on every network at once, and shows each address with a QR code. It makes its own local certificate; each device installs it about once a season, after checking the fingerprint on screen. The Displays page also has the host's switch for the software credit on the audience and pit screens (on by default).
- **All-in-one scoring.** Schedule generation with quality checks, the match timer and sounds, scorer pages, head referee review and commit, audited corrections, rankings with tiebreakers, result exports, and backup and restore, for events with no field system.
- **Referee crew, day plan, and alliance selection.** Tablets for referees, scorers, and the head referee, a planner for the whole event day with printed pages and new times when it runs late, and selection with roll call and a pick clock.
- **Second desk.** The desk can be open on another computer on the event network. It is off by default.
- **Simulate an event.** A whole made-up FRC or FTC event on every screen, started from the Events page of the desktop app and always marked SIMULATION.
- **Crowd screens.** Switches for what the screens show between matches, a page to run them, breaks with one press, and an autopilot, which is off by default.
- **Season packs.** FTC 2026-27 and FRC 2026.

Not in this beta:

- **Linked mode reads nothing yet.** There is no adapter for FTC Live, Cheesy Arena, or any other field system, so linked screens stay on standby for matches, schedule, and scores. The emergency banner and status cards still work. Official events run linked only.
- **Human player matches are only planned.** The day plan leaves time for them, but OpenArena does not run them yet. Fun matches with robots run, each kind off by default.
- **Multi-division events are not supported.** Each event has one set of teams, one schedule, one ranking list, and one playoff bracket.

Running an event? Read the [crew guide](docs/crew-guide.md).

## Robot control: experimental and unverified

OpenArena includes the rules for FTC robot control (one relay per robot, or a single team's Driver Station), with a fake Robot Controller for tests. **This feature is experimental and unverified.** It has not passed bench tests B0 to B16, and nothing in OpenArena claims it is safe.

- It is **off by default**.
- It cannot be turned on until an admin checks the acknowledgment that it is experimental and unverified and sets the Settings switch, with the admin code. While the admin code is still the default, 2027, or another code that is easy to guess, it cannot be turned on at all. Every start of OpenArena turns it off.
- Even then, OpenArena turns it on only for a Groundwork in-house event that has finished setup, in all-in-one mode, never at an official event, and only after the admin confirms that a named adult field lead with a current certificate is at the field.
- Starting a robot (a new match, INIT, or GO) needs the field lead's sign-in. Stop All, a per-robot disable, and the team STOP never need a sign-in.
- Every Driver Station STOP is passed on at once, never delayed or changed.

Do not rely on it to keep anyone safe. Keep a person at every robot's power switch.

## Install

Download the installer and `SHA256SUMS.txt` from the latest release. Releases are not signed yet, so Windows SmartScreen warns on first run. Check the file before you run it:

```powershell
Get-FileHash .\OpenArena-*-win-x64.exe -Algorithm SHA256
```

The hash must match the line in `SHA256SUMS.txt`.

**Coming from beta 11 or older?** Those versions cannot update themselves. Install the next version once by hand, as above. After that, OpenArena updates itself.

## Updates

OpenArena asks GitHub for a new release a little after it starts and every 6 hours after that. With no internet nothing happens, and it asks again later. It sends nothing about you, the event, or the computer.

- **Loading.** A new version loads in the background, and never while a match is loaded or running.
- **Installing.** It installs by itself when you close OpenArena, or at a start with no event in progress. OpenArena then opens again. That takes about a minute, so leave the computer on. It needs the internet for a moment: OpenArena first asks GitHub whether that release is still there, so a bad one that was taken back never installs.
- **During an event** it waits. The open event is in progress from its published schedule, or from its first day, until its last day is over and the playoffs have a winner, or until a whole day has passed after its last day with every match posted. With matches left over, that takes a week. An event you closed for the night counts too, from its first day until a whole day after its last. So keep the dates of your events right. It also waits while a tablet is connected or a score is not posted yet. An admin can still press **Update now** on the Settings page, but never with a match loaded or running, or with the emergency banner up.
- **Your events stay as they are.** OpenArena backs up the open event before it closes for an update. It never installs an older version.
- **Who can change this.** The switches and **Update now** need the admin code.
- **Betas.** A beta follows betas and full releases. A full release follows full releases only, until you turn on **Also take betas**.
- **Turn it off.** Turn off **Update by itself** on the **Settings** page. OpenArena then asks GitHub only when you press **Check now**, and installs only when you press **Update now**.
- **When it did not work.** The old version opens and says so once, with a link to the release page. It does not try that version again by itself. Install it by hand from there. When an update has to wait for another reason, such as no internet or a full disk, the **Updates** card says so.
- **When OpenArena is gone.** The installer removes the old version before it puts the new one in place. OpenArena checks for 1.5 GB of free disk space first, but a virus scanner can still stop the installer half way. Your events are safe in Documents. Run the installer in `%APPDATA%\OpenArena\updates`, or download it again from the [releases page](https://github.com/XrxcGH/OpenArena/releases).
- **Installed for all users of the computer?** Windows then asks for permission, so OpenArena updates only when you press **Update now**.

**Known limits.** Releases are not signed yet. OpenArena checks every download against two checksums from its GitHub release. That proves the file is the one on the release. It does not prove who put it there: a person who took over the GitHub account could publish a bad release, and OpenArena would install it. If you do not want that risk, turn off **Update by itself**. A program that already runs as you on the computer could also change the file in the moment between the last check and its start.

## Build from source

You need Node.js 22.

```sh
npm install
npm run typecheck
npm test
npm run build
npm run dist:win    # Windows installer and SHA256SUMS.txt in release/
```

`scripts/test-update.mjs` proves a real update from one build to another. It installs and removes OpenArena, so it runs on GitHub only (the **Update test** workflow). After each release, the **Published update test** workflow proves that the release before it updates itself to the new one from GitHub: start it by hand, or push to `published-update/<name>`. A copy run from source, or not put there by the installer, never updates itself. A release counts for updates only when its tag is `v` and the version, and it has both `OpenArena-<version>-win-x64.exe` and `SHA256SUMS.txt`.

`npm run dev` opens the app with live reload for the operator UI.

`npm run demo` runs a fictional FTC scrimmage in a fresh folder of its own: fictional teams, a published schedule, and the first matches already played, scored, and posted. It prints the address of the operator UI and an admin code for this run only. Run the next match from the desk, score it on the scorer and head referee pages, and watch the timer, display, and rankings follow. Demo mode never opens a real event or this computer's real admin code; set `OPENARENA_DEMO=1` to start the core in demo mode on its own.

`node scripts/make-icon.mjs` redraws the temporary beta icon; `npm run dist:win` runs it when the icon is missing. The admin code, sessions, network choices, and the local certificate are machine settings, kept in the app's user data folder (`OPENARENA_SETTINGS_DIR` when the core runs on its own), never in an event folder or an export.

## What is in this repository

| Folder | What it is |
|---|---|
| `apps/desktop` | The Electron app: starts and supervises the core, opens the operator UI. |
| `apps/core` | The OpenArena core: event log, state, snapshots, and the LAN server. |
| `apps/ui` | The operator UI (React and Vite), served by the core at `/app/`. |
| `packages/event-log` | The shared event-log envelope (draft, `schemaVersion` 0): types, validator, canonical JSON, and ids. |
| `packages/schemas` | Program profile and season pack types, validators, and the built-in data. |
| `packages/domain` | The shared domain model, the match state machine, scoring, robot-control rules, and the message catalog. |
| `packages/robocol` | Experimental FTC robot control (off by default, unverified until bench tests B0 to B16 pass): the link, Mode D, and a simulator. |
| `surfaces` | Web surfaces for screens and tablets: the front page, the audience display, the field timer, the pit display, the scorer, referee, and head referee pages, and the test card. |
| `scripts` | Dev, Windows packaging, and the name check run in CI. |

## Privacy

OpenArena shows team numbers and team names only, plus each team's pit location while the host has the pit list turned on. The pit list is off by default. OpenArena stores no student names, contacts, or photos, and no surface shows people.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution and [TRADEMARKS.md](TRADEMARKS.md) for the names the license does not cover. Contributions are welcome under the [DCO](CONTRIBUTING.md#sign-your-work-dco).

Maintained by Eric Dean.

<p align="center"><a href="https://groundworkrobotics.org"><img src="docs/assets/groundwork-mark.svg" width="28" height="28" alt="Groundwork Robotics"></a><br><sub>A GROUNDWORK ROBOTICS PROJECT</sub></p>
