# Security

## Reporting a problem

Please report security problems privately, not in a public issue. Use GitHub's private vulnerability reporting on this repository: open the **Security** tab and choose **Report a vulnerability**. We aim to reply within 7 days.

If a problem could let a robot move when it should not, say so in the first line of the report. Those reports come first.

## What OpenArena is built to resist

OpenArena is a beta for in-house testing. Its threat model:

- **LAN only.** OpenArena serves pages and tablets on the event network only. It binds to this computer alone until an operator picks a network, and it serves nothing to the internet. It loads nothing from the internet either.
- **One admin code.** Every device signs in with one admin code, and the role it signs in as decides what it may do. No code works until a person sets it in setup. Setup suggests 2027, which is public, so change it on any network that others can join. Spaces at the ends of a code are ignored. Wrong codes are counted together across every sign-in: too many lock a device or an address for a while, and many from the network slow new devices down. The network then gets about 160 wrong codes in the first hour and about 95 an hour after that, from however many addresses. A new tablet with the right code still signs in at once, unless someone guesses from more than about 50 network addresses. Then it can take many tries, until that person is off the network. A device that is signed in, and the OpenArena computer, are never locked out by others. A four digit code can be guessed in a few days, so use a longer one on a network that others can join.
- **Read only toward field systems.** In linked mode, OpenArena reads the field system and never writes to it.
- **Privileged pages stay on this computer.** Until sign-in with codes lands, every page above the audience view answers only on the OpenArena computer itself.
- **Public feeds carry public events only.** Scorer entries, corrections, and robot-control events never leave the OpenArena computer.
- **An append-only event log.** Every change is logged before it takes effect. A damaged log is never rewritten; OpenArena starts a new log that names the old one.

## Robot control

FTC robot control in this beta is **experimental and unverified**. It has not passed bench tests B0 to B16, it is off by default, and it cannot be turned on until an admin sets the unverified switch with the admin code. It also cannot be turned on, and no bench test starts, while the admin code is still 2027 or another code that is easy to guess: fewer than 8 characters, a repeated or counted one, or common words with only numbers and signs added. Every start of OpenArena turns it off, so a restart, a restore, or opening another event never brings it back. Do not rely on it to keep anyone safe. Reports about it are welcome and come first.

## Supported versions

Only the latest beta release gets fixes.
