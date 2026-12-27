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
- During an event an update waits by itself. Do not press **Update now** at an event unless the maintainers tell you to.
- Keep the first and last day of each event right. OpenArena uses them to know when an event is on, also when you close the event for the night.
- If OpenArena is gone after an update, run the file in `%APPDATA%\OpenArena\updates`, or download it again. Your events are safe.
- To stop updates, turn off **Update by itself**. That needs the admin code.
- Beta 11 and older cannot update themselves. Install the next version once by hand.

## Set up a new event

Do this before the event day. It is for an event that OpenArena scores (all-in-one).

1. On the **Events** list, press **New event**, then **Start setup**. If an event is open, use **File**, then **New event**.
2. Go through the steps: the admin code, whose event it is, the program and mode, the name and dates, the network, and the teams. Read the ready check, then press **Finish setup**.
3. Open **Teams** to add or change teams later. Finish the list before you make the schedule.
4. Open **Schedule**. Under **Make the schedule**, check the day's times. OpenArena works out how many matches fit and gives every team the same number. To choose the number yourself, open **Set the matches per team yourself**.
5. Read the draft and the lines that check it, then press **Publish this schedule**. If a line is marked Check, tick the box that says you read it first.

You cannot make the schedule again after you publish it. For a no-show, a withdrawal, a late team, or a swap, use **Change the schedule** on the same page.

## Place the teams in the pits

1. Open **Pits**. Under **Layout**, type the rows and columns and press **Save layout**. Add an area for a second room.
2. Press a pit to mark it as not for a team, such as a pit kept for inspection.
3. Press **Place every team at random**, or press a pit to put a team in it by hand. A team moved by hand is locked, so a new random draw leaves it there.
4. Press **Save a PDF to print** for a paper map. In a browser, press **Open a tab to print**.
5. To show each team's pit on the pit display, turn on **Show the pit list on the pit display**. Any device on the event network can then read the list.

## Start of an event day

1. Plug in the laptop and the event network, then open **OpenArena**.
2. If you see the **Events** list, sign in with the admin code if asked, then press **Open** on your event. To switch events later, use **File**, then **Open event**.
3. Check the mode badge. It says whether OpenArena scores the event (all-in-one) or a field system does (linked). This beta cannot read a field system, so in linked mode screens show no matches, schedule, or scores.
4. Open **Overview** and read the **Ready check** card. Fix each row marked to check.
5. Open **Reports and backup** and set the USB backup (next section).
6. Open **Join codes**. Open the audience display, field timer, and pit display, and scan the codes with the tablets. Each tablet asks for the admin code. The page it opened decides whether it signs in as a scorer or as the head referee.
7. If OpenArena shows a **Restart** notice, press **Restart OpenArena now** between matches.
8. In all-in-one mode, run a practice match: **Event** menu, then **Start a practice match**. It does not count toward rankings.

During the day:

- **Lunch or a delay:** **Event** menu, then **Show a status card…**. Pick the kind, add a line and a return time if you like, and press **Show card**. Press **Clear card** at the top of the window when you resume.
- **Emergency:** press **Emergency** on the top bar. The banner stays on the audience display, field timer, pit display, and tablets until someone clears it. The front page and the test card do not show it, so do not leave a public screen on those.

## Use a second desk

A second computer on the event network can open the desk too, such as a laptop at the scorer table.

1. On the OpenArena computer, open **Displays**, find **Second desk**, type the admin code, and turn the switch on. OpenArena refuses while the admin code is 2027 or easy to guess.
2. On the second computer, set up the certificate once, as on a tablet. Then open the address on the card. It starts with https and ends with /app/.
3. Give this desk a name, type the admin code, and press **Sign in**.

**Displays** lists every second desk by its name. Press **Sign out** to end one. Turning the switch off ends all of them at once.

- Where a second desk says **Do this on the OpenArena computer.**, go there. That is so for networks and the port, the admin code and the PIN, certificates, restores and the backup folder, opening or deleting an event, a restart, updates, and starting robots.
- **Stop All** and **Emergency** work on the second desk. When its sign-in ends, they go on working on that page for 10 minutes, unless the core restarts in that time. After that, use the OpenArena computer.
- Turn the switch off when nobody uses the second desk any more. It stays on after a restart.

## Stop a match

**If a robot must stop, press the red button first and talk after.** It works at once, asks nothing, and needs no code.

- **The red button** is at the far right of the top bar on every page: **Stop All**, or **Stop match** at an event where OpenArena does not control the robots. It stops the match on every field. A desktop key can do the same: set it on **Field tools**, in the **Stop All key** card (**Stop match key** at an event with no robot control).
- **The head referee** has the same button on the tablet.
- **OpenArena may not reach the robots.** At an FRC event, and at an FTC event without robot control, the button stops the match and the clock, not the robots. Tell every drive team to stop its robot, with its own Driver Station.
- **If the page says that OpenArena is not answering,** no press is confirmed. Stop the robots by hand.
- **End early** is for a match that is over before its time. It asks first, then scores what was played.
- **Abort** stops the match without a score. It asks for an Official sign-in.

