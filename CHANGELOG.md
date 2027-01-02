# Changelog

What changed in each version of OpenArena: the desktop app, the core, the operator UI, and the screens share one version number. Each version is a beta for in-house testing.

## 0.1.0-beta.19

Released 2027-01-02. Tablets say when the desk's disk does not save, and one robot too many no longer holds back a scorer's other counts.

**Not tested**: on real tablets, on real robots, or at a real event. Repeat the bench tests before you use robot control with this version.

**Before you update**

- **Beta 12 to 18 can install this version by themselves**, when you close them or start them with no event in progress. Beta 11.1 and older cannot: install it by hand, once.
- **Load every open screen, desk page, and tablet again** once after the update.

**What changed**

- **When the desk's disk is full or has a fault**, the tablets of the scorers and the referees say so. Before, a scorer's tablet could say that the link was missing. Every count stays on the tablet and goes out by itself when the desk can save again.
- **One robot too many**, with a crew: when more robots of an alliance are marked than the season allows, such as three AUTO climbs in FRC 2026, the entry is saved. The score waits until the head referee decides. Before, the whole entry was refused, with every other count in it. The scorer's list also turns off one YES too many and says why.
- **The Crew page** names each value that nobody scores.
- **The bar of a ranking point** on the audience screen is full only when the ranking point was earned.
- **The scorer's list** shows the name of its station as the crew has it.
- **The Playoffs page, the Day plan, and the Ready check** no longer send you to a season setting that does not exist.
- **A new season now goes in as one file**, with its words, foul rules, and robot limits. The FRC 2027 game is not in this version. It comes after its manual is out.

## 0.1.0-beta.18

Released 2027-01-02. An emergency also stops a robot that OpenArena drives, and one dead backup drive no longer blocks a new one.

**Not tested**: on real robots, with a real dead drive, or at a real event. Repeat the bench tests before you use robot control with this version.

**Before you update**

- **Beta 12 to 17 can install this version by themselves**, when you close them or start them with no event in progress. Beta 11.1 and older cannot: install it by hand, once.
- **Load every open screen, desk page, and tablet again** once after the update.

**What changed**

- **An emergency stops a robot that OpenArena drives**, in AUTO, in TeleOp, and before the start. Before, AUTO ran to its end, and a TeleOp that ran went on. Clearing the banner starts nothing. Load a new match on the robot page first. If nothing was started on the robot yet, press **Robot is on the field** again instead. The match and its clock go on, and every other robot is stopped by its own drive team or with **Stop All**. This has not been tried on a real robot.
- **One dead backup drive** no longer blocks another one. Before, it could count as two dead drives, and OpenArena then took no new backup folder until you unplugged it.
- **A pit screen that is opened after a match was stopped** says STOPPED. Before, it showed a sign with no word.
- **One long pit number** no longer makes the other pit numbers in its column small.
- **The robot page** says the period, the OpMode, and why a robot is stopped in plain words.
- **The restore** says one thing at a time. Before, it could say that the restore was ready while the emergency banner held it.

## 0.1.0-beta.17

Released 2027-01-01. Stops also reach the robot that OpenArena drives, scorer tablets keep every count, and emergencies show on every page.

**Who needs this update**

- **You use the experimental robot control.** STOP MATCH, Abort, and End early did not stop a robot that OpenArena drives.
- **You score on tablets.** A tablet could lose the counts from the first seconds of a match, or show an old count in a replay.
- **You back up to a USB stick or a network drive.** A drive that did not answer could hold up the whole desk, also Stop All.
- **Your head referee gives cards.** A rule typed for a card could be read by any device on the event network.

**Not tested**: on real robots, with a real dead drive, or at a real event. Nobody has looked at the new rows on the robot page and the restore page in a browser yet. Repeat the bench tests before you use robot control with this version.

**Before you update**

- **Beta 12 to 16 can install this version by themselves**, when you close them or start them with no event in progress. Beta 11.1 and older cannot: install it by hand, once.
- **Load every open screen, desk page, and tablet again** once after the update.
- **Do not go back to beta 16 in the middle of an event.** The faults above come back with it.

**What changed**

- **STOP MATCH, Abort, and End early also stop the robot that OpenArena drives.** Before, only Stop All did. Unloading a match stops it too. Every other robot is stopped by its own drive team, and the desk now says so at each stop.
- **A backup drive that is slow or does not answer** no longer holds up Stop All, emergencies, or saving scores. The page says that the drive does not answer, and you can choose a folder on another drive. A drive that is only busy is no longer called silent.
- **A robot that lost its link for 2 seconds** does not start again by itself. Load its match again on the robot page. The same when this computer moves to the Wi-Fi of another hub. One failed look at the Wi-Fi does not cancel TeleOp.
- **With two fields**, choose the robot's own match on the robot page. Then a stop on the other field leaves the robot alone. Until you choose, a stop on any field stops it.
- **A start goes to the robot for 1 second only.** Before, it was 2. If the link drops right then, the robot does not start, instead of starting late.
- **An emergency ends a bench test** at once.
- **The Matches page stays on its field** while a match is there. With two fields, it could change by itself.
- **A match that waits for its replay** counts as the next one.
- **Turn robot control off before you switch to linked mode.** OpenArena refuses the switch until then.
- **Scorer tablets keep every count** when a match starts, stops, or is played again. Before, a tablet could lose the counts from the first seconds, or show an old count in a replay.
- **A score that changed after the head referee looked at it** is not saved unseen. OpenArena asks to check it again. The same for a team that is marked as a no-show after the head referee submitted.
- **An emptied box in a correction** is never saved as 0. The page asks for a whole number.
- **A card counts only for the alliance that got it**, also when a correction changes who plays the match. The head referee tablet says when a card does not count.
- **A prepared restore runs only from Restart now and restore.** After any other close or restart, it waits. The button waits while OpenArena compares the backup with the open event. If it cannot compare them, the page says so.
- **"Backup written" means that the files are on the drive**, so you can pull the USB stick out.
- **A damaged settings file** is kept under another name, and OpenArena says so and what to check.
- **The venue screens show what the season ranks by**, under its name, also in a season without ranking points.
- **With two fields**, the front page and the Overview have a display and a timer link for each field.
- **An FRC backup team** can come in only after the first playoff match of its alliance has started.
- **Emergency messages** also show on the front page and the test card.
- **A very late day** no longer shows two blocks at the same time in the day plan.
- **End early sounds on the field timer.** It plays the end tone, and the desk is reminded to tell the drive teams. A timer that lost its link stays quiet.
- **An emergency stops the alliance selection clock** and its tones, also while an invited team has not answered. A person starts it again.
- **A rule that the head referee types for a card stays private.** Any device on the event network could read it, without a sign-in. No crowd screen showed it. A rule picked from the list is still public.
- **Questions before steps that cannot be undone**: publishing the bracket, and starting with the full crew. Day plan also asks before it publishes start times that have passed.
- **New times after a late day** no longer count as late again at once.
- **A team that withdrew stays withdrawn** when it is named as a replacement in a match it was in already.
- **At an event with a crew**, the plain scorer codes are gone, and the ready check has a **Go to Crew** button.
- **The reason you type for a change of mode** stays off the public feed.
- **Smaller fixes**: the hold question on Matches is easy to read, a scorer tablet marked lost no longer counts as done, **Sources** counts screens and tablets apart, and the crew guide says what each stop button stops. A fun match the desk ended says **Ended**, not **Scoring**, in the top and bottom bars. Words that were tiny, cut off, or under a button are whole on the **Crowd** page, the head referee tablet, and a scorer's phone.

## 0.1.0-beta.16

Released 2026-12-31. Safer robot control, the Stop All button on a busy network, and many small fixes.

**Who needs this update**

- **You use the experimental robot control.** HOLD EVENT did not stop a robot from starting in a new match. A bench test could start just after Stop All, when the disk was slow. A bench test on the simulator could be saved as a pass for the real Control Hub.
- **Playoffs with referee tablets.** When both alliances got a red card and the match was replayed, the wrong alliance could go on, unless the head referee changed it.
- **Your event network has devices you do not know.** One of them could delay Stop All by about 5 seconds without signing in.
- **You restore a backup, or OpenArena starts again while the event log cannot be written, with an emergency banner up.** The restore removed the banner. The start again turned GO TO SHELTER with its place into SHELTER IN PLACE.

**Not tested**: on real robots, or at a real event. Repeat the bench tests before you use robot control with this version.

**Before you update**

- **Beta 12 to 15 can install this version by themselves**, when you close them or start them with no event in progress. Beta 11.1 and older cannot: install it by hand.
- **Load every open screen, desk page, and tablet again** once after the update.
- **Do not go back to beta 15 in the middle of an event.** The faults above come back with it.

**What changed**

