# Security

## Reporting a problem

Please report security problems privately, not in a public issue. Use GitHub's private vulnerability reporting on this repository: open the **Security** tab and choose **Report a vulnerability**. We aim to reply within 7 days.

If a problem could let a robot move when it should not, say so in the first line of the report. Those reports come first.

## What OpenArena is built to resist

OpenArena is a beta for in-house testing. Its threat model:

- **LAN only.** OpenArena serves pages and tablets on the event network only. It binds to this computer alone until an operator picks a network, and it serves nothing to the internet. It loads nothing from the internet either.
- **One admin code.** Every device signs in with one admin code, and the role it signs in as decides what it may do. No code works until a person sets it in setup. Setup suggests 2027, which is public, so change it on any network that others can join. Wrong codes are counted together across every sign-in, and too many lock a device, an address, or the network out for a while.
- **Read only toward field systems.** In linked mode, OpenArena reads the field system and never writes to it.
- **Privileged pages stay on this computer.** The operator UI, and the routes for setup, event settings, teams, and robot control, answer only on the OpenArena computer itself.
- **Public feeds carry public events only.** Scorer entries, corrections, and robot-control events never leave the OpenArena computer.
- **An append-only event log.** Every change is logged before it takes effect. A damaged log is never rewritten; OpenArena starts a new log that names the old one.

## Robot control

FTC robot control in this beta is **experimental and unverified**. It has not passed bench tests B0 to B16, it is off by default, and it cannot be turned on until an admin sets the unverified switch with the admin code. It also cannot be turned on while the admin code is still 2027. Do not rely on it to keep anyone safe. Reports about it are welcome and come first.

## Supported versions

Only the latest beta release gets fixes.
