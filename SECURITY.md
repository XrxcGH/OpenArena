# Security

## Reporting a problem

Please report security problems privately, not in a public issue. Use GitHub's private vulnerability reporting on this repository: open the **Security** tab and choose **Report a vulnerability**. We aim to reply within 7 days.

If a problem could let a robot move when it should not, say so in the first line of the report. Those reports come first.

## What Fieldside is built to resist

Fieldside is a beta for in-house testing. Its threat model:

- **LAN only.** Fieldside serves pages and tablets on the event network only. It binds to this computer alone until an operator picks a network, and it serves nothing to the internet. It loads nothing from the internet either.
- **No default codes.** Fieldside ships with no codes. Every role's code is set at first run, and codes that are too short or too easy to guess are refused.
- **Read only toward field systems.** In linked mode, Fieldside reads the field system and never writes to it.
- **Privileged pages stay on this computer.** Until sign-in with codes lands, every page above the audience view answers only on the Fieldside computer itself.
- **Public feeds carry public events only.** Scorer entries, corrections, and robot-control events never leave the Fieldside computer.
- **An append-only event log.** Every change is logged before it takes effect. A damaged log is never rewritten; Fieldside starts a new log that names the old one.

## Robot control

FTC robot control in this beta is **experimental and unverified**. It has not passed bench tests B0 to B16, it is off by default, and it cannot be turned on until an admin sets the unverified switch with the admin code. Do not rely on it to keep anyone safe. Reports about it are welcome and come first.

## Supported versions

Only the latest beta release gets fixes.