- **Restore during an emergency**: OpenArena refuses to prepare or run a restore while an emergency banner is up. Clear the banner first.
- **An emergency during a robot match**: AUTO runs to its end, and TeleOp does not start. A TeleOp that already runs goes on, so press Stop All to stop robots.
- **Join links for the crew** end with a new admin code, and a used link ends when its tablet signs out. Links from before this update no longer work: make new ones.
- **A settings file that cannot be read** stops the start and says so. OpenArena no longer goes on with empty settings.
- **Discarded practice and fun matches**: a ceremony, a HOLD SCREENS, or a best of the day that such a match ended does not come back once the match is discarded.
- **Fun matches**: the pit screen says NOT NOW when one is canceled. None is offered before its robots play a match that counts. The referee tablets show no cards for one.
- **Two fields without a referee crew**: a scorer tablet shows every open match to choose from.
- **Two fields with a referee crew**: the pages with places name the field.
- **Breaks on the screens**: the times of the next matches keep clear of lunch and breaks in the day plan, and stay as far apart as planned after one. The desk says the same times, to the minute.
- **Day plan with a tight schedule**: when matches were published closer together than the plan's own time for a match, a day that ran on time was called late. The plan now keeps to the published times.
- **Pit screen on an upright screen**: nothing is cut off, also with long titles.
- **Public screens load again by themselves after an update**, between matches and never during an emergency. This starts with the next update: after this one, load every open screen again by hand once. A field timer in a browser may need one tap for its sound each time it loads again. Pages at the desk and on tablets do not load by themselves: load those again by hand.
- **Autopilot**: the strip at the desk stays through one missed answer.
- **Alliances on screens**: the captain comes first. An alliance that is out no longer gets a backup team.
- **FEATURES on the CROWD page**: a press on ON, MATCHES, FUN MATCHES, and the other lists always counts. Some were lost.
- **Abort at the desk** asks for no sign-in, as the key for it never did. What happens to the stopped match is still up to the head referee or an Official.
- **Names with accents in a team list from Excel** come in right, also from a plain CSV file. A second desk is named where the desk says which computer shows what.
- **A result that stays until the next match** is now said so at the desk. It said 0:30 whatever the setting was.
- **Automatic updates off**: the update card no longer says that an update installs by itself.

## 0.1.0-beta.15

Released 2026-12-30. No lockouts for wrong codes, and fun matches with robots.

**Before you update**

- **Beta 12, 13, and 14 can install this version by themselves**, when you close them or start them with no event in progress. Beta 11.1 and older cannot: install it by hand.
- **Do not go back to beta 14 in the middle of an event.** It does not know the new fun matches.

**What changed**

- **OpenArena never locks anyone out for wrong codes**: tries are unlimited, for the admin code and the head referee PIN, and the Locked-out devices list is gone. This also means that nothing stops a person or a program that keeps guessing. On a network that others can join, use a longer code.
- **Wrong codes at the desk**: Roles and access says how many came in during the last 10 minutes, and from how many addresses. From 30 on, the Ready check says that someone may be guessing.
- **Fun matches with robots**: mentors, new drivers, alumni, or volunteers drive the robots of teams that lend them. There are also swapped seats and lucky draw alliances. Turn on each kind on the CROWD page, and load one at the desk. It starts only after the desk said yes for each team and saw the team's own driver beside each robot. It never counts, every screen says so, and it keeps clear of the next match and the alliance selection. Each kind is off until you turn it on.
- **The autopilot and robots**: a robot that runs outside a match now also keeps the autopilot from using time that Stop All may need.

## 0.1.0-beta.14

Released 2026-12-30. The screens for the crowd: switches for what they show, one page to run them, and an autopilot that can do it for you.

**Before you update**

- **Beta 12 and 13 can install this version by themselves**, when you close them or start them with no event in progress. Beta 11.1 and older cannot: install it by hand.
- **Do not go back to beta 13 in the middle of an event.** After you started a break with one press, the day plan can no longer be saved there.

**New for the crowd**

- **CROWD**: a new page at the desk. SCREENS NOW says what each screen shows. SHOW NOW puts something on the main screen, SHOW MATCH the loaded match, and BACK TO NORMAL ends it. FIND A SCREEN shows each screen its own name, and you can name them and put them in a group: main, pit, or lobby.
- **Switches**: turn each feature on or off, or all of them at once. Up next, scrolling rankings, every team's next match, a break countdown, thank-you slides, and Best of the day with the highest score and the biggest climb. A new event starts with the ones that fit its kind. An event from before stays as it was.
- **Autopilot**: chooses what fits the moment, such as between matches, at lunch, on a late day, or before alliance selection. It is **off** until you turn it on. A strip on every desk page says what is on the main screen and what comes next, with SKIP, PIN, PAUSE SCREENS, and HOLD SCREENS. It never covers a match, a result, or an emergency, and it waits after an emergency until you press RESUME. If it fails, the screens turn by themselves as before.
- **Ceremonies**: START CEREMONY keeps a still page with the name of the event on the main screen until you end it, show a match, or start one.
- **One order for the main screen**: a match, its result, a break, and a delay each have their place, also with two fields. A result stays up for its full time. A delay stays in view under whatever else is on.
- **Breaks with one press**: start one from the CROWD page, make it longer, or end it. It also ends when a match starts.
- **Shelter with a place**: type where people go in a storm, and the screens say GO TO SHELTER with that place. The desk asks whether it is a storm or something else.

**What changed**

- **A screen that stayed on "Connecting to OpenArena"**: the browser can stop opening live links after a page was left while it connected. Screens and tablets now read the event every few seconds then, and say that the link is lost. Close the browser and open it again to get the live link back.
- **A tablet opened again during a match keeps its count**: when it did not know yet which match was running, the first tap could replace the saved count, and count as AUTO. It now says that the count is kept, and takes taps only once it knows the match.
- **Pit screen with two fields**: a late match on one field no longer moves the times of the matches on the other field.
- **Late second taps on a tablet**: for one second after a box closes, a button that sends, such as READY or SUBMIT, takes no press where the box was. A second tap on UNDO takes back only one foul. Counting is never held back.
- **Larger tablet buttons**: at least 44 pixels high, also on an upright tablet.
- **Two matches at once**: the stop button says "Stop 2 matches" when it stops both.
- **Signing in, signing out one device, and clearing locked-out devices** say when OpenArena refused or did not answer.
- **A keyboard on a tablet** stays on READY, DONE, SAVE, and SUBMIT too when the page is drawn again.

## 0.1.0-beta.13

Released 2026-12-28. Watch a whole made-up event on every screen before your real one, and small fixes at the desk and on the tablets.

**Before you update**

- **Beta 12 can install this version by itself**, when you close it or start it with no event in progress. Beta 11.1 and older cannot: install it by hand.
- **Repeat the bench tests** before you use robot control with this version. How a start reaches the robot changed.

**What changed**

- **Simulate an event**: a new button on the Events page of the desktop app plays a whole made-up event, from the empty folder to the champion, so you can see every screen in use. Choose FRC or FTC and the speed. It runs in its own windows, on a core of its own, with SIMULATION in yellow on every page of its desk, every tablet, and every crowd screen. The crowd screens show it in large letters over an emergency. Result files you save from it say SIMULATION too. A step that fails is tried again and goes on where it was. It does not start while a real event is open, it ends when one opens, and it is deleted when it ends, or at the next start after a crash. It opens no network, writes no backup, opens no other event, and never talks to a robot. Stop All and Emergency on a simulation window act on the simulation only. Those on the OpenArena window and the Stop All key always go to the real system.
- **No answer at the desk**: when OpenArena does not answer a press, the button comes back after about 10 seconds. It takes 15 for a press that also writes a backup, and 65 for one with a PIN or a code, which can wait for its turn. The desk says that it is not known whether it worked and to look first. It never sends the press again by itself, except Stop All, which keeps trying. Slow work, such as making a schedule or a backup, still takes the time it needs.
- **Robot control with no answer**: a press on the robot page gives up after about 10 seconds and says that it is not known whether it worked. A stop says so after 4 seconds, and stays on its way. A press that got stuck and arrives more than 5 seconds late starts no robot.
- **An emergency message of your own** shows in full on referee and scorer tablets. A long one was cut off at the edge. On a phone, every emergency message now shows in full too.
- **All fouls on an upright tablet**: CLOSE no longer lies over MINOR, MAJOR and CARD, so a late second tap enters no foul.
- **A tablet whose page fails while it loads** tries again after 3, 10, 30 and then every 60 seconds, and no longer every 3 seconds for ever. A page that only did not arrive still comes back quickly. A page whose files get no answer at all, such as while the Wi-Fi moves, no longer stays on "Connecting to OpenArena": it loads again after 20 seconds with nothing new.
- **A keyboard on a referee or scorer tablet** stays on the foul, card, team, climb, tab and choice buttons when the page is drawn again, as it already did on counters. It never moves to a button that does something else.

## 0.1.0-beta.12

Released 2026-12-27. A large release: a day plan, tablets for the referee crew, alliance selection step by step, new screens, a second desk, and updates that install by themselves.

**Before you update**

- **Install this version by hand, once.** Beta 11.1 and older cannot update themselves. From this version on, OpenArena looks for new releases on GitHub, loads them in the background, and installs them when you close it or at a start with no event in progress. An update waits while an event is on, a tablet is connected, or a saved match is not posted. It never installs with a match loaded or running. **Settings** shows what it does and can turn it off.
- **Keep the dates of your events right.** OpenArena uses them to know when an event is on, also when the event is closed for the night.
- **One admin code for every device.** It stays as it is when you update. Coming from beta 6 or older, the codes for single roles stop working. Change the code if it is still 2027 and others can join your network. The second desk and robot control need one of at least 8 characters that is hard to guess.
- **Repeat the bench tests.** The robot code changed, so earlier passes no longer count. Test every HUB and robot connection again before you use robot control with it.
- **A tablet that the desk frees on the Crew page** needs a new join code or the admin code before it gets a place again.
- **Do not open a beta 12 event in an older version.** That was not tested.
- **Run a practice match at your own field first**, with every tablet and screen, and try the Stop All key.

**Plan the event**

