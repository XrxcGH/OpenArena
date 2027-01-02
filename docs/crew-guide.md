# OpenArena crew guide

For the volunteers who run the OpenArena computer. OpenArena is a beta for in-house testing, so keep a paper fallback for scores.

## Before you leave for the event

- Install OpenArena from the latest release. Releases are not signed yet, so Windows warns on first run. The [README](../README.md#install) says how to check the file.
- Copy the same installer to a USB drive, so a second laptop can be set up with no internet.
- Setup asks for one admin code, and every device signs in with it. It starts as 2027. Keep that, or type your own. Everyone can look up 2027, so type your own if others can join the network. Tell it only to the crew, because anyone who has it can sign in as any role.
- To change the code later, open **Roles and access** and press **Change code**. It takes the current code and signs out every other device.

## Updates of OpenArena

OpenArena updates itself. You can see how on the **Settings** page, under **Updates**.

- Connect the laptop to the internet a day or more before the event, open OpenArena, and wait until **Updates** says **Up to date** or **Ready**.
- If it says **Ready**, close OpenArena while the laptop is online, and leave it on. The update installs, and OpenArena opens again in about a minute.
- During an event, and while a tablet is connected, an update waits by itself. Do not press **Update now** at an event unless the maintainers tell you to.
- Keep the first and last day of each event right. OpenArena uses them to know when an event is on, also when you close the event for the night.
- If OpenArena is gone after an update, run the file in `%APPDATA%\OpenArena\updates`, or download it again. Your events are safe.
- To stop updates, turn off **Update by itself**. That needs the admin code.
- Beta 11 and older cannot update themselves. Install the next version once by hand.

## Set up a new event

Do this before the event day. It is for an event that OpenArena scores (all-in-one).

1. On the **Events** list, press **New event**, then **Start setup**. If an event is open, use **File**, then **New event**.
2. Go through the steps: the admin code, whose event it is, the program and mode, the name and dates, the network, and the teams. Read the ready check, then press **Finish setup**.
3. Open **Teams** to add or change teams later. Finish the list before you make the schedule.
4. Make the schedule. To plan the whole day with lunch, breaks, and awards, use **Day plan** (next section) and skip steps 4 and 5. For the matches only, open **Schedule**. Under **Make the schedule**, check the day's times. OpenArena works out how many matches fit and gives every team the same number. To choose the number yourself, open **Set the matches per team yourself**.
5. Read the draft and the lines that check it, then press **Publish this schedule**. If a line is marked Check, tick the box that says you read it first.

You cannot make the schedule again after you publish it. For a no-show, a withdrawal, a late team, or a swap, use **Change the schedule** on the same page.

## Plan the day

1. Open **Day plan** and answer the six questions: how many teams, how many days and their times, when lunch is, the playoffs and the selection, fun matches, and awards. **Use the N in the team list** fills in the number of teams. **More** has the time between matches and other times.
2. Press **Make my day**. Each day gets its own tab.
3. On a day's tab, tap a block to change its length or time, to move it with **Earlier** or **Later**, or to remove it. **Add** puts in a break, a ceremony, practice, or a block of your own.
4. If teams get fewer matches than you want, press **See ways** and **Choose** one. **Undo** takes back the last change.
5. On **Breaks and awards**, set the minutes of each playoff break, and add each award with its name and place. With no playoffs the tab is called **Awards**.
6. Press **Make the schedule**. The number of teams in the plan must be the number in the team list. Press **See the matches** to read them. If you change the plan after this, press **Make it again**.
7. Press **Publish the schedule**. If a check failed, read it first. You can then still publish.
8. Open **Print** for the match schedule, the day plan, the playoff schedule, and the award order. Two copies of a page can differ: use the one with the higher plan number.

After you publish, the teams, the days, and the first match of each day stay as they are. A block that has started cannot change. To play a fun match with robots, turn its kind on under **Crowd**, then press **Load a fun match** at the desk. Human player matches only get their time in the plan; OpenArena does not run them yet.

## Place the teams in the pits

1. Open **Pits**. Under **Layout**, type the rows and columns and press **Save layout**. Add an area for a second room.
2. Press a pit to mark it as not for a team, such as a pit kept for inspection.
3. Press **Place every team at random**, or press a pit to put a team in it by hand. A team moved by hand is locked, so a new random draw leaves it there.
4. Press **Save a PDF to print** for a paper map. In a browser, press **Open a tab to print**.
5. To show each team's pit on the pit display, turn on **Show the pit list on the pit display**. Any device on the event network can then read the list.

## Set up the referee crew

With a crew, each referee and scorer has a tablet with a place of its own. Without one, scoring works with the scorer and head referee pages only.

1. Open **Crew** and press **Start with the full crew**. Each press on this page saves at once.
2. Check the rows. **Crew** is the number of tablets, or **Desk only**. **Head referee** is **On a tablet** or **At the desk**. **A tablet is missing** says whether a match may start without one: **Do not start** or **Ask the desk**.
3. Choose the **Foul record** before the first match, also before a practice match. It is locked after that.
4. Next to **Head referee PIN**, press **Set the PIN**. This works on the OpenArena computer only and needs the admin code. The PIN cannot be the admin code. Tell it to the head referee only.
5. Set up the certificate on each tablet: **Displays**, **Set up each device once**.
6. Under **Tablets**, press **Join code** on a place and scan the code with the tablet for that place. A code is for one tablet, and a new code ends the old one.
7. On the **HEAD REFEREE** card, press **Open on a tablet** and scan the code. Sign in as head referee with the admin code, then type the PIN and press **START**.
8. Run a practice match with the whole crew.

To change a tablet, press **Free** on its place, then give the new tablet a **Join code**. Change the crew and the places between matches only.

**Who stands where.** Referees change places after a match is posted, as often as you set it. Each tablet shows **YOU STAND AT** and the next place, so look at it before each match. The head referee does not move.

- On the head referee's tablet, press **PLACES**. Tap two places to swap them. **MOVE IN QUALIFICATION** and **MOVE IN PLAYOFFS** set how often places move, and **DIRECTION** sets which way.
- When the head referee is at the desk, the same settings are on **Crew**, under **Who stands where**.

## Start of an event day

1. Plug in the laptop and the event network, then open **OpenArena**.
2. If you see the **Events** list, sign in with the admin code if asked, then press **Open** on your event. To switch events later, use **File**, then **Open event**.
3. Check the mode badge. It says whether OpenArena scores the event (all-in-one) or a field system does (linked). This beta cannot read a field system, so in linked mode screens show no matches, schedule, or scores.
4. Open **Overview** and read the **Ready check** card. Fix each row marked to check.
5. Open **Reports and backup** and set the USB backup (next section).
6. Open **Join codes**. Open the audience display, field timer, and pit display, and scan the codes with the tablets. Each tablet asks for the admin code. The page it opened decides whether it signs in as a scorer or as the head referee. With a referee crew, take the codes for referees and scorers from **Crew** instead.
7. If OpenArena shows a **Restart** notice, press **Restart OpenArena now** between matches.
8. In all-in-one mode, run a practice match: **Event** menu, then **Start a practice match**. It does not count toward rankings.

During the day:

- **Lunch or a delay:** **Event** menu, then **Show a status card…**. Pick the kind, add a line and a return time if you like, and press **Show card**. Press **Clear card** at the top of the window when you resume.
- **Emergency:** press **Emergency** on the top bar. The banner stays on every public screen and tablet until someone clears it. To change it, press **Emergency** again, choose the new one, and press **Change banner**. If OpenArena does not answer, tell people by voice: the desk keeps sending the banner, and **Take it back** ends that. The banner also stops a robot that OpenArena drives, and clearing the banner does not start it again. Load a new match on its page first. If nothing was started on the robot yet, press **Robot is on the field** again instead. The match and its clock go on. Every other robot is stopped by its own drive team, so press **Stop All** too when everything must stop.

## When the day runs late

1. Open **Day plan**, then **Today**. It says how many minutes late the field is.
2. Wait until the match on the field ends, then read **Ways to go on**. You can keep going, play fewer fun matches, make breaks and awards shorter, or end later.
3. Press **Choose** on one and check the new times.
4. Press **Publish new times**, or **Put it back**. The screens can show ABOUT times as soon as the field is late. The times teams were given change only when you publish.
5. Print the new pages and tell the teams.

No match is dropped or starts earlier than its published time, and lunch keeps its length.

## Use a second desk

A second computer on the event network can open the desk too, such as a laptop at the scorer table.

1. On the OpenArena computer, open **Displays**, find **Second desk**, type the admin code, and turn the switch on. OpenArena refuses while the admin code is 2027 or easy to guess.
2. On the second computer, set up the certificate once, as on a tablet. Then open the address on the card. It starts with https and ends with /app/.
3. Give this desk a name, type the admin code, and press **Sign in**.

**Displays** lists every second desk by its name. Press **Sign out** to end one. Turning the switch off ends all of them at once.

- Where a second desk says **Do this on the OpenArena computer.**, go there. That is so for networks and the port, the admin code and the PIN, certificates, restores and the backup folder, opening or deleting an event, a restart, updates, and starting robots.
- **Stop All** and **Emergency** work on the second desk. When its sign-in ends, they go on working on that page for 10 minutes. After that, use the OpenArena computer.
- Turn the switch off when nobody uses the second desk any more. It stays on after a restart.

## Stop a match

**If a robot must stop, press the red button first and talk after.** It works at once, asks nothing, and needs no code.

- **The red button** is at the far right of the top bar on every page: **Stop All**, or **Stop match** at an event where OpenArena does not control the robots. **Stop All** stops the match on every field, and every robot that OpenArena drives. **Stop match** stops the match and the clock on every field. A desktop key can do the same: set it on **Field tools**, in the **Stop All key** card (**Stop match key** at an event with no robot control).
- **STOP MATCH** on the head referee's tablet stops only the match on the head referee's field, and a robot that OpenArena drives in that match. A match on another field goes on. To stop every field, use the red button at the desk.
- **With two fields and robot control on**, choose the robot's own match on the **Robot control** page, then press **New match**. Until you do, a stop on either field stops the robot. Never choose the match of the other field: a stop on the robot's own field would then not stop it.
- **EMERGENCY** on a referee or scorer tablet calls the desk. It does not stop the match. At the desk, press **Answer** and go there.
- **OpenArena may not reach the robots.** At an FRC event, and at an FTC event without robot control, the button stops the match and the clock, not the robots. Tell every drive team to stop its robot, with its own Driver Station.
- **If the page says that OpenArena is not answering,** no press is confirmed. Stop the robots by hand.
- **End early** is for a match that is over before its time. It asks first, then scores what was played.
- **Abort** stops the match without a score. Like **End early**, it also stops a robot that OpenArena drives in that match. Tell the drive teams to stop all other robots.

After a stop, **Matches** shows who stopped the match and when. The head referee decides what comes next. On a head referee tablet of a crew, the choices are **REPLAY...** and **SCORE WHAT WAS PLAYED**. When the desk has that job, the choices are on **Matches**:

- **Set for replay:** the match is played again. The first try stays in the log.
- **Score what was played:** the match goes to review with the values entered so far.
- **Unload:** the match goes back to the schedule. Load it again later.

## Score a match with a referee crew

**Referees**

1. During the match, tap the team if you know it, then **MINOR** or **MAJOR** under the alliance that made the foul. **+ RULE** adds the rule, and **UNDO** takes back the last tap. Some places also tap climbs.
2. After the match, read your list. **ADD FOUL** adds one, and **CHANGE** corrects one.
3. Give a thumb. **READY** means your calls are right. **TALK FIRST** means you need the head referee, so walk over.

**Scorers** check their count after the match and press **DONE**.

If a tablet loses its link, keep going. It keeps your calls and sends them later.

**Head referee**

1. For a card, press **CARD**. Pick the team, the color, and the rule, then press the button that names the card. A second yellow is a red. Only the head referee gives cards.
2. After the match, look at the thumbs. Talk to everyone on **TALK FIRST**, then press **WE TALKED**. **GO WITHOUT** goes on without a person who does not answer.
3. Where two counts differ, tap the right one or press **TYPE**. For a missing number, press **TYPE** or **ZERO**.
4. Read the fouls to the end of the list. If there are none, press **NO FOULS IS RIGHT**.
5. Press **SUBMIT TO DESK**. **BACK TO REVIEW** takes it back. If anything changes after that, look again and submit again.

**Desk**

1. On **Matches**, wait for the head referee. With a crew there is no **Commit score**: the post saves the score.
2. If there is a yellow or red card, read the lines under **Read this aloud** to the audience, word for word. Then press **Card announced**. You cannot post before that.
3. Press **Post**, or **Post and load** when the next match is ready.
4. If something is wrong, press **Send back**, pick **Wrong card**, **Wrong score**, or **Other**, and press **Yes, send it back**.

**A wrong card after the score is posted:** OpenArena cannot take the card back. If the card was red, correct the score: press **Take back** next to each team it disqualified, then **Correct the score**. The card still counts later: the next yellow card for that team or alliance becomes a red. If the head referee decides that the first card was wrong, give a **WARNING** instead of that yellow, and write it down.

**When the head referee is at the desk,** press **Open the review** on **Matches** and do the same steps there. The head referee types their PIN for each card.

**When the head referee's tablet stops working:**

- Use another tablet. On **Crew**, press **Use another tablet** and scan the code. Sign in, type the PIN, and press **TAKE OVER HERE**.
- Or take the job over at the desk. On **Matches**, press **Take over here…**. The head referee types the PIN and presses **Yes, take over**. The button shows when a match was stopped, or when something waits for the head referee. To give the job back, type the PIN on the tablet.
- To keep the job at the desk for the rest of the event, set **Head referee** to **At the desk** on **Crew**, between matches. If the head referee's tablet is gone after a match, you can do it before that match is posted too.

## Scores and results

The first three points are for an event without a referee crew. With one, use the section above.

- **From the match to the screens:** each scorer presses **Send final to the head referee**. The head referee checks the score and presses **Commit score**. The desk then presses **Post** on **Matches**, or **Post and load** when the next match is ready. Screens show the final score only after that.
- **A recount:** the head referee sends the match back with **Send back to scorers**. If a scorer then sends another value than the one the head referee set, the head referee panel lists it under **Differences**. Tap the value that counts. The match cannot be committed before that.
- **Drop:** the panel lists each value the head referee set. Press **Drop** next to one to let the scorer's value count again. If no scorer sent one, it counts as zero.
- **Correct a committed score:** press **Correct score** on **Matches**, or open **Results and rankings** and find **Correct a committed score**. Pick the match, change the values, type a reason, and press **Correct the score**. It asks for the admin code, and at an event with a crew the head referee types their PIN. The old result stays in the log, and the rankings follow the new one.
- **Disqualify a team, or take it back, after the commit:** use the same form. Press **Disqualify** or **Take back** next to the team. Read what it changes before you press **Correct the score**.
- **A ranking bonus or the event level was wrong:** before the first result, change it on **Event** with the head referee. After it, open **Results and rankings** and press **Count again**. Pick what was wrong. The number can only go back to the official one. Read which ranks change, and type a reason. The event lead types the admin code and presses **Yes**. Then the head referee types their PIN there and presses **Yes**, or presses **YES, COUNT AGAIN** on their own tablet. Both must answer within 30 minutes, and never while a match runs. Scores and winners stay. Then tell the teams, or press **Show it on the screens**.
- **Results are lost:** if the event log is damaged and no backup has the results, press **They are lost** on the red notice. The event lead and the head referee both say yes, the same way. On the tablet the button is **YES, THEY ARE LOST**. Then enter the lost matches again from paper. **Keep the warning** changes nothing, and matches can go on.

## Alliances and playoffs

1. Commit and post every qualification match, then open **Alliances and playoffs**.
2. **Roll call:** every team starts as **NOT ASKED**. Tap a team when its representative stands at the field. For a team that has left the event, press **LEFT**, then **YES, IT LEFT**. **PAGE THESE TEAMS** shows the missing teams on the screens. Selection cannot start before every team is here or has left.
3. On **Alliances** and **Pick clock**, check the number of alliances, the teams in each, and the times. **START SELECTION** locks the alliance settings.
4. Press **START CLOCK**, tap the invited team, then press **JOINS** or **SAYS NO**. When the time is up, **SKIP** goes to the next alliance, and OpenArena asks the skipped one again after that pick. **UNDO** takes back the last step.
5. Press **FINISH**, then **PUBLISH THE BRACKET**. It asks first, because it cannot be undone: the alliances are set, and no team can be put back. The winner of each match moves on by itself.
6. In alliances of 4, set who sits out under **Who plays the next match**: tap two teams to swap them. All 4 teams carry the cards and the result.

The pick clock sounds on the audience screen only after somebody clicks that screen once.

If a correction changes who won a playoff match, OpenArena says so and asks you to confirm. The bracket then follows the corrected result.

- If a later match is already loaded because of the old result, unload it first, then correct the score again.
- If a later match has already started because of the old result, OpenArena does not apply the correction. Write down the correct score, record a request for review on **Results and rankings**, and tell the event lead.
- If the page says that the bracket has not followed a result, press **Update the bracket** before you load the next match.

## Back up to a USB drive

OpenArena backs up after every committed score and every 5 minutes. Until you pick a folder, backups stay on this laptop, which does not help if the laptop breaks.

1. Plug in the USB drive and note its letter, such as `E:`.
2. Open **Reports and backup**. Sign in with the admin code if asked.
3. In **Backup folder**, type a folder on the drive, such as `E:\OpenArena`. In **Name for this folder**, type `USB drive`.
4. Press **Set backup folder**. A first backup is written right away, into a folder named `openarena-backup-` followed by the event key.
5. Check the page now and then for **Last good backup**. Before you unplug the drive, press **Back up now** and wait for **Backup written**.

A backup holds the event log, the event settings, and the team list. It does not hold the admin code, the head referee PIN, network choices, the security certificate, or the exports.

## Set up tablets again after a certificate change

OpenArena makes a new security certificate about once a season. It warns a month before, if you open OpenArena in that month, and does not change it during an event while the old one still works. Coming from beta 7 or older also needs a new one. Until a tablet is set up again, it refuses to connect or shows a warning.

1. Open **Displays** and find **Set up each device once**. If OpenArena made a new certificate, a note there says so.
2. On each tablet, follow the steps for its kind. Check that the certificate name and fingerprint match the screen.
3. On the same tablet, remove the old certificate:
   - **Android:** Settings, Security, Encryption and credentials, Trusted credentials, **User**. Pick the old OpenArena certificate, then **Uninstall**.
   - **iPad:** Settings, General, VPN and Device Management. Pick the old OpenArena profile, then **Remove Profile**.
   - **Fire:** in Settings, search for "credentials", open Trusted credentials, **User**, and remove the old OpenArena certificate.
4. Open the scoring page on the tablet to check it. **Displays** lists the address of each device that tried and refused the certificate. It cannot list a tablet that has not tried yet, so check every one.
5. Press **Every device is set up**. The note stays until you do.

The menu names differ between devices. The iPad and Fire steps have not been checked on a real device.

**Updating from beta 7 or older before an event:** tablets set up before stop working at once, even if the event is only days away. Set up each one again before the event.

**Updating from beta 7 or older on an event day:** tablets keep working until the event is over. The note on **Displays** gives the date. Keep the laptop on the same network: a new or changed network address ends the old certificate early, and every tablet then needs setup. After the event, start OpenArena again and set up each tablet.

## After the event

1. Open **Reports and backup** and press **Back up now**. Wait for **Backup written**.
2. Remove the OpenArena certificate from every borrowed or personal tablet and phone. The steps for each kind are in step 3 of the section above. Tablets the event owns can keep the current certificate for next time.
3. Close OpenArena. Keep the laptop's OpenArena settings folder private: it holds the key behind the current certificate.

## Move to another laptop

Use this when the event laptop is broken or has to leave. You need the USB drive with the backup.

**Do not set the USB drive as the backup folder on the new laptop until the restore is done.**

1. If the old laptop still works, press **Back up now** on it, wait for **Backup written**, then close OpenArena there. Only one laptop should run the event.
2. Install OpenArena on the new laptop and open it.
3. Press **New event**, then **Start setup**, and finish the setup steps. These are placeholders that the restore replaces, except the admin code and the network, which stay with this laptop. Use the same admin code as before. Pick the event network. You can skip the teams.
4. Plug in the USB drive. Open **Reports and backup** and find **Restore from a backup**.
5. In **Backup folder to restore**, type the event's backup folder, such as `E:\OpenArena\openarena-backup-shop-scrimmage`. Press **Check this backup**. If there is also a folder whose name ends in `-2` or a higher number, check each one and take the one with the newest date.
6. Read the date in the dialog. On a new laptop, a note that the backup is for another event is expected: it names your real event. If the dialog says **Missing after the restore**, the open event has scores or changes that the backup does not. Go on only if you want the older state (see the next section). Type the admin code and press **Prepare the restore**.
7. Press **Restart now and restore**. Use that button. If OpenArena restarts any other way, the restore does not run. It stays prepared, so open **Reports and backup** and press the button. The button may wait for up to a minute while OpenArena compares the backup with the open event. If it says that it could not compare them, you can still restore. Then check the results against the paper score sheets.
8. The head referee opens **Matches** and presses **Confirm the next match is** (the match it names). Nothing starts until then. Check the results and schedule against your paper records, because anything entered after the last backup is not there.
9. Set the USB backup folder again (see above).
10. Set up each tablet and screen again. The new laptop has a new address and certificate, so open **Displays** and follow **Set up each device once**, then use **Join codes**. With a referee crew, set the head referee PIN again on **Crew**, and give each place a new **Join code** there.

## After a restore: two rows for one event

A restore keeps the event as it was before, in a folder of its own. In the **Events** list and in **File**, then **Open event**, that row is marked **Kept from before the restore**. It is often the same event with newer results than the backup.

- Each of the two rows says how many matches have scores. The marked row also has the time of the restore.
- To go on from the backup, open the row without the mark. This is the event the restore opened.
- If the marked row has scores you need, open that one instead. The window then says **KEPT COPY**, so you know which one is open.
- Use only one of them from then on. What you enter in one is not in the other.
- Do not delete the marked row until you are sure that the other one has every result.

## When the core will not start

The core is the part of OpenArena that runs the event. The window says what is wrong. Write that sentence down first.

- **The core stopped and is restarting.** Wait. Screens keep their last picture. It restarts on its own.
- **Port in use.** A box offers the next free port. Press **Use port** and the number. Tablets then need the new address from **Displays**.
- **Another OpenArena already has this event open.** Only one OpenArena can run an event. Close the other window, then open OpenArena again. If you cannot find it, restart the laptop.
- **Cannot write to its event folder.** Check that the disk is not full and that the folder is not read only. OpenArena tries again every 5 seconds, so leave this window open.
- **Could not start, or stopped 3 times in 10 minutes.** Close the OpenArena window and press **Stop OpenArena** if asked. Restart the laptop and open OpenArena again.
- **Still failing.** Move to another laptop with your USB backup, and run the matches on paper until it is up.

Do not delete or edit anything in the event folders. They are in your Documents folder, under `OpenArena\events`, one folder per event. To remove an old event, press **Delete** next to it in the **Events** list, or in **File**, then **Open event**. The box says what goes and when the last backup was made, and asks for the admin code. Backups are kept. A row marked **Kept from before the restore** can hold results that the restored event does not have, so read the section above before you delete it.

To report the problem, send the maintainers the sentence you wrote down and the `logs` folder from the event's folder. Do not send the `machine` folder from the app's data (`%APPDATA%\OpenArena`): it holds the admin code (scrambled) and the certificate keys.
