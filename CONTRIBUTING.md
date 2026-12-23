# Contributing to OpenArena

Thank you for helping. OpenArena is a beta for in-house testing, so expect things to move.

## Before you start

- Read the [Code of Conduct](CODE_OF_CONDUCT.md).
- For anything larger than a small fix, open an issue first so we can agree on the approach.
- Report security problems privately, as [SECURITY.md](SECURITY.md) says.

## Set up

You need Node.js 22 and npm on Windows, macOS, or Linux (the installer is Windows only for now).

```sh
npm install
npm run check:names
npm run typecheck
npm test
npm run build
```

`npm run dev` opens the desktop app with the operator UI's dev server. `npm run core` runs just the core.

## Rules for changes

- Keep `npm run typecheck`, `npm test`, and `npm run build` passing, and add tests with your change.
- Programs are data. Add a program profile or a season pack instead of code that branches on a program name.
- No people names or photos on any surface. Team numbers and team names only, plus pit locations while the host has the pit list turned on.
- Every line a volunteer sees says what happened and what to do, in plain words. Add it to the message catalog in `packages/domain/src/messages.ts`.
- Write American English with the Oxford comma, and no em or en dashes in docs or UI text.
- Robot control is safety work. A change to it needs tests against the fake Robot Controller and must never claim the feature is safe.

## Commit messages

One line, `KEYWORD: Sentence-case summary`, where KEYWORD is ADD, UPDATE, FIX, DOCS, BUILD, REMOVE, or MERGE. For example: `FIX: Keep the display standby line after a reconnect`.

## Sign your work (DCO)

OpenArena uses the [Developer Certificate of Origin](https://developercertificate.org/) instead of a contributor license agreement. Every commit in a pull request from an outside contributor must carry a sign-off line:

```
Signed-off-by: Your Name <you@example.com>
```

`git commit -s` adds it for you. A check on each pull request confirms it. By signing off, you certify that you wrote the change or have the right to submit it under the Apache License 2.0.
