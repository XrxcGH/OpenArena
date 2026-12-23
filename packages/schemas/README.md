# @openarena/schemas

Program profiles and season packs: the data that tells OpenArena how a program plays and how a season's game is timed, scored, and ranked. Programs are data, never code branches, and game rules live only in packs.

## Built-in data

| File | What it is |
|---|---|
| `data/profiles/ftc.json` | FIRST Tech Challenge: 2 teams per alliance, red and blue. Default pack: `ftc-2026-27-biobuzz`. |
| `data/profiles/frc.json` | FIRST Robotics Competition: 3 teams per alliance. Robot control is not offered. Default pack: `frc-2026-rebuilt`. |
| `data/profiles/table-play.json` | Generic table play, one team per table. No pack yet. |
| `data/profiles/fictional.json` | A made-up program that proves a new program needs only a profile and a pack. Default pack: `fictional-demo`. |
| `data/packs/ftc-2026-27-biobuzz.json` | FTC 2026-27, BIOBUZZ, read from the Competition Manual at Team Update 14. |
| `data/packs/fictional-demo.json` | Orbit Orchard, a fictional game for the fictional program. |
| `data/packs/demo-fictional-ftc.json` | Gear Garden, a fictional game shaped like FTC, for demos and tests. |
| `data/packs/frc-2026-rebuilt.json` | FRC 2026, REBUILT, read from the 2026 Game Manual (HTML edition). Unconfirmed readings are in its openItems. |
| `data/packs/frc-2026-alliance-score.json` | REBUILT timing with one alliance score entry per side, ranked in plain score order by average alliance score, not by FRC ranking points. For any FRC game OpenArena does not model yet. |

## What a pack holds

- `periods`: each with a unique id, start and end in seconds from match start, and the robot phase (`auto`, `teleop`, or `null` when robots must be still). `scoreLabel` names the points filed under a period when they cover more than that period, such as all of TELEOP.
- `clockAxis`: whether the displayed clock counts down or up, and which periods it skips. `playSeconds` must equal the periods it counts.
- `sounds`: one cue per boundary, with the sound described in words. No sound files ship yet.
- `scoringSchema`: the fields scorers enter (per robot, per side, or per shared field element), the points per unit, who the points go to, and named aggregates that ranking points and tiebreakers read.
- `ranking`: ranking point rules (with thresholds per event tier; `null` means not published yet) and the ordered tiebreakers.
- `cardRules`, `schedule`, `alliances`, and `playoffFormats`, each with rule references.
- `openItems`: readings of the rules that no official ruling has confirmed yet, shown to an admin before an event.
- `digest`: SHA-256 of the pack's canonical JSON without this member.

Rule text is written in Groundwork's own words with rule numbers, never copied from a manual.

## Adding or editing a pack

1. Write the pack from published game material only. Nothing is guessed before a game is published.
2. Add the file name to `BUILTIN_PACK_FILES` in `src/index.ts`, and to the core's loader in `apps/core/src/packs.ts`.
3. Run `npm run packs:digest` from the repository root to recompute every digest.
4. Run `npm test`. The pack must validate against its program profile, and the conformance tests in `packages/domain/test/season-packs.test.ts` should gain a hand-written scorer for the new game.
5. Run `npm run golden:update` if the program's golden log should change, and review the diff.

`npm run check:data` checks every pack and golden log with the compiled packages, as another app reading them would.
