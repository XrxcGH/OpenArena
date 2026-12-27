# Security

## Reporting a problem

Please report security problems privately, not in a public issue. Use GitHub's private vulnerability reporting on this repository: open the **Security** tab and choose **Report a vulnerability**. We aim to reply within 7 days.

If a problem could let a robot move when it should not, say so in the first line of the report. Those reports come first.

## What OpenArena is built to resist

OpenArena is a beta for in-house testing. Its threat model:

- **LAN only.** OpenArena serves pages and tablets on the event network only. It binds to this computer alone until an operator picks a network, and it serves nothing to the internet. The only thing it loads from the internet is its own updates: the app asks GitHub for the list of OpenArena releases and loads a newer installer from there. It sends no event data and no name of yours. Turn it off in **Settings**.
- **One admin code.** Every device signs in with one admin code, and the role it signs in as decides what it may do. No code works until a person sets it in setup. Setup suggests 2027, which is public, so change it on any network that others can join. Spaces at the ends of a code are ignored. Wrong codes are counted together across every sign-in: too many lock a device or an address for a while, and many from the network slow new devices down. The network then gets about 160 wrong codes in the first hour and about 95 an hour after that, from however many addresses. A new tablet with the right code still signs in at once, unless someone guesses from more than about 50 network addresses. Then it can take many tries, until that person is off the network. A device that is signed in, and the OpenArena computer, are never locked out by others. A four digit code can be guessed in a few days, so use a longer one on a network that others can join.
- **Read only toward field systems.** In linked mode, OpenArena reads the field system and never writes to it.
- **A certificate with limits.** Tablets install a root certificate that OpenArena made. Its key signs one working authority, in memory, and is never saved. See below.
- **Privileged pages stay on this computer.** The operator UI, and the routes for setup, event settings, teams, and robot control, answer only on the OpenArena computer itself. The one exception is the second desk, off by default: an operator turns it on with an admin code that is not easy to guess, and the operator UI then also opens over HTTPS on the event network, after a sign-in of its own. Networks, codes, certificates, restores, updates, other events, and starting robots stay on the OpenArena computer.
- **Public feeds carry public events only.** Scorer entries, corrections, and robot-control events never go out on them. Signed-in devices, such as the second desk and the head referee tablet, see what their role needs.
- **An append-only event log.** Every change is logged. It takes effect at once, and OpenArena confirms it only when it is on the disk. A change that the disk refuses is taken back, except a stop or an emergency: those always hold, and the desk says that they are not saved yet. A damaged log is never rewritten; OpenArena starts a new log that names the old one.

## The local certificate

Each tablet or screen installs one root certificate, made on the OpenArena computer. The root signs a working authority, and the working authority signs the certificate OpenArena serves with. The working authority is limited to private, link-local, and loopback IPv4 addresses and `localhost`, to servers, and to about 400 days, and it cannot make another authority.

**What was tested.** On an Android 17 emulator with Chrome 145, Android ignored the address limits and the end date on an installed root, and enforced them on a second-level authority. That is why the limits are on the working authority and the root's key is dropped. The chain OpenArena now makes was then checked on the same kind of emulator, with an app's own connection and web view: a private address opened, and a website name, a public address, and an expired working authority were refused. Chrome itself was not repeated with the final chain. OpenSSL and Node refuse the same three. **iPad, iPhone, Fire tablets, older Android, and physical devices were not tested.**

**If someone copies the working key** (`chain.pem`, `chain-copy.pem`, or `chain-previous.pem` in the `tls` folder), they cannot pose as a website to a device that enforces the limits, but they can pose as a device on a private address, such as a router's page, until the end date. They must also be on the same network.

**How the keys are kept.** They are plain files in the app's settings folder, never in an event folder, a backup, an export, or a log. On Windows, OpenArena opens the `tls` folder to this user, the system, and administrators only, whatever the folder above it grants. On other systems, only this user can open it. If the system refuses that change, such as on a drive with no file permissions, the folder keeps the protection it had. The keys are not encrypted, so any program this user runs can read them, and so can a copy of the user folder made by other software. The root's key exists only while the certificate is being made. OpenArena cannot wipe it from the computer's memory by force.

**Coming from beta 7 or older.** Those versions kept the key of the authority that tablets installed, `ca-key.pem`. Anyone with a copy could pose as any website to an Android tablet that has that certificate, even after its end date. A newer version deletes that key and its copy at its first start. It cannot find copies that other software made, such as a backup of the whole user folder, and deleting a file does not scrub the disk. **Remove the certificate named OpenArena local authority from every device.** That is what ends the risk.

If an event is on at that first start, the old key signs one last certificate and is then deleted, so tablets work through the event. That certificate ends a day after the event, and at most 21 days later. If the computer gets a new address before then, the new certificate takes over at once. For an event that has not started, the new certificate takes over right away, so tablets can be set up before it. The last certificate stays in the `tls` folder (`old-chain.pem`) after its end, in case the clock was wrong, and goes at the first start more than two weeks later. Nothing in that file can sign another certificate.

## Robot control

FTC robot control in this beta is **experimental and unverified**. It has not passed bench tests B0 to B16, it is off by default, and it cannot be turned on until an admin sets the unverified switch with the admin code. It also cannot be turned on, and no bench test starts, while the admin code is still 2027 or another code that is easy to guess: fewer than 8 characters, a repeated or counted one, or common words with only numbers and signs added. Every start of OpenArena turns it off, so a restart, a restore, or opening another event never brings it back. Do not rely on it to keep anyone safe. Reports about it are welcome and come first.

## Supported versions

Only the latest beta release gets fixes.
