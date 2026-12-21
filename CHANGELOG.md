# Changelog

What changed in each version of OpenArena: the desktop app, the core, the operator UI, and the screens share one version number. Each version is a beta for in-house testing.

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