- **Day plan**: a new page. Answer six questions, and OpenArena plans the whole event with the most qualification matches that fit, around lunch, breaks, alliance selection, playoffs, and awards. Move, add, or remove any block, and the page says what it costs.
- **Late day**: the desk sees how late it is and when the day ends, and can publish new times in one step. No qualification match is dropped and lunch keeps its length. Fun matches go first, then breaks and awards get shorter, then the day ends later.
- **Print** the match schedule, the day plan, the playoff schedule, and the award order.
- **Event page**: every setting stands beside its official value. An event can set its own match times, points, ranking bonus goals, rests, playoff breaks, and alliance size. Points lock when the first qualification match is loaded. **Fix a mistake** can still change them until the first result is saved, with the admin code, a reason, and the head referee's yes.
- **Fields**: add, rename, and remove fields on the Event page until the schedule is published. After that, the fields and the season are locked.
- **Safer publishing**: a schedule cannot be published while a listed team is missing from it. OpenArena asks first when a draft differs from the Event page or has times that have passed.
- **Team import**: a file changes only the columns it has, so pits and notes stay. Semicolon and tab files work. A file with no teams is refused and no longer empties the list. A line where a comma may have cut a team name in two is refused with the reason. FRC team numbers above 25599 are refused.

**Run matches**

- **Matches is one board**: the score, the clock, who has counted, what is missing, and who everybody waits for. One press can post a result and load the next match.
- **Stop is saved after it acts**: Stop All and Stop match work at once, also when the disk hangs. The desk says so while a stop is not saved yet. Everything else is confirmed only once it is on the disk.
- **A start sent after a Stop All is refused**, also when it was only late on its way. So is one from before an emergency, a stopped match, a hold, or a restart. The desk says why; start again if the field is clear. A script sends the `stops` value of `/api/state` with its start. Without it, a match start is refused when a Stop All or an emergency came after the match was loaded, until the match is loaded again.
- **Emergency** stays on the desk while OpenArena does not answer. It keeps sending the banner, says to tell people by voice until it is confirmed, and can take it back. A banner that is up can be changed in one step.
- **Stop match needs no sign-in**, and the page shows who stopped the match. Where OpenArena does not control the robots, it says that drive teams must stop them.
- **Hold event** stops new loads and starts until the hold ends. A match that runs goes on.
- **Double taps**: a quick second tap no longer answers the question that the first tap opened, at the desk and on the tablets. Stop and Emergency always work.

**Referee crew and tablets**

- **Crew page**: set the size of the crew, the head referee PIN, and who stands where, and let tablets join with a QR code. An event with no crew set up scores as before.
- **Referee tablet**: fouls by team, climbs, your place now and next, and **READY** or **TALK FIRST** after the match. FRC referees move around the field every few matches. The head referee sets how often and in which direction.
- **Head referee tablet**: every foul in one list, warnings and yellow and red cards, STOP MATCH, and **SUBMIT TO DESK**. A second yellow is red, and a red card in the playoffs counts for the whole alliance. The desk reads a card aloud before it posts the result.
- **Head referee at the desk**: an event with no tablet for the head referee reviews and submits at the desk. The head referee types the PIN for each card. If their tablet is gone after a match, press **Review at the desk** on Matches.
- **Correct a score**: at an event with a crew, the form on Results and rankings also asks for the head referee PIN.
- **Scorer tablet**: big buttons, the match clock, and which HUB is on in FRC. An FRC event can have 1 or 2 scorers for each alliance, and OpenArena shows where two differ.
- **Lost Wi-Fi**: fouls and cards stay on the tablet and are sent when the link is back.
- **EMERGENCY on referee and scorer tablets** calls the desk with a sound. It does not stop the match.

**Alliance selection and playoffs**

- **Roll call**: selection starts only when every team is here or marked as left. Missing teams can be called on the screens.
- **Step by step**: the desk runs each invitation with a pick clock, skips, and undo. A skipped alliance is asked again after the next pick.
- **Alliances of 4**: the desk sets who sits out before each match. All 4 teams carry the cards and the result.
- **Playoffs with 3, 5, 6, and 7 alliances** work. The higher seeds get the byes.
- **Backups and lineups**: a playoff match that was started keeps its teams and stays a replay, however often it is loaded.

**Results**

- **Count the ranking again**: if a ranking bonus or the event level was wrong, OpenArena can count all qualification matches again with the official number. The page first shows every rank that changes. Scores and winners stay.
- **Two people decide**: a recount, and saying that damaged results are lost, need a yes from the event lead and from the head referee. A yes to a recount no longer counts when a score is corrected or other teams would change rank. After the head referee PIN is replaced, that device cannot give the head referee's yes for 30 minutes.

**Screens**

- **New look** for the audience display, the pit screen, and the field timer, with big scores and side colors. A posted result shows where the points came from and how close each side came to each ranking point.
- **Over video**: add `?over=video` to the address of the audience display for a strip at the bottom of a camera picture.
- **Lost link**: an audience display or field timer that loses its link during a match shows dashes and SCREEN OFFLINE, not a clock that could be wrong.
- **A screen or tablet that could not load all its files**, such as while the network changed, now loads again by itself. Before, it could stay on Connecting to OpenArena.
- **Counting with a keyboard**: Enter now counts every time on the scorer tablet. Before, the page could take the keyboard off the button after a count, and the next Enter did nothing. Fingers and the mouse always counted.
- **Late day**: the screens say ABOUT with the expected time, and the pit screen also shows the time that was given.

**Second desk**

- **Open the desk on another computer** on the event network. Turn it on under **Displays**. It is off at first, and each second desk signs in with the admin code. Networks, codes, restores, other events, updates, and starting robots stay on the OpenArena computer.
- **Stop All and Emergency** work there too, and for 10 minutes after its sign-in ends.
- **Two desks at once**: when another desk changed the same thing meanwhile, OpenArena says so and does not overwrite it. Clocks at the desk follow the OpenArena computer.

**Known limits**

- **The second desk was not tested with two real computers.**
- **The updater was not tested** with a real download from GitHub, a virus scanner, a full disk, or an install for all users. If OpenArena is gone after an update, run the installer again. Your events are safe in Documents.
- **Whoever knows the admin code and the head referee PIN can give both yeses** at the desk. Give the PIN to the head referee only.
- **The day plan leaves time for mentor and human player matches**, but OpenArena does not run them yet.
- **A very late day** can still show two blocks at the same time in the plan, when alliance selection starts the next morning during the opening.
- **Red and blue** can be two matches apart for a team when you type the number of matches yourself.
- **The new tablet pages were tested in a browser only**, not on real tablets or phones. This version was not tested with a real robot.
- **A committed match cannot be replayed**, and a playoff match that was played with the wrong alliances cannot be undone.
- **The front page and the test card do not show emergencies**, so do not leave a public screen on one of those.
- **OpenArena does not check its core, desk pages, or screens at start.** Install only the file from the release page, and compare its SHA-256. Updates are checked by themselves.
- **The event simulator** is only in the source code (`npm run simulate`), not in the installed app.

## 0.1.0-beta.11.1

Released 2026-12-23. A small fix release. **Do not use beta 11 at an event; use this version.**

- **Correct a committed score**: answering the question before a correction no longer empties the desk window. In beta 11 it took every page away, with **Stop All** and **Emergency**, while the match and the screens went on.
- **Stop All stays when something fails**: if a page stops working, only that page says so, and it can be opened again. The event bar with Stop All and Emergency stays. If the whole window fails, it still has Stop All and a button to load the window again.
- **Score what was played**: the audience, pit, and timer screens now follow at once when a stopped match goes on to scoring. Before, they could go on showing it as stopped. A corrected team name also reaches them at once when the pit list is off.
- **Stop All in FTC** now says that drivers stop their own robots at their Driver Stations when no robot is connected to OpenArena.

**Known limits**

- **A slow disk can delay a Stop All, and can even lose it.** Beta 11 said that a press only waits. That was wrong: when the disk needs more than a second for each save, OpenArena can restart its core while the press waits, and then the match runs on. Do not copy large files, install updates, or change setup on the event computer during matches. After a Stop All, look that the match has stopped, and keep a person ready to stop the robots by hand. The next version saves in the background, so a stop does not wait.
- **Tap once on a button that asks a question.** On the head referee page, a double tap on Commit score also answers the question.
- The known limits of beta 11 and beta 10 still apply.

## 0.1.0-beta.11

Released 2026-12-23.

**Before you update**

- **Exports made with an older version still hold pit locks.** The "Everything" export (bundle.json) could say which teams were locked to a pit, and the reason. If you shared such a file, make a new one with this version and replace it.
- **Coming from beta 9 or older?** Read the notes of beta 10 too, and try the Stop All key once at your own field with a practice match.

**Results and scoring**

- **Corrected playoff results**: when a playoff result is corrected before the post, the public feed no longer shows before the post that it was first committed another way.
- **Recount after a send back**: OpenArena asks the head referee also when the head referee set a value after the send back and the scorer then sends the old number again.
- **Correct a disqualification**: a team that a correction said was there no longer shows as a no-show when it is disqualified later. The form no longer offers to disqualify a no-show whose match does not count, and the results table shows both marks when a team has both.
- **Emergency message on a phone**: a long word or web address in the message wraps on the scorer and head referee pages, and is no longer cut off.
- **Final 2 after a correction**: when Final 1 is corrected to a tie while Final 2 is loaded, Final 2 leaves the schedule as soon as it is unloaded. Alliances and playoffs says which match waits, and no longer that an alliance is out.
- **Correct a playoff score**: the question before a correction that changes the winner names the alliance that wins now and the one that won before. It scrolls into view and has a **Keep the old result** button. A correction that keeps the winner says that the winner and the bracket stay the same.
- **Withdraw a team**: a match that waits for its replay changes too. A loaded or stopped match that keeps the team, or a replacement after Put a withdrawn team back, is named with what to do. Putting a team back also restores a no-show marked before it withdrew.
- **Lost scorer on the head referee panel**: values scored as zero for a lost station are one row with one Drop button, so the fouls and Disqualify stay near. The panel and the desk's commit sheet speak of unused scorer values only when a scorer sent another value. A row no longer names its period twice.