After a stop, **Matches** shows who stopped the match and when. The head referee decides what comes next. When the desk has that job, the choices are on **Matches**:

- **Set for replay:** the match is played again. The first try stays in the log.
- **Score what was played:** the match goes to review with the values entered so far.
- **Unload:** the match goes back to the schedule. Load it again later.

## Scores and results

- **From the match to the screens:** each scorer presses **Send final to the head referee**. The head referee checks the score and presses **Commit score**. The desk then presses **Post** on **Matches**, or **Post and load** when the next match is ready. Screens show the final score only after that.
- **A recount:** the head referee sends the match back with **Send back to scorers**. If a scorer then sends another value than the one the head referee set, the head referee panel lists it under **Differences**. Tap the value that counts. The match cannot be committed before that.
- **Drop:** the panel lists each value the head referee set. Press **Drop** next to one to let the scorer's value count again. If no scorer sent one, it counts as zero.
- **Correct a committed score:** press **Correct score** on **Matches**, or open **Results and rankings** and find **Correct a committed score**. Pick the match, change the values, type a reason, and press **Correct the score**. It asks for the admin code. The old result stays in the log, and the rankings follow the new one.
- **Disqualify a team, or take it back, after the commit:** use the same form. Press **Disqualify** or **Take back** next to the team. Read what it changes before you press **Correct the score**.
- **A ranking bonus or the event level was wrong:** before the first result, change it on **Event** with the head referee. After it, open **Results and rankings** and press **Count again**. Pick what was wrong. The number can only go back to the official one. Read which ranks change, and type a reason. The event lead types the admin code, and the head referee types their PIN there or presses **YES** on their own tablet. Both must answer within 30 minutes, and never while a match runs. Scores and winners stay. Then tell the teams.
- **Results are lost:** if the event log is damaged and no backup has the results, press **They are lost** on the red notice. The event lead and the head referee both say yes, the same way. **Keep the warning** changes nothing, and matches can go on.

## Alliances and playoffs

1. Commit and post every qualification match, then open **Alliances and playoffs**.
2. **Roll call:** every team starts as **NOT ASKED**. Tap a team when its representative stands at the field. For a team that has left the event, press **LEFT**, then **YES, IT LEFT**. **PAGE THESE TEAMS** shows the missing teams on the screens. Selection cannot start before every team is here or has left.
3. On **Alliances** and **Pick clock**, check the number of alliances, the teams in each, and the times. **START SELECTION** locks the alliance settings.
4. Press **START CLOCK**, tap the invited team, then press **JOINS** or **SAYS NO**. When the time is up, **SKIP** goes to the next alliance, and OpenArena asks the skipped one again after that pick. **UNDO** takes back the last step.
5. Press **FINISH**, then **PUBLISH THE BRACKET**. The winner of each match moves on by itself.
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

A backup holds the event log, the event settings, and the team list. It does not hold the admin code, network choices, the security certificate, or the exports.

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
5. In **Backup folder to restore**, type the event's backup folder, such as `E:\OpenArena\openarena-backup-shop-scrimmage`. Press **Check this backup**.
6. Read the date in the dialog. On a new laptop, a note that the backup is for another event is expected: it names your real event. If the dialog says **Missing after the restore**, the open event has scores or changes that the backup does not. Go on only if you want the older state (see the next section). Type the admin code and press **Prepare the restore**.
7. Press **Restart now and restore**. Use that button. If OpenArena restarts any other way, the restore does not run, and you prepare it again.
8. The head referee opens **Matches** and presses **Confirm the next match is** (the match it names). Nothing starts until then. Check the results and schedule against your paper records, because anything entered after the last backup is not there.
9. Set the USB backup folder again (see above).
10. Set up each tablet and screen again. The new laptop has a new address and certificate, so open **Displays** and follow **Set up each device once**, then use **Join codes**.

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
- **Cannot write to its event folder.** Check that the disk is not full and that the folder is not read only. Then close OpenArena and open it again.
- **Could not start, or stopped 3 times in 10 minutes.** Close the OpenArena window and press **Stop OpenArena** if asked. Restart the laptop and open OpenArena again.
- **Still failing.** Move to another laptop with your USB backup, and run the matches on paper until it is up.

Do not delete or edit anything in the event folders. They are in your Documents folder, under `OpenArena\events`, one folder per event. To remove an old event, press **Delete** next to it in the **Events** list, or in **File**, then **Open event**. The box says what goes and when the last backup was made, and asks for the admin code. Backups are kept. A row marked **Kept from before the restore** can hold results that the restored event does not have, so read the section above before you delete it.

To report the problem, send the maintainers the sentence you wrote down and the `logs` folder from the event's folder. Do not send the `machine` folder from the app's data (`%APPDATA%\OpenArena`): it holds the admin code (scrambled) and the certificate keys.
