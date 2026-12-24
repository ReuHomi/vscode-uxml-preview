# vscode-uxml-preview

A VS Code extension that renders `.uxml` and `.uss` files without the Unity Editor.
The npm package `uxml-preview` (the core) does the rendering. This repository reads and watches files, opens the webview and shows the core's result as it is.

These rules apply to every agent and person who works in this repository.
External contributors: read `CONTRIBUTING.md` first.

This file is the only copy of the rules. `CLAUDE.md` only imports it. Change the rules here.

## Commands

| Command | Use |
|---|---|
| `npm ci` | Install the dependencies |
| `npm run verify` | Self-reference check, rule file check, type check and all tests |
| `npm test -- <file>` | Run one test file |
| `npm run build` | Build the esbuild bundles |

A change is done when `npm run verify` and `npm run build` both pass.
Run `npm run build` before you package a VSIX. Packaging does not run the build for you.

## Absolute rules

1. **Do not add rendering logic.** Parsing, style calculation, layout and position fixes belong to the core.
2. **Do not copy core code.** Use the core only as an npm dependency. If the core needs a change, open an issue or a pull request there.
3. **Do not add editing.** This extension is a viewer. It does not write files.
4. **Stay out of the area of other extensions.** Do not add syntax highlighting, USS validation or IntelliSense. Do not use `createDiagnosticCollection`. Show diagnostics only inside the webview.
5. **Do not hide what could not be drawn.** Show fallback elements, unresolved paths and unsupported properties to the user.

## When the render looks wrong

Do not correct values in the extension. USS is not CSS, and the core settled the differences by measuring Unity.

| Cause | Sign | What to do |
|---|---|---|
| The core does not support the control or property | The core gives a warning | Check that the warning reaches the panel |
| A bug in the core | The picture differs without a warning | Open an issue in the core repository |
| A known difference | It is in `KNOWN_DIVERGENCES` | Show it as that item in the diagnostics panel |

## Three exceptions that must stay

The thinner this extension is, the better. Remove abstractions that nobody needs. The three items below look unused, but they are
intentional. Do not remove them. Code comments call them "ponytail exceptions".

### Exception 1: the state arguments

Keep `activeStates` and `states` as required arguments. Do not make them optional (`?`).
The core's state feature is complete. Only the UI for entering `states` is missing. Pass an empty map for `states` until that UI is decided.

### Exception 2: the diagnostics panel

This extension draws only a part of UXML. If it does not say what is missing, users trust a wrong picture. Do not reduce the diagnostics panel.

### Exception 3: the self-reference check in CI

If `package.json` has `exports` and its `name` equals the name of a dependency, Node silently loads this package instead of the core.
We reproduced this in an experiment. Do not remove `check:self-reference`.

## Code conventions

- Where you create a `Disposable`, write who disposes it. This covers the webview panel, `FileSystemWatcher`, message listeners, configuration listeners and `registerCommand`.
- Define the message types between the host and the webview only in `src/preview/protocol.ts`. Do not build messages by hand.
- Build the CSP only in `src/preview/csp.ts`. A mistake shows only as an empty screen.
- If you need a pure calculation, first ask whether it belongs to the core. `docs/code-conventions.md` lists the accepted cases. Get approval before you add one.
- Add a JSDoc header only to a function that is not self-evident. Use `Purpose`, `Deps/Effects`, `Ensures`, `Requires`, in that order.
- When the core or VS Code forces a choice, leave the reason in a comment.
- Show the core's warnings in the core's own words. Do not write new ones.
- In diagnostics, write confirmed facts and numbers. Do not guess the cause. Example: "Searched 3 Resources folders and did not find <name>"

## Identifiers that never change

Do not change the extension ID `reuhomi.vscode-uxml-preview`, the settings `uxmlPreview.*`, the commands `uxmlPreview.showPreview` and
`uxmlPreview.showPreviewToSide`, or the view type `uxmlPreview.panel`. A change silently breaks user settings and open panels.

## Working here

- Reply in the language of the user.
- Write rules and contributor documents in English. When you edit another document, keep its language.
- Change only what the task asks for. Report other problems and do not fix them.
- Write expected values before the implementation. Break the implementation and confirm that a new test fails.
- A test is pinned when its header says "do not edit the expectations" or "구현에 맞춰 기대값을 고치지 말 것". Do not edit it. If you think it is wrong, report the evidence.
- For each completion condition, name the test or check that proves it.
- If a result looks strange, check the measuring tool before the code.
- If three different approaches to one problem fail, stop and report. Say which layer blocks you: the extension, the core, the VS Code API or the measuring tool.
- Before you commit, read `git diff`. Confirm that no pinned test and no file outside the task changed.
- In commit messages, explain why. Do not use emoji.
- Do not add real names, email addresses or local paths to commits, pull requests or issues.
- Take accuracy numbers from `docs/accuracy.en.md` in the core repository, with their qualifiers. The number of cases with a reference value is not accuracy.

## Release

Work in this order: update the version and documents, commit, tag, package, verify, publish. Do not package uncommitted files.
Get the owner's approval before you merge, tag or publish. A registry does not accept the same version twice.

## Report format

Report in this order: what you did (one line for each file), tests (added, passed, failed, and the mutation check), what you found outside the scope,
what needs a decision, and what blocks you. Write "none" where there is nothing.