**Plan the event**

- **Pit locks stay at the desk**: the "Everything" export (bundle.json) no longer holds which teams are locked to a pit, or why. It says where each team is now, but not where teams were before a random draw, because that would show who is locked. Files you saved with an older version still do.
- **Schedule advice you can type**: the shorter time between starts that would fit one more match is now in minutes like the box, such as 5.11, and works as typed.
- **Schedule page words**: the errors use the name of the box they are about, also under **Set the matches per team yourself**, and an empty time box says so. The page says that team rest runs from the end of one match to the start of the next.
- **Pits**: a layout you typed but did not save stays when you look at another page. It keeps each pit closed that another window closed in the meantime. A smaller layout names each pit it drops that was kept for something else, such as Inspection, and asks first. A long Hebrew or Arabic team name on the pit map, on paper, and in the alliance table is cut at its end, not at its start.
- **Team list**: when one scheduled team is missing from the list, the sentence is about one team.

**Playoffs**

- **Rest between playoff matches**: Alliances and playoffs now says where the planned rest starts: at the commit, not at the post. The times are planned as before. After a late post, start the next match later.

**Reports and events**

- **Restore words**: the button is now **Prepare the restore**. The restore still runs only when you restart OpenArena from there.
- **Events**: the folder a restore kept shows when it was last open. Before, it said "Never".

**Screens**

- **Status card**: **Back at** is a time on the event's clock, at the desk and on every screen, also when the desk computer is set to another time zone.
- **Times on every screen follow the event's time zone**, also on a tablet or TV set to another zone.
- **A match on a later day has its day beside the time** on the audience display, the pit screen, the field timer, Overview, and Matches. The pit screen no longer tells teams to report to queuing for it, and Overview no longer calls it on time.
- **Pit screen**: the pit list now comes after each page of rankings, not after all of them. When the rankings have more pages than the pit list, a team waits less for its pit, and each page of rankings comes back later. A long Hebrew or Arabic team name there is cut at its end.

**Desk**

- **Restore a backup**: the question names matches as Q2 and not by an internal key. When the backup is from a different event that uses the same event key, the question says so first.
- **Join codes on paper**: headings, text, and addresses print black in the dark mode too. Before, they came out pale gray. The cards print white too when the browser prints background colors.
- **Times by the event clock**: Matches, Results, Roles and access, Sources and health, and Reports and backup show times in the time zone of the event, like the clock at the top. Before, they used the time zone of the computer.
- **Desktop app**: its pages can no longer use the camera, the microphone, the location, or any other browser permission OpenArena does not need. The app also refuses to start when the code of the desktop window (`app.asar`) was changed. This does not check the core, the operator UI, or the screens, which are separate files.
- **Emergency banner**: the question before you raise it says where it shows. The front page and the test card do not show it.
- **Edit, Paste** in the desktop app works. In a browser it is off and names the keys, Ctrl+V.

**Known limits**

- **OpenArena does not check its core, operator UI, or screens at start.** Only the code of the desktop window is checked. Install only the file from this page, and compare its SHA-256.
- **A pit closed in another window less than about 3 seconds before you save a typed layout** can be opened again without a question.
- **A scorer who was still counting** when the head referee set a value, with nothing sent back, can send the old number as final, and OpenArena does not ask. The value of the head referee counts.
- **A slow disk can delay everything, Stop All too.** OpenArena waits until each change is saved to disk. That usually takes a few milliseconds, but a busy disk can take a second or more, and a Stop All pressed in that time waits for it. Do not copy large files or install updates on the event computer during matches, and keep a person ready to stop the robots by hand.
- The known limits of beta 10 still apply.

## 0.1.0-beta.10

Released 2026-12-23.

**Before you update**

- **Update from beta 9 before your next event.** In beta 9, Stop All can come late or fail while OpenArena makes a schedule, and the Stop All key can stop working after the computer's clock was set back.
- **Try the Stop All key once at your own field** after you update, with a practice match.

**Run matches**

- **Start match in an emergency**: the Start button is off while the emergency banner is up, and the page says to clear the banner first.
- **Matches that never started**: OpenArena no longer offers to score a match that was stopped before it started. Set it for a replay, or unload it.
- **Screens card**: a screen opened without a field now shows the name of the match it follows. The card also names the bracket, the rankings, and an emergency message while a screen shows them.
- **Practice on Matches**: after the commit, the page no longer promises a post that a practice match does not have.
- **Stop match**: at an FRC event, the line under a stopped match names that button and not Stop All.
- **Ready check**: once a match has started, Overview no longer says "before the first match".
- **Stop OpenArena during a match**: the question names the match that is running, and says that stopping OpenArena does not stop it. The questions before you open, close, or start another event name the match the same way.

**Scores and screens**

- **Same score everywhere**: between the commit and the post, every screen keeps the last live score, marked Unofficial, also one that is opened or reloaded then.
- **Live score**: the last entry or foul before a commit, or before OpenArena restarts, shows in the live score. Before, a change in the last second could be missing until the post.
- **Latest result**: screens pick the last posted result by the order of the event log, so a computer clock that was set back no longer shows an older one.
- **End of the playoffs**: the final score and the bracket name the winning alliance. The timer and the pit display say that all matches are played.
- **FRC score tables**: every part of teleop is under the name TELEOP.
- **Head referee on a phone**: on a phone held upright, the foul counters for Red and Blue are under each other, so all of them can be reached. The page is no longer wider than the phone, so the desk link and **Commit score** are always in view.
- **Practice on the head referee page**: a practice match says that it does not count. Before, the page called it the event record.
- **Head referee page left open**: when the desk opens an event of another game, the page takes over that game's fouls and points without a reload. A notice such as "Sent back to the scorers." goes once it is no longer true.
- **Audience display**: Up next has no countdown for a match that is more than 12 hours away, and no game is named while no event is open.

**Teams, pits, and playoffs**

- **Typed and imported pits**: when you save the first pit layout, each team keeps the pit from the team list, locked. If some pits do not fit the layout, OpenArena names each one and asks before it saves. A team list imported later gives its pits to teams that have none yet.
- **Pit after a return**: a team that withdrew and comes back gets its old pit again if it is still free.
- **Late teams in the rankings**: a team added after the first result is ranked at once.
- **FRC playoff times**: an alliance gets 15 minutes from its last match to its next one, as the FRC manual says. Before, it got about 7. In an event whose bracket is already published, the waiting matches move when the next match starts or the next result is posted, and never to an earlier time. FTC keeps its 8 minutes.
- **Replay of a tied playoff match**: it is played before the next round starts, as the FTC and FRC manuals say. Before, a tie in the last match of a round was replayed after the first match of the next round.
- **Breaks in the playoffs**: the playoff times leave room for the breaks of the FTC and FRC manuals, such as 15 minutes before a final. A break counts from the posted result before it. An event whose bracket is already published gets them too when the next match starts or the next result is posted.
- **Playoff matches are not called late**: OpenArena makes the playoff times itself, so Overview no longer says that a playoff match is behind, and the screens no longer say "Running late". When its time has passed, the screens show an estimate.
- **Too few teams for playoffs**: the message gives the number of teams the smallest playoff really needs, and says what to do.
- **Team list in setup**: **Save and continue** imports the list you pasted. Before, it was lost without a word.
- **Season pack in setup**: the program step asks for the season pack at once. Before, only **Finish setup** said that it was missing.
- **First values on the Schedule page**: the limit on matches per team starts at the season's usual number, 5 for FTC BIOBUZZ and 6 for FRC REBUILT. Before, it was empty, and a team could get 10 or 20 matches. Empty the box for no limit. Days that are over are left out. For an event of several days, the minutes between starts begin with a value that uses all the days, up to 30 minutes, so the matches no longer all end on the first morning. What you type stays.
- **Make a schedule while a match runs**: Stop All, the match clock, and every tablet keep answering at once while OpenArena makes a schedule of any size. Closing the page, opening another event, or stopping OpenArena ends the work, and no draft is made. The same seed still gives the same schedule.

**Desk and exports**

- **Damaged settings file**: an event whose settings file is damaged opens again when its event log can repair it.
- **Clock style**: every desk page shows times in the same style.
- **schedule.csv**: three new columns at the end give the local date, the local time, and the time zone. The other columns stay as they were.
- **CSV files in Excel**: names with accents read right when you open an export in Excel on Windows.
- **Reports**: the export table lists pits.csv, a new event no longer says that its last backup is old, and the restore and delete questions leave practice matches out of the number of scored matches.
- **Emergency dialog**: the keyboard starts on the choice that is picked.
- **Side menu**: "Alliances and playoffs" fits on a small laptop screen.
- **Paper size**: in the desktop app, join codes and the pit map save as a PDF in the paper size of this computer's region: Letter in the US, Canada, and the other countries that use it, and A4 everywhere else. Before, they were always Letter. In a browser you choose the paper in the print window, as before.

