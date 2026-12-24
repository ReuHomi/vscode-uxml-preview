# Contributing

Thank you for helping. This extension shows Unity UI Toolkit files (`.uxml`, `.uss`) inside VS Code.
It is small on purpose, and this guide explains how we keep it that way.

## Where the project is going

The extension is a viewer. It reads files, watches them, opens the preview panel and shows what the
renderer reports. The rendering itself comes from [uxml-preview](https://github.com/ReuHomi/uxml-preview),
which we call the core.

We want the preview to be quick to open, correct about which files it found, and clear about what it could not draw.

We do not plan to add:

- **Rendering logic.** Parsing, styles, layout and position fixes belong to the core.
- **Editing.** No dragging, resizing or property editing. The extension does not write UXML or USS files.
- **Language features.** Syntax highlighting, USS validation and IntelliSense already exist in other extensions.

## Which repository?

| What you see | Where it goes |
|---|---|
| The picture differs from Unity and there is no warning | An issue in [uxml-preview](https://github.com/ReuHomi/uxml-preview/issues) |
| A control or property is missing, and the panel says so | Known. The core does not draw it yet |
| A file, image or font is not found, or the panel does not refresh | Here |
| Settings, commands, the toolbar or the diagnostics panel | Here |

Please do not correct the picture in this repository, even if the fix looks easy. The core's behavior was
measured in Unity, and a local fix would hide the real problem.

## Before you start

- **Small fix:** send the pull request.
- **New setting, command or panel feature:** open an issue first. Setting names, command names and the
  view type cannot change after release, so we decide them carefully.

## Set up

You need Node 22 and npm.

```bash
npm ci
npm test -- <test file>   # one test file
npm run verify            # package check, rule check, types and all tests
npm run build
```

`npm run verify` and `npm run build` must pass before you open a pull request.

## What good code looks like here

- **Keep it thin.** If a function needs a lot of calculation, ask whether the core should do it.
- **Say who disposes it.** Every `Disposable` (panel, watcher, listener, command) has a named owner in a comment.
  A watcher that outlives its panel fails without any error.
- **One place for each contract.** Message types live in `src/preview/protocol.ts`, and the content security
  policy lives in `src/preview/csp.ts`.
- **Show facts, not guesses.** Write "Searched 3 Resources folders and did not find <name>", not "This may
  be a built-in resource". Show the core's warnings in the core's own words.
- **Write the test first.** Then break the behavior on purpose and confirm that the test fails.
- **Leave pinned tests alone.** A pinned test says "do not edit the expectations" in its header. If you think
  one is wrong, open an issue with your evidence.
- **Three things look unused but stay:** the empty `states` argument, the diagnostics panel and the
  self-reference check in CI. `AGENTS.md` gives the reason for each.

## Your pull request

- Keep it to one topic. If you find another problem, mention it instead of fixing it in the same pull request.
- Say why the change is needed and what you did not check. If you tried it in VS Code, say on which system.
- In commit messages, explain why. The diff already shows what.
- AI tools are welcome. If you used them, say so. `AGENTS.md` holds the rules for coding agents, and
  most tools read it on their own. It is in Korean, but this guide covers what a contributor needs.
- A sign-off (`git commit -s`) is recommended, not required.
- Contributions use the repository license (Apache-2.0).

We want to accept good work. If only small points remain after review, the maintainer may merge your pull
request and fix them in a follow-up, so you do not have to go another round.
