# Backlog

## The canvas setting creates a file in the user's project

- The viewer creates `.vscode/settings.json` in the user's project. This is about the canvas size and is older than
  0.4.0. A person decides whether to remember the size per project.
  Changes to the canvas size and to Fit to panel in the toolbar are saved with `ConfigurationTarget.Workspace`
  (`src/preview/panel.ts`). In 0.4.0, saving the theme that way was rejected for the same problem and then changed to
  `ConfigurationTarget.Global` (7ea57a2). If the canvas moves to Global, the viewer cannot remember a different
  resolution for each project. If it stays in Workspace, it contradicts "the viewer does not
  write files".

## Template / Instance follow-ups after 0.3.0

- Click navigation for warnings inside a template (warnings that have `sourceDocument`) was left out in 0.3.1.
  We did not check in the core whether the `at` offset of such a warning points into the entry document or into the
  template document, or which document's sheet list `at.sheet` counts. Check this in the core, then
  choose the target file by the `(url, from)` pair and write the cases first.
  Precondition: the core puts the sheet URL into the warning position (`at`) (a core 0.6.0 task).
  Now `at.sheet` in core 0.5.1 is a number in the expanded document, and the sheets of the entry come
  first. So the number of a template sheet is past the end of the sheet list of the entry model in the webview, and no button
  appears. This relies on an internal order and not on a public contract. The case in b60d25b
  pins it.
- When a template file is renamed, only the path that was resolved before is watched. The new name is neither guessed
  nor watched. When `src` in the entry is changed, a new graph is built and watching starts.
- Navigation from an Instance to the original Template file is a separate track.
- Only 1 of the 14 external sample documents uses templates. Add more external samples.

## 2026-11-01: if automated publishing becomes necessary

0.1.0 was published through the Marketplace web upload. No PAT was used, so
the retirement of global PATs on 2026-12-01 has no effect.

Choose the authentication when CI has to publish automatically.
  - PAT scoped to an organization: the cheapest option, but it contradicts the documentation, which says that vsce
    requires "All accessible organizations". Test whether it works
  - Entra ID + managed identity + GitHub Actions federated credentials:
    there is a report that --azure-credential fails at the publish step when the publisher is owned by
    an individual (microsoft/vscode-vsce#1023).
    Base the federated credential on the environment

Open VSX is not affected by this retirement and uses its own token.

## Confirm that Open VSX shows 0.2.0

ovsx publish succeeded, but the version was shown as inactive.
A backend issue in which a version does not become active after a successful publish to Open VSX
has been reported (eclipse-openvsx/openvsx#1718).
Check again through the API in a few days, and open an issue if the version is still not visible.
Do not try to publish again: it is blocked with "already published but inactive".

## Upgrade the development dependencies (after the 0.1.0 release)

npm audit --omit=dev reports 0 findings. The published package is not affected.
All findings are in the vitest/vite/esbuild development toolchain. The vitest Critical is a problem
only while the UI server is open, and this repository uses only vitest run.

The fix needs a major upgrade, vitest 2 → 4.
90 tests depend on it, so do it as a separate task right after the release.
If the test runner changes right before a release and something breaks, you cannot tell whether the cause is
the release preparation or the runner.

When you start: the 3 happy-dom integration tests and the type tests are the places that will break first.

## The webview CSP blocks the wasm data: request of Yoga (the same in 0.4.0)

- The webview console shows `Connecting to 'data:application/octet-stream;base64,…' violates the
  following Content Security Policy directive: "default-src 'none'"` and
  `Fetch API cannot load data:…` once. There is no separate `connect-src`, so
  `default-src` blocks the request (`src/preview/csp.ts`).
- We loaded the 0.5.0 build (core 0.8.0) and the `v0.4.0` tag (core 0.7.1) into the same webview harness and
  compared them. In both, the same request was blocked in the same way. This release did not
  cause the problem (2026-11-19).
- The render is correct. The request seems to come from
  `yoga-wasm-base64-esm.js` in `yoga-layout` 3.2.1 (a loader that embeds the wasm as a data: URL). The layout is
  still calculated after the block, so the loader seems to have a fallback. We did not read the fallback path to
  confirm it.
- Not checked: whether the same error appears in the console of a real VS Code webview (the harness loads
  the same HTML and CSP into a normal browser).
- Why it is not fixed: opening `connect-src data:` widens the CSP. A person decides what to do about relying on
  a fallback that runs without an error. Do not touch `wasm-unsafe-eval`
  (see the header of `csp.ts`).

## uxml-preview 0.9.0 follow-up

- Static SVG: done in 0.6.0 (`prepareSvg` in the asset round trip; user decision 2026-12-13).

- SVG read size (Astra re-audit, 2026-12-14, not a release blocker): `assetValue` reads the
  whole file, then applies the 1 MiB limit. Decoding and parsing are bounded; the read is not.
  Check the size with `stat` before reading, or read at most 1 MiB + 1 bytes.
  Done after 0.6.0: the panel passes the size from the `stat` it already makes, and `assetValue`
  refuses an SVG over 1 MiB before the read (`test/svg-read-size.test.ts`).