**When something goes wrong**

- **An empty OpenArena window**: if the page in the desktop window stops, it loads again by itself, and so does the page of a screen window. The match goes on. After 3 times in 10 minutes OpenArena stops trying, and a message says what to do. The Stop All key works all the time.
- **The Stop All key never gives up too soon**: when OpenArena does not answer within 2 seconds, the desktop app says that Stop All is not confirmed yet and to stop the robots by hand, and it keeps sending the press, also while the core restarts. It says so when the stop is done. Before, it said "Stop All failed" and stopped trying. One press counts once, and a press that arrives late after a restart does not stop a match that started after it.
- **The Stop All key after a clock change**: every press counts, also after the computer's clock was set back. Before, OpenArena could ignore the key without a word until the clock reached the time of the last press again. The Stop match button was not affected.
- **Restore of a large backup**: a restore can take as long as it needs, also from a slow drive. Before, OpenArena ended it after 10 seconds. The window says that the restore still runs, and a stop waits for its end. The backup is copied beside the event and checked, and only then takes its place. If the computer stops in the middle, the next start finishes the restore or puts the event back, and the Reports page says when it did not finish. If the event cannot be put back, every later start tries again, and OpenArena never opens an empty event in its place. A backup with read-only files restores too. The event as it was is always kept.
- **A kept copy of an event says so**: while you work in the event as it was before a restore, the event bar on every page and the window title say KEPT COPY. Point at it to see when the restore was.
- **Missing settings or team list**: an event whose event.json or teams.json is missing or empty gets it back from its event log when it opens, and the status bar says so. Before, it opened as a new event or with no teams. The restore question names each of the two files the backup lacks.
- **A damaged event log**: OpenArena now notices when the end of an event log was lost or overwritten with zeros, also when the file looks whole, or when the file is gone. It says which entries and results are missing, which backup still has them, and what to do. It says to restore a backup only while the event has no newer entries that a restore would take out, and it says when the backup folder could not be read. The damaged file stays as it is, and only a person restores a backup.
- **Do not open an event with a damaged log in beta 9 or older.** Those versions do not see the damage, so they leave out everything entered after it. If it happened, open the event in this version again: nothing is lost, and the newer entry for a match counts.
- **When the disk works again**: if OpenArena could not write to an event as it started, that event opens again by itself once its disk works, with any Stop All or emergency banner that was not saved yet. Until then the window says what to do. OpenArena waits until there is room enough to open the event. Before, you had to close OpenArena and start it again, or open the event by hand. If staff open another event or raise a new banner meanwhile, OpenArena stays where it is.
- **Stop All and the banner on the Events home**: when an event could not open, a Stop All pressed on the Events home also stops the match of that event once it opens again, and the answer names that match. If that Stop All could not be saved, the answer says so as an error, and the event waits. Once an event clears its emergency banner, the Events home no longer shows its copy of that banner. All of this also works after the computer's clock was changed. Before, a new banner of the event could be missing there after the clock was set back.
- **After the computer sleeps**: OpenArena no longer restarts its core when the computer wakes up or stood still for a while, and no longer stops after four such pauses. A core that really hangs is still restarted after 10 seconds. The match clock keeps running while the computer sleeps, as before.

**Robot control**

- **Repeat the bench tests**: files of the robot code changed, so earlier passes no longer count. Run every bench test once more on each hub before you use robot control with it.

**Known limits**

- **You cannot move a playoff time by hand**, for example for lunch or an award. Playoff times leave room for the breaks of the manuals, but not for lunch or the end of the day.
- **Pits that a layout dropped in beta 9 do not come back by themselves.** Place those teams again on the Pits page.
- **Brackets for 3, 5, 6, and 7 alliances are not in this version**, nor are alliances of four teams.
- **A playoff match that was already played with the wrong alliances cannot be undone.** Correct a wrong winner before the next match starts.
- **The red line about a damaged event log stays** for the rest of the event, also after you did what it says.
- **A page that hangs without ending is not loaded again.** Close the window and open it again. The Stop All key works meanwhile.
- **A match that starts while OpenArena does not answer** and a press of the Stop All key waits can be stopped too.
- **A committed match cannot be replayed**, and OpenArena has no yellow or red cards yet.
- **The front page and the test card do not show emergencies.** The display, pit, timer, and tablet pages do, so leave public screens on one of those.
- **iPads, Fire tablets, and physical phones were not tested** with the certificate, and this version was not tested with a real robot.
- **A four-digit code can be guessed in a few days** by a device on your network. Use a longer code, and keep the Wi-Fi to crew devices.
## 0.1.0-beta.9

Released 2026-12-23.

**Before you update**

- **Do not go back to beta 8 in the middle of an event.** After a playoff win is corrected to a tie, beta 8 still shows the old winner.
- **If you restored a backup in beta 8**, open the Events page first. Beta 9 may list a second row for that event, marked **Kept from before the restore**, with results the restored one does not have.
- **Tablets and screens set up in beta 8 stay set up.** Coming from beta 7 or older, set up each one once more, as the beta 8 notes say.

**Plan the event**

- **Schedule that fits your day**: the Schedule page fills in each day's start, lunch, and stop times. It shows how many matches per team fit, when each day ends, and what limits it, then makes the schedule. Breaks, time per match, team rest, a limit on matches per team, and fields that take turns are choices.
- **Schedule times**: every time on the Schedule page is on the event's clock, with the weekday when matches run over more than one day.
- **What you typed stays** when you look at another page. A draft made before the team list changed says so.
- **Pits page**: type the rows and columns, and press one button to place every team at random. Put a team in a pit by hand, lock it, swap two teams, or take one out, with a mouse, a finger, or the keyboard. The map prints on one page. A smaller layout asks before any team loses its pit.
- **Pit list on the pit display**: with the pit list on, the pit display takes turns between the rankings and each team's pit. Long lists turn pages by themselves. The switch is on the Pits page and starts off.
- **Pits on Teams and in team lists**: the Teams page, its Export CSV, and teams.csv on Reports show each team's pit from the layout. OpenArena asks before a team with a pit leaves the list.

**Scoring and results**

- **Recounts and the head referee**: when a match goes back to the scorers and a scorer sends another value than the head referee set, the head referee panel asks which one counts before the commit. Before, the head referee's older value stayed with no sign. The panel and both commit sheets list each value the head referee set, with **Drop** to let the scorer's value count again.
- **Correct a playoff winner**: a correction can now change who won a playoff match, before or after it is posted. OpenArena asks first, then the bracket, the next matches, their teams, and the champion follow. If a match that depends on it is loaded, unload it first. Once one has started, the correction is refused, and the message names that match.
- **Disqualifications in a correction**: the correction form on Results shows each team's disqualified state. You can disqualify a team or take it back after the commit, and see what it means before you save.
- **Fouls from two head referee panels**: when two people add the same foul at the same moment, both count. A tap sent again after a lost answer counts once.
- **No-show labels**: a team whose no-show was corrected away is no longer labeled as a no-show on Results, Matches, and Schedule, or in schedule.csv.

**Emergencies and match end**

- **No start during an emergency**: no match and no robot can start while an emergency banner is up. Clear the banner first. When you raise it during a match, the desk sees what still runs, so you can press Stop All.
- **How far a banner reached**: the desk says how many public screens and tablets got the emergency banner. With no public screen connected it says so, and to tell people yourself. A very long word or web address in the message no longer pushes the big word off center.
- **Match end on a full or failing disk**: a match ends on every screen when its clock runs out, even when the event log cannot be written. OpenArena logs the end, with its own time, once the disk works.

**Playoffs**

- **Playoff times**: playoff matches on one field no longer share a start time. Each gets its own, with the field's cycle and each alliance's rest between them. Later ones move when a match starts late. A tie is replayed after the next match on the field.
- **Ties played out of turn**: a playoff match played before its turn and tied no longer adds replays that nobody needs.
- **Withdrawn teams**: a team withdrawn by mistake can come back. Change the schedule has a new choice, **Put a withdrawn team back**, which also gives back its matches that have not started. It works until the bracket is published. If alliance selection has started, restart it after.
- **Why a team is out**: when a team is withdrawn or marked not taking part, the refusal now says that, and no longer says the team is not in the rankings.
- **FRC events with up to 24 teams**: OpenArena has brackets for 2, 4, and 8 alliances. Where the FRC manual forms another number, for example 6 alliances from 20 teams, the page where alliance selection starts now says so.

**Events, backups and saving**

- **Results from before a restore**: when a restore goes back to a backup with fewer results, the event as it was stays on the Events page, marked **Kept from before the restore**, with its number of scored matches. It opens like any event, and deleting the event never deletes it. Beta 8 hid that folder and deleted it with the event.
- **Backups that are behind**: before a restore, OpenArena says how many scored matches the backup and the open event have, and which scores will be missing. The delete box names the backup that holds the most of the event.
- **An event that cannot open**: if an event cannot open at a start, the Events page opens instead and names the event and its folder. Before, OpenArena could not start again.
- **Damaged event files**: a damaged event.json or teams.json no longer looks like a new event or an empty team list. At a start, OpenArena keeps the damaged file, uses the copy in the event log, and says so. If there is no copy, the event stays closed and its file is not changed.
- **Switching events**: a switch that fails changes nothing, and no one is signed out. An emergency banner that goes up during a switch keeps this event open, with the banner on every screen.
- **Refused changes**: a change the disk refuses no longer shows on the desk or the screens, and the message says to check the disk.
- **Two desks editing the team list**: a save no longer drops what another desk saved in the meantime. Teams shows what changed there and adds it to your list, with what you typed kept. The Event page saves only the fields you changed.

