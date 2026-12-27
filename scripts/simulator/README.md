# Event simulator

The simulator plays a whole made-up event, from the empty folder to the champion, so every screen can be seen in use. It starts a core of its own in a new folder and works through the core's own routes, as the crew would. It does not start while another event is open on this computer, and it never opens a folder that has anything in it. Every simulated event has SIMULATION in its name, and only test team numbers.

```
npm run simulate                                    FRC in real time
npm run simulate -- --program ftc --speed 4         FTC, the waiting 4 times as short
npm run simulate -- --speed skip --exit             no waiting, ends by itself (5 to 10 minutes)
npm run simulate -- --from selection                goes straight to alliance selection
npm run simulate -- --help                          every choice
```

In the installed app, **Simulate an event** on the Events page starts the same simulator, with no Node.js and no command. Its core and the simulator each run in a process of the app (`apps/desktop/src/simulation.ts` and `app.mjs` here), on free ports, and the control page opens in a window of its own. It starts only while no real event is open, ends when one opens, and deletes its folder when it ends. If Windows signs out or the app crashes, the folder stays until the next start in the app deletes it, once no process named in its note runs. A folder in doubt stays. The command keeps its folder. `apps/desktop/build.mjs` bundles `app.mjs`, the pages and the profiles, so nothing here may read another file of the source at run time.

The command prints two addresses. The control page shows where the event is, with the speed, Pause, Next step, Jump here, STOP SIMULATED MATCH and a link to every screen. The wall shows all screens in one window.

## What marks it, and what it never does

The simulator starts its core with `OPENARENA_SIMULATION=1`. Only that makes a core a simulation, never the name of an event. Such a core puts a yellow band on every page of its desk, a SIMULATION tag on its tablets and a SIMULATION line on its crowd screens, large over an emergency (`surfaces/shared/simulation.css`), and it refuses whatever leads out of its folder: the network, a second desk, backups and restores, other events, updates, and all robot control but the stops (`apps/core/src/simulation.ts`).

## The match clock

The core has one clock, the real one. At 1x and 4x a match takes its real time and the core ends it. With no waiting, or on a jump, the scores run faster and the desk ends the match early, so the screens show the first seconds of a match with scores of a whole one.

A jump goes forward only, and plays everything on the way. Start again to go back.

## Adding a part

- `programs.mjs` has the programs it plays, with their usual size.
- `run.mjs` puts the crew, the control page and its buttons together, for the command and for the app.
- `steps.mjs` is the day, one row for each step. A row names the route it needs. While the core does not have that route, the control page says NOT BUILT YET and the day goes on without it. A row that has a route but no `run` yet shows as TO DO.
- `incidents.mjs` is what goes wrong in the qualification matches, one row each.
- `screens.mjs` is the wall. A new folder in `surfaces` with an `index.html` shows up by itself.
- `match.mjs` is one match. A new step of every match, such as the referees' thumbs, goes there.
- `scores.mjs` has the usual size of each score. A value it does not know gets a small number.

Each screen has an address of its own, such as `score-red.localhost`, because all screens at one address would share one sign-in. Chrome, Edge and Firefox open such addresses without any setup. They work on this computer only.
