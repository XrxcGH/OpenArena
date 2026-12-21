# Changelog

What changed in each version of OpenArena: the desktop app, the core, the operator UI, and the screens share one version number. Each version is a beta for in-house testing.

## Unreleased

- **Pages**: fixes from the beta 2 screenshot audit. Every page centers its column, the status bar shows free disk in GB beside any other fault, and the restart notice names what changed. A network save that changed nothing says so and asks for no restart, and a saved network that is no longer on this computer still gets a row so it can be unchecked.
- **Colors**: Iris Ink is the default color theme, in dark and light mode, with a soft Iris glow behind the pages. Graphite, the old colors, is still there. Pick the theme and the mode in the new Appearance card in Settings or from the View menu. The choice is saved on this computer, and the title bar, startup screen, and screens' standby page follow it.
- **Events**: OpenArena keeps a list of events on this computer. A new Events home lists them, and the File menu has New event, Open event (Ctrl+O), Close event, and Recent events. Switching events presses Stop All, turns robot control off, makes a backup, ends the other sessions, and restarts the core in the other event. An existing events/default folder opens as before. A switch is refused while the emergency banner is up or a bench test is running. Development runs use openarena-data/events.
- **Robot control**: quitting or restarting OpenArena now turns robot control off. "Robot control stopped" after a restart shows only after a crash.
- **Practice matches**: start a practice match from the Matches page, the Event menu, or Ctrl+Shift+P. Pick up to 2 teams a side for FTC or 3 for FRC, or none, including teams not on the team list. A practice match starts without every scorer tablet, its final score says "Practice. Not an official result.", and it never changes rankings or exports. Keep it, discard it, or run it again with the same teams. Screens and tablets call it "Practice 3". With robot control on, "Stop the match" presses Stop All.
- **Field tools**: a new Field tools page. Match keys run the field from the keyboard (N loads the next match, Ctrl+Enter starts, Shift+A aborts with a confirm, ? opens the key help), and refuse to start or abort while robot control is on. A gamepad can load the next match and start it with a 1 s hold; it never carries Stop All. The desktop app can arm an extra Stop All key, F13 to F24 only, that works with OpenArena behind other windows.
- **Join codes**: a new Join codes page shows QR codes for the screens, station screens, and tablets, prints 3 a row, and shows them one at a time with the arrow keys. No code or session is ever in an address.
- **Stop All**: Stop All stays on screen on the first-run wizard, the Events home, the connecting and "core unreachable" screens, and above every dialog.
- **Robot status**: the Robot control page shows the hub: link state, ping, packets, SDK and Robocol versions, battery, the OpMode list, the running OpMode, and its telemetry lines. Display only. OpenArena never asks the hub for its About info, because the reply carries the hub Wi-Fi password. The recent robot log reads as sentences.
- **Bench tests**: robot control Mode D now has two choices in Settings: bench tests on one Groundwork hub, and practice matches with a bench-passed hub. The new Bench tests view runs B0 to B7 with the 7 bench rules, records each result, and writes a Markdown report. Practice matches on a real hub stay locked until that hub passes every bench test, on the same hub, Wi-Fi, SDK, and OpenArena build. Stop All, Disable, team STOP, and Stop test always work and never ask to confirm. tools/bench-opmodes has the OnBot Java OpModes. FTC robot control stays experimental and unverified.
- **FRC**: the first-run wizard offers FRC events on two packs, REBUILT (ranked by ranking points, 3 teams a side) and an alliance score pack (plain score order). FRC robot control is not offered: OpenArena never enables, disables, or connects to an FRC robot or Driver Station, the Robot control page says so, and the event bar's button is "Stop match", which stops the clock only.
- **Robot control**: the match card's key defaults to the practice match loaded on the field. Robot control is still not linked to the practice clock.

## 0.1.0-beta.2

Released 2026-12-20.

- **Icon**: OpenArena has its own icon, "Field corners": four corner brackets around an Iris center square. It is the app and installer icon, the installer header, the tile on the About page, and the browser tab icon for the operator UI and every screen.
- **Installer**: the sidebar shows the OpenArena mark and name, centered, with "Groundwork Robotics" at the bottom. The header shows the new icon.
- **Startup screen**: while OpenArena starts or restarts, the window shows the OpenArena mark with its corner brackets easing in and out, and the line "OpenArena by Groundwork Robotics" centered at the bottom. On a start failure, or once the core stops restarting, the same screen shows with the brackets still, because nothing is in progress. With reduced motion turned on in Windows, the brackets stay still. The Groundwork mark and the caps endorsement line are no longer on these screens, and the desktop app's starting, restarting, and start failure pages use the brand fonts.
- **Pages**: every page section uses one card layout with an Iris Deep head. Tables sit in a rounded box inside the card, and an empty table shows a short empty state in its place.
- **Event bar**: the mode shows as one word (Linked or All-in-one, with the full sentence on hover), the field link shows only in linked mode, the time of day is no longer bold like the match clock, and the event name and key are off the event bar (the title bar and status bar already carry them).
- **Event bar**: Stop All is always on the bar, at the far right, not only while robot control is on.
- **Status bar**: the disk shows once, in the fault chip while it is low and as a plain item otherwise. "Restart needed" no longer shows during the first-run wizard.
- **Pages**: fixes from the screen audit on Overview, Event, Teams, Schedule, Matches, Results, Reports, Displays, Sources, Roles, Settings, Robot control, and About. Admin sign-in sits inside the card it guards, error lists are callouts, addresses wrap only between their parts, and long folder paths keep the last folder in view with a button that copies the whole path.
- **First-run wizard**: the time zone field stays empty until a zone is picked, and its button names this computer's zone. The network step saves with **Save and continue**.
- **Robot control**: the message about the experimental switch is shorter ("The experimental switch in Settings is off. An admin turns it on there first."). With no robot connected, the empty state says "Robot control is off" when the setting is off and "Robot control stopped" when the setting is on but robot control stopped at a restart, with a button to go to Settings.
- **README**: opens with "OpenArena, a Groundwork Robotics project".

## 0.1.0-beta.1

Released 2026-12-20.

- First in-house beta: the desktop app and its Windows installer, the event log, the LAN server for the operator UI and the audience, field, pit, and scorer screens, the first-run wizard, the operator pages, all-in-one scoring, the 2026-27 FTC season pack, and experimental, unverified robot control, off by default.