**Desktop app**

- **Electron 45**: the desktop window runs on a newer version of its browser engine.

**Known limits**

- **Do not make a schedule while a match runs.** A large one keeps OpenArena busy for up to 10 seconds. Stop All can answer late or fail in that time, and the Stop All key gives up after 2 seconds. If the match still runs, press again until it ends, and stop the robots by hand at once. Fixed in the next beta.
- **Playoff times do not leave room for lunch or the end of the day.** They use the same time between matches as qualification.
- **A team that is withdrawn and put back has lost its pit**, also a locked one, and OpenArena does not say so. Place it again on the Pits page.
- **A damaged event.json is repaired only for the event that opens at the start.** Another event with a damaged file does not open from the Events page.
- **Brackets for 3, 5, 6, and 7 alliances are not in this version**, nor are alliances of four teams.
- **A playoff match that was already played with the wrong alliances cannot be undone.** Correct a wrong winner before the next match starts.
- **Do not turn off the computer during a restore.** No results are lost, but the event can open as the older backup. The Events page still has the event as it was.
- **A committed match cannot be replayed**, and OpenArena has no yellow or red cards yet.
- **The front page and the test card do not show emergencies.** The display, pit, timer and tablet pages do, so leave public screens on one of those.
- **iPads, Fire tablets and physical phones were not tested** with the certificate.
- **A four-digit code can be guessed in a few days** by a device on your network. Use a longer code, and keep the Wi-Fi to crew devices.

## 0.1.0-beta.8

Released 2026-12-23.

**Before you update**

- **Set up every tablet and screen once more, and remove the old certificate from each one.** Beta 7 and older left a key on the OpenArena computer. On Android, anyone who copied it could pose as any website to a tablet that trusts the old certificate. The Displays page shows the steps for each kind of device. Do this before your event.
- **If you must update on an event day**, tablets keep working with the old certificate until the event is over. Keep the laptop on the same network, because a new or changed network address ends the old certificate early.
- **Robot control is off after every start**, and it now needs an admin code of at least 8 characters.
- **Do not open a beta 8 event in beta 7.** That was not tested.

**Certificates**

- **New certificate**: tablets and screens install a certificate whose key is never saved. OpenArena deletes the old keys from its settings folder at the first start, or once the open event is over. It cannot find copies that other software made, such as a backup of the whole user folder.
- **Renewal**: OpenArena makes a new certificate about once a season. It warns a month before, if you open it in that month, and does not change a working certificate while an event is on. The notice stays until you press **Every device is set up** on the Displays page.
- **Checks on Displays**: the page lists devices that tried to connect and refused the certificate, and shows the certificate's name and fingerprint.
- **Repairs**: one missing or damaged certificate file no longer means setting up every tablet again. A computer clock that was wrong for a while no longer ends a good certificate.

**Stop All and saving**

- **A full or failing disk**: Stop All and the emergency banner take effect on every screen even when the event log cannot be written. The desk says they are not saved yet, and they survive a restart. OpenArena logs them once the disk works. Scoring and commits still wait for the log.
- **Restart waits**: OpenArena refuses a restart while a Stop All or banner change is not saved.
- **Nothing covers Stop All**: in the desktop app, exports go straight to the event's exports folder, join codes save as a PDF, and opening a team list or stopping OpenArena no longer blocks the window. In a browser, join codes print from a separate tab, and team lists are pasted or dropped on the page.

**Scoring**

- **Fouls during the match**: the head referee can enter fouls while the match runs. The audience's live score, still marked Unofficial, changes at once.
- **Fouls checked**: the head referee has a new button for this. A desk commit without it asks first, then allows it.
- **Disqualifications**: one marked on the referee panel is saved at once, shows on the desk, and survives a reload or restart. The public sees it only after the commit.
- **Referee panel**: it opens the running match by itself and stays on it, puts each foul count under the side that broke the rule, and lists the values nobody entered.
- **Scorer tablets**: rows stay in place when a match ends. Values nobody entered are marked, and Send final lists them first. The reason for a send back stays on the screen, and Send now never sends the final.
- **Lost stations**: Mark lost is for one station at a time. The desk says how many values stay and how many count as zero.
- **Who committed**: Matches says whether the desk or the head referee committed, and shows no-shows.

**Playoffs**

- **FTC finals**: with 4, 6 or 8 alliances, an alliance is out at its second loss, as the manual says.
- **FRC ties**: a tied match before the finals is decided by major foul points, then auto fuel points, then tower points. It is replayed only when all three are level. A tied final stays a tie. If no alliance has two wins after Final 3, up to three overtime matches follow.
- **Post before you go on**: the desk must post the last qualification result before starting alliance selection, and a playoff result before loading the match that follows from it.
- **Teams not taking part**: the desk can mark a team not taking part, before or during alliance selection. Its results and rank stay.
- **Number of alliances**: every team that came to a qualification match counts. A team that never came does not.
- **Short alliances in FTC**: when no team is left to pick, an alliance plays with the teams it has.
- **Events from an older version**: a published bracket still opens, and a champion already decided stays. A tie that an older version replayed can be corrected as long as it stays a tie.

**Screens and timers**

- **Lost link**: screens, timers and tablets notice within about 5 seconds when their link goes silent, say so, and load what they missed. A field timer without a link keeps counting and says that it cannot show a stop.
- **Audience display**: the final score's breakdown is no longer hidden, the whole playoff bracket fits, and a reloaded display keeps the final score.
- **Timer sound**: the timer remembers its sound choice, asks for a tap when the browser needs one, and has a sound test. The desk shows whether each timer's sound is on.
- **No-shows**: a station timer shows No-show beside a team the desk marked.
- **Emergencies**: the emergency plate and MATCH STOPPED show on every connected screen as soon as the desk sends them. Before, a screen reloaded its data first, which could take many seconds on slow Wi-Fi.
- **Emergency screen**: the word, such as HOLD, is centered and fills most of the screen, with the message at the bottom. A custom message takes the center itself. The line "From the event" is gone. A message has at most 100 letters, and the desk can change the text of every kind before raising it.
- **Results stay hidden until posted**: when the desk commits a result and posts it later, screens and the pit display show no new result, ranking or bracket move until the post.
- **Venue screens**: long event, match, period and field names no longer cut or cover the scores, clocks and team numbers on the audience display, the pit display and the timers. Long team names still end in dots.
- **Up next**: station numbers line up with their teams, and five-digit team numbers show whole.
- **Playoff alliances**: the audience display names each side's alliance during a playoff match and on its final score.
- **Running late**: a match past its scheduled start says Running late instead of counting down to a time long past.
- **Last result**: correcting an earlier match no longer makes it the last result on the screens.
- **Scoring is closed**: the audience display no longer says scorers sent their entries when a station was marked lost.
- **Status cards**: a long message from the desk shows whole on the audience display.
- **Pit display with two fields**: the card always says when a score is unofficial or a practice match does not count.
- **Matches page**: Blue's score, the period names and Commit result stay inside the match card on laptop screens.

**Events, setup and schedule**

- **Deleting an event**: Delete takes only folders that OpenArena can prove belong to that event. A folder that a restore moved aside is listed on its own. The box says how many matches have scores and where the last backup is, and asks for the admin code.
- **After a restore**: the Events list keeps showing the folder you were using.
- **One OpenArena for each event**: a second OpenArena on the same computer cannot open an event that is already open.
- **Restart from a browser**: New event, Open event, Finish setup and Restart finish from a browser on the OpenArena computer.
- **Setup keeps your work**: when the admin sign-in ends, OpenArena asks for the code right there. Setup keeps its step and what you typed when OpenArena restarts.
- **First match time**: the schedule needs a date and time for the first match. An empty box no longer means now.

**Sign-in and the network**

- **Wrong codes**: many wrong codes from the network slow new devices down and no longer lock everyone out. Signed-in devices and the OpenArena computer are not held up.
- **Default code warning**: the Ready check warns when the code is still 2027 and tablets can connect.
- **Spaces in a code**: spaces at the ends no longer matter. A correct code sent with Enter or Go opens the page at once.
- **Floods**: a device on the event network can no longer stall or crash OpenArena by flooding it with requests.
- **Robot control**: every bench test start is checked, on the simulator too. The robot tile is green only while OpenArena controls the robot.

**Known limits**

- **iPads, Fire tablets and physical phones were not tested** with the new certificate. Android was checked on an emulator, without Chrome.
- **The front page does not show emergencies.** The display, overlay, pit, timer and tablet pages do, so leave public screens on one of those.
- **A committed match cannot be replayed**, and OpenArena has no yellow or red cards yet.
- **When both alliances are disqualified** in a playoff match, OpenArena calls it a tie. FTC says the alliance disqualified first loses.
- **FRC packs that score alliances only** cannot use the FRC playoff tiebreakers.
- **Check this backup** can pass a backup that is damaged. Keep more than one.
- **A core that stops while the log cannot be written** does not start again until the disk works.
- **A four-digit code can be guessed in a few days** by a device on your network. Use a longer code, and keep the Wi-Fi to crew devices.
- **The event lock covers one computer.** Beta 7 does not take the lock, so do not run beta 7 and beta 8 on one event together.

## 0.1.0-beta.7

Released 2026-12-22.

- **One admin code**: every device signs in with the one admin code set at the start of setup: the desk, scorer tablets, the head referee, the announcer, the field lead, the judge advisor, and the admin. Robot control and backup restores take it too. The codes for single roles are gone. The page a device signs in at still decides what it may do.
- **Default code 2027**: the first setup step shows the code filled in as 2027. Keep it, or type your own with at least 4 characters. Nothing accepts 2027 until you finish that step. On a computer that already has a code, the step lets you keep it or change it with the current one.
- **Updating from an older version**: your admin code stays, the old role codes stop working, and signed-in devices stay signed in. If only role codes were set, setup asks for an admin code.
- **Roles and access**: change the admin code, see signed-in devices, sign out a role or a device, and clear lockouts in one place. Changing the code signs out every other device, so do it between matches.
- **Wrong codes**: wrong codes count together wherever they are typed, including robot control and backup restores, so no page gives extra tries. Robot control now says when a device is locked out and until what time, instead of saying the code is wrong.
- **Robot control and the default code**: robot control cannot be turned on while the admin code is 2027, and the code cannot be set to 2027 while robot control is on. Stop All always works.
- **Delete an event**: press Delete next to an event you no longer need on the Events home, or in File, then Open event. OpenArena asks first, names the event and its dates, and deletes its settings, teams, schedule, scores, and event log from this computer. This cannot be undone. Backups are kept. Copies of the event that were kept when a backup was restored are deleted with it, and the dialog says so.
- **What cannot be deleted**: the event that is open. Close it first. Damaged events and events still in setup can be deleted. When two events have the same name and dates, the dialog also names the event's folder. If a file of a deleted event is still in use, OpenArena says so and removes it the next time it starts.

## 0.1.0-beta.6

Released 2026-12-22.

- **Front page**: the screens page shows Reconnecting only while the link is down, then names the event again. It lists each screen, scorer tablet, and timer once: one field timer link with the station timers under it, and the scorers under one Scorers heading. A status card says whether the page is live, connecting, or reconnecting, and why.
- **Committed match**: once the head referee commits, the screens say "The head referee committed the score." and that the final score shows when the desk posts it. The review steps say what is true: Scorers are entering while the match is scored, and a committed match shows the commit done and the post next. The note on Matches says the same, and the tags on the pit display and the audience display read Scorers entering, Under review, or Committed.
- **Review starts on its own**: when the last scorer station sends final, or is marked lost, the match goes under review, so the audience display, pit, and timer stop saying scorers are entering. A station marked lost can still send its values until the commit.
- **Playoff titles**: the audience display no longer counts playoff matches ("of 2"), because the bracket adds matches as it goes, and the pit's last result fits its line when a disqualification decided the match.
- **Pit display**: in the playoffs, the match on the field, the last result, and the schedule name each side's alliance in its side bar, for example A1, and the strip and schedule still fit at 1080.
- **Reconnecting band**: the band's icon keeps a space before its words, and the field timer keeps its bottom line above the band, so "No match is loaded yet." stays in view. On a station timer the words no longer overlap while the band is up.
- **Empty schedule**: a screen with no schedule says the desk publishes it on the Schedule page.
- **Test card**: the test card draws the arena frame's margin, header band, and foot band as labeled guides, and samples the score, clock, and title type at their real sizes on the screen theme.
- **Scorer and head referee tablets**: the link line reads "Desk: connecting", "Desk: connected", or "Desk: reconnecting" with an icon beside it, and the empty states use the same icons.
- **Preview**: `?preview=1` on a scorer tablet lays out the real cards, one per period, with totals that add up on that page and are never sent. On the head referee panel it shows the score tiles, the fouls grid, and the stations table, with Commit off.
- **Owner credit**: a count credited to the side that owns a field element adds nothing while its owner is None.
- **Send back**: Send back to scorers works while a match waits for its scorers, from the head referee panel and from Matches. It was always refused before. If the desk refuses a send back, the head referee panel keeps the reason you typed. A scorer tablet that was off Wi-Fi when the head referee sent its match back shows the reason and asks you to check and send final again. A final made before the send back is saved as a plain entry and no longer counts as final.
- **Scorer stations**: a tablet back from a Wi-Fi gap keeps its station. Another tablet left open on the same station waits, and takes over only when the desk saves a new entry from it after 30 s of quiet. An entry the desk refuses, such as one for a closed match or an earlier run, never takes a station. A station the desk frees goes to the next tablet that checks in. If OpenArena restarts during a match, each station stays with the tablet that was scoring it, which has 30 s to come back before another can take over.
- **Entries on a spare tablet**: a second tablet open on the same station shows the newest values the desk has, so when it takes over, its first tap adds to them. If it has a change the desk does not have yet, it keeps that change, and the desk refuses it when another tablet has sent newer values since. An old entry waiting on a second tablet no longer takes a scorer station or replaces newer values after a Wi-Fi gap. It moves to Not sent, and only Send again sends it. An entry refused because another tablet has the station no longer holds up the entries behind it, so a tablet opened on the wrong link can still score its own side.
- **Disqualifications**: a team marked for disqualification in one match is no longer carried into the next match on the head referee panel.
- **Head referee panel**: a dropped connection keeps the last review on screen with a band that says it is reconnecting, and the panel draws again when the desk answers.
- **Screens after a reconnect**: displays, pit screens, timers, and tablets fetch the current state again after a failed or missed update instead of showing an old match.
- **Field names**: the Matches table, the screens, and the head referee panel show each field's name instead of its internal ID.
- **Results**: Results lists qualification results and playoff results in their own sections, practice matches stay out, and once playoffs exist the rankings say Qualification rankings.
- **Exports**: alliances.csv lists each alliance's captain, picks, backup, and lineup, and playoffs.csv lists each series with its alliances, matches, results, winner, and status. Reports lists both, and bundle.json has the playoffs.
- **Disqualified in playoffs**: when a disqualification decides a playoff match, the desk, the audience display, the pit screen, the head referee panel, and the exports all name the same winner and say it was by disqualification.
- **Playoff results**: a playoff match shows no ranking points on the audience display, on Matches, or in results.csv, because it earns none.
- **Results export**: results.csv has a new decidedBy column, and playoffs.csv says when a disqualification decided a match.
- **Interrupted commits**: if the disk fills or a write fails while a score is being committed, OpenArena says so, and committing the match again finishes the job without recording the score twice. The same goes for a correction whose rankings were not saved. Posting a match and starting alliance selection bring the rankings up to date first.
- **Late corrections**: a correction that changes the rankings after alliance selection has started asks you to confirm, and Alliances and playoffs tells you when the captains no longer match the rankings.
- **Playoff corrections**: when a correction would change who won a playoff match, OpenArena says plainly that it cannot apply it and what to do instead, and no longer offers to correct it anyway.
- **Loading the next match**: when a field is busy, the message says what has to happen first and names the scorers who have not sent final.
- **Plainer messages**: scoring and correction messages use match and station names instead of codes, and a playoff tie no longer says Tie twice.
- **Full or failing disk**: When the event log cannot be written, OpenArena takes the partial entry back out and says the action was not recorded, so scores saved later are no longer lost at the next start. An action that was saved only in part says that instead of saying nothing changed, and setup, the emergency banner, and status cards say when the log was not written.
- **Damaged event log**: If a log file cannot be read to the end, the status bar and Sources and health name the file and its last good entry.
- **Actions on a nearly full disk**: A failed snapshot, or a backup line that cannot be logged, no longer makes an action that worked report an error. The status bar shows that a disk write failed.
- **Backups never replace another record**: If the backup folder already holds a different or longer log for the same event key, OpenArena leaves it alone, backs up to a numbered folder beside it, and offers the older one for a restore on Reports and backup.
- **Backups that failed**: OpenArena tries a failed backup again every 5 minutes, even when nothing new happened.
- **Updates**: After an update, OpenArena rebuilds the event from its log instead of reusing what the older version worked out.
- **Certificates**: OpenArena now says when it made a new certificate and warns before one is due, so you can plan time to set up tablets and screens again. It also replaces a certificate made while the computer's clock was wrong, and goes back to the one your devices trust once the clock is right. A certificate that a tablet or screen has downloaded stays in use, even if the clock was wrong before it was made.
- **Screens list on Matches**: it names the status card that is up, the final score the audience display still holds after a post, and whether scorers are entering, the head referee is reviewing, or the match is committed.
- **Status cards from the desk**: put up lunch, a break, a delay, a field reset, or your own line with a return time from the Event menu, and clear it from the top of the window. A long message steps down in size, so the return time always shows on the audience display and the pit.
- **Linked mode says what it cannot do**: the wizard, the Event page, and the ready check now say this beta cannot read a field system, so linked screens stay on standby.
- **No false manual entry**: the Sources page no longer tells the desk to enter results by hand in linked mode.
- **Setup can finish**: the wizard offers only programs that have a season pack, and FIRST Tech Challenge now offers the 2026-27 season pack beside the fictional demo game.
- **Crew guide**: docs/crew-guide.md covers the start of an event day, USB backups, moving to another laptop, and what to do when the core will not start.
- **Recovery messages**: errors now name the logs folder to send instead of a diagnostics bundle that does not exist.

## 0.1.0-beta.5

Released 2026-12-21.

- **Screen theme**: the audience display, pit display, and field timer use Iris Ink by default. Pick Graphite for an event under Event theme on Displays, and open screens change at once.
- **Audience display**: every match state is redrawn for the back of a gym. Each alliance gets almost half the screen in its own color, with the word RED or BLUE, a bar, and its teams, and the clock and period sit in the center over a rail that shows where the match is. One line under the halves says what is happening and why. A live match shows who is leading and when the next period starts. Under review shows the last score marked Unofficial and the steps to the final. The final says who won and by how many points, with points by part between the halves. Rankings mark the top 3 and the teams that just played, Up next lists the matches on deck with their times, and a practice match says it does not count. Standby shows the event, the time, and the first match, with only the line "OpenArena by Groundwork Robotics" at the bottom. A copy of another field says so in its header, and a lost connection shows a band at the top while the clock dims.
- **Pit display**: the pit is one page. A strip at the top shows the match on the field with its live score and clock, or the last result between matches, and the match on deck with a note to report to queuing. Below it, twelve rankings sit beside an eleven row schedule with the match on deck marked. Only the rankings pages turn.
- **Field timer**: the timer shows the period word, a large clock, and the period rail. A station timer names its station and the team due there, and while waiting it shows the next match on that station and when it starts. STOP shows the time left, and a lost clock shows "Clock lost. Stop your robot." between Gold bands.
- **Scorer tablets**: the tablet shows the side it scores with its teams, the clock, and this tablet's total, then one card per period with a subtotal. A period that has not started is dimmed until it opens. Each team row names its side and team, and each value says how many points it is worth.
- **Head referee**: the review panel shows both scores with who leads, one band that says what blocks the commit, each difference between stations with the values sent so one tap settles it, the points by part, fouls as a grid of counters, and a stations table with when each sent final. Disqualify asks which team and then asks again. Commit opens a sheet that names the match, the scores, and who wins.
- **Matches**: the field card shows the period, a large clock, both scores with who leads, and a small rail. The stations table names each tablet, says whether it is here, not signed in, or asleep and when it was last seen, and counts its values. A committed match says who won by how much, who committed it and when, and its points by part, with Correct score and Post to screens. Beside the field card are a live preview of the audience display, what each connected screen shows, and the next match.
- **Choices**: on the scorer and head referee tablets a choice is a row of buttons in the season pack's words, with Red and Blue for sides and None once, instead of a list that showed None twice and raw ids.
- **Send final**: when the match ends, the scorer tablet asks you to check each value, then Send final to the head referee. Send final works with nothing entered, because zero is an answer. The entry then locks while the head referee reviews it. If the head referee sends it back, the tablet says so and unlocks.
- **Scorer sign in**: a scorer tablet opened for a station says which one, for example "Sign in as the Red scorer".
- **Review heading**: the Matches heading counts the stations that sent final, then says the match is ready for the head referee to commit. It no longer stays on waiting for scorers.
- **Start**: Start says which tablets still need to sign in and which have gone to sleep, with when each was last seen.
- **End early**: End early asks first, on Matches and on practice matches, with Go back and End match. Stop the match, Stop All, and Emergency still never ask.
- **Official code**: the Official code box says what the code is for: to abort a match or correct a score.
- **Stopped match**: a stopped match shows the time left on its clock when it stopped, or Stopped with no time on a screen that joined later, never 0:00.
- **Head referee picker**: the match picker names each match, for example "Qualification 4, committed", and never shows its raw key. It shows only when there is more than one match to pick.
- **Practice dialog**: the practice dialog says once that every slot is optional.
- **Test card**: the test card labels each color swatch with its token and value, and labels the motion sweep with what a stutter means.

## 0.1.0-beta.4

Released 2026-12-21.

- **Scorer tablets**: a scorer tablet never drops an entry the desk did not take. A refused entry stays in a Not sent list with the desk's reason, Send again, and a two-tap Discard, and it survives a reload. Each match shows one status line: Saved, Waiting, Sent, or Refused. The tablet draws in place, so a tap lands on the button it started on, a menu stays open, and a typed count keeps its focus and number.
- **Scorer stations**: each scorer station binds to the one tablet that sends for it, and the claim lapses after 30 s of quiet. A second tablet is told another tablet has the station. The Matches row stays up while a match runs and is reviewed, says how many entries each tablet has waiting or not sent, and offers Free beside a station another tablet is waiting for.
- **Head referee**: the head referee panel holds its rebuild while a finger is down or a text box has focus, so taps land and a half-typed reason keeps its keyboard.
- **Live score**: the audience display, pit display, and scorer tablets show a live score during a match, and both tablets show the match clock and period. The pit deck shows each on-field score. The core writes the live score at most once a second per match, and never after a stop.
- **Schedule changes**: after publishing, an admin can swap a team in one match, mark or clear a no-show (counted as a zero by the season rules, or not counted, like a surrogate), withdraw a team from its remaining matches, and add a late team in the places of withdrawn teams and surrogates. Each change asks for a reason, goes in the event log with who made it, shows on Schedule with a Changed badge, and is in schedule-changes.csv. A commit says when a team is a no-show that counts as a zero. Screens show the new teams at once. Side sizes follow the program: 2 a side for FTC, 3 for FRC. Once alliance selection starts, the qualification schedule stays.
- **Ready check**: a Ready check on the Overview and as the last setup step lists what is set and what is missing, and it never blocks a start, Stop All, or Emergency. Setup also asks for crew codes. The Overview has a Now card with the match on the field and the next match.
- **Open screens here**: open any screen or tablet page from Join codes and the Overview. In the desktop app it opens in its own window, full screen on a second display and never over the main window, and the head referee panel opens there too. The status bar names the match on the field in all-in-one mode.
- **Alliances and playoffs**: in all-in-one mode, a new Alliances and playoffs page runs serpentine alliance selection from the rankings with captain promotion, declines, and undo. The season pack's bracket is scheduled and advanced from committed results, with tie replays. The audience display shows the alliances and the bracket, and playoff plates read "Red, alliance 1". FRC events can call in backup teams. `npm run demo -- --play-all` plays every qualification so selection can start at once. A correction that would change who won a playoff match is refused, because the bracket has already moved.

## 0.1.0-beta.3

Released 2026-12-21.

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
- **Match names**: fixes from the external UI audit. Sentences name a match "Qualification 4", "Practice 2", "Playoff 2-1", or "Final 1", and tables and the event bar chip say "Q4". A match's state reads in words (On the field, Running, Stopped, Waiting for a replay) as a badge on Matches, Schedule, and the event bar. Scores read "Red 48, Blue 39" with the winner in bold, then "Red wins" or "Tie", and sides show team names.
- **Official sign-in**: Abort, Set for replay, Score what was played, Unload for a stopped match, Start without every station, corrections, and requests for review ask for the Official code right under the button, on the core computer, and run as soon as the code is accepted. The Official stays signed in on this computer until midnight, and Matches has "Sign out Official". Stop All, Emergency, Disable, and team STOP never ask to sign in or confirm.
- **Matches**: a loaded match shows which scorer tablets are here. Start match is disabled with the reason beside it, and "Start without every station" shows only when a tablet is missing. A stopped match says how it stopped and who decides, and offers Set for replay, Score what was played, and Unload. A match waiting for a replay frees the field for the next match, and a stopped match that was unloaded loads again as a replay with fresh scorer entries. Each action answers with its own sentence, a refused action has Try again, and a commit whose backup failed says so.
- **Stop All**: the toast names the matches it stopped, and the event log records each stop and whether an Official decides what happens next.
- **Backups**: backups are on by default. Until you choose a folder they go to a folder on this computer, and Reports and Sources warn when the folder is on this computer or on the same drive as the event. A failed backup shows in the status bar.
- **Restore**: "Check this backup" opens "Restore from this backup?", which says what the backup holds and asks for the admin code. The restore runs only when you restart OpenArena from the staged banner. A crash or a restart on its own never runs it, and "Cancel the restore" drops it. A failed restore puts the event folder back.
- **Codes and sessions**: wrong codes lock one device, one network address, or, at 30 from the network, the door to the network for 10 minutes. This computer is never locked out by the network. Sessions end at midnight in the event's time zone, and a session with a match on the field is kept up to 2 hours more. A damaged codes file falls back to its backup copy; if neither reads, every door stays closed and the status bar says "Codes file unreadable".
- **Results and exports**: Results has a "Requests for review" section with Score stands and Score corrected, and rankings say "Rankings after Qualification 4" with team names and the pack's own tiebreakers. schedule.csv, results.csv, and corrections.csv have a match name column, and rankings.csv has team names and named tiebreaker columns.
- **Schedule**: a published schedule says it cannot be generated again, shows each match's state, and shows the Field column only with more than one field.
- **Sources**: a live source with nothing heard says "Ready, no data yet", the loop lag shows the worst in the last 10 minutes, and new rows show the codes file and the backup folder.
- **Join codes**: scorer codes name the scorer stations (red, blue, and field when the pack has field-wide entries) instead of driver stations.
- **Screens and tablets**: after an error a screen shows a restart notice under the emergency plate and waits longer between repeated restarts, and it never reloads while the emergency plate shows. The audience display holds a final score for 30 s (`?hold=` sets it per screen). The pit display lists matches on a field first, and three-team alliances fit on the plates. A scorer tablet starts fresh on a replay, and its station is locked while a match runs. Yes and No are two buttons. The head referee confirms a commit on a sheet with the scores and any disqualified teams.
- **Look**: text is never smaller than 12 px, pages fade in faster, Abort and other risky buttons no longer look like Stop All, and the event bar shows the match state as a badge with the clock in its own group.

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
