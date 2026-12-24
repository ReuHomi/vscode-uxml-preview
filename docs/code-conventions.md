# Code conventions: details and cases

`AGENTS.md` holds the rules. This document gives the details and real cases.

## Local Contract Coding (LCC)

The goal is **code that the next person can extend without misunderstanding it**. We want to prevent two failures:
reading a hidden coupling wrongly, and building on an assumption that nobody checked.

This repository has one more reason: **reviews often look only at the diff.** When the function header is in the
diff, the reviewer can judge the change without opening the files around it. Four header lines save several file reads.

### First principle: write only what is not self-evident

Do not repeat what the code already shows. Too much documentation is noise, and **readers take noise as seriously as signal.**

One question decides whether a function needs a header:
**"If only the name were left, could the next person build it wrongly?"**
If not, leave the header out. Most functions do not need one.

A header on everything is as bad as a header on nothing. Nobody can see which one matters.

### Diagnostics say what we did

Do not pass a guess about the cause to the user. Report the search as it happened and give the user what they need to judge.

- Bad: "This may be a built-in editor resource"
- Good: "Searched 3 Resources folders and did not find <name>"

A wrong guess sends the user in the wrong direction. If we wrongly guess that something cannot be fixed, the user
gives up on a one-minute fix. This really happened in 419 cases.

Give the material and let the user conclude. Include numbers. Zero matches and several matches have different causes, and only the
user can tell which one applies.

### What to expose, most valuable first

1. **Deps/Effects:** external state that is read, events that are raised, the required call order, and
   **ownership (who disposes it)**. The body alone cannot show this. It has the highest value in this repository.
2. **Purpose:** the "why" that code cannot show.
3. **Ensures:** only postconditions that are not self-evident.
4. **Requires:** only implicit preconditions that the caller must meet. These should be rare, because strict mode
   catches most of them as types.

### Purity points the other way here

The core is mostly parsing and cascade, so pure is its default. **This repository is the opposite.**
File I/O, the VS Code API and the webview lifecycle are almost all impure. "Write pure functions" cannot be followed here, so it does not apply.

Read it the other way round: **needing a pure function is usually a bad sign.**
The extension is wiring, not calculation. If a function has collected enough logic to need a unit test, first ask
**whether the core should do it.** It is often a sign that absolute rule 1 is being broken.

Little pure logic is justified. Accepted so far:

- The import prefetch loop (`src/preview/imports.ts`). It uses the core's `parse` as a tool and does not calculate style meaning.
- Path and GUID resolution, with the file system lookup passed in as an argument.
- Building the CSP string.
- Splitting diagnostics into items and grouping them by what the user can do. The core's words stay. Only the display unit is calculated.
- Flattening three sources of warnings into display rows. The warnings are not interpreted or changed.

Report and get approval before you add an item to this list.

### Ownership is the main risk here

`Disposable` takes the place that Yoga nodes have in the core. It fails in the same way: nothing reclaims it
automatically, the code does not show who disposes it, and a leak is not visible at once.

Where you create a `Disposable`, **always write who disposes it.** This covers the webview panel, `FileSystemWatcher`,
the `onDidReceiveMessage` listener, the `onDidChangeConfiguration` subscription and `registerCommand`.

A watcher that outlives its panel sends a message to a dead webview each time a file changes. No exception appears.
It is **silently wrong**, the failure this repository guards against most.

### Give the reason: core contracts and VS Code limits

Some choices look arbitrary but are forced. Leave the reason, or the next person will decide that it can be simpler and undo it.

```ts
// core: resolveImport is synchronous — the map must be complete before render.
// vscode: webview has no filesystem; this cannot become a lazy read.
```

If you are writing something that rests on USS behavior, question that first. There is almost no place for USS semantics
in this repository. If it is really needed, cite the section of the core document and mention it in your report.

### Header format (optional for each function, fixed when used)

Use JSDoc, not `///`. In TypeScript, `///` is a triple-slash directive.

```ts
/**
 * Purpose:      intent that is not self-evident
 * Deps/Effects: state that is read / events / call order / ownership
 * Ensures:      postconditions that are not self-evident
 * Requires:     implicit preconditions
 */
```

Use these names in this order, so that readers learn where to look. The existing files already use this format.

### Tie down contracts that can drift silently

Two contracts in this repository can drift without a sign.

1. **Messages between the host and the webview.** They are separate bundles, so there are no types at run time.
   Both sides must share the types in `src/preview/protocol.ts`. Do not build messages by hand.
2. **The CSP string.** A mistake shows as an empty screen that hides the cause.
   Do not build a CSP outside `src/preview/csp.ts`.

### What we do not do

- We do not restate what the code clearly shows.
- We do not put the whole design in a function header.
- We do not rely on comments to enforce a rule. **If a type or a test can enforce it, use that.** There are three examples here:
  the required state map argument, the self-reference check in CI and the rule file check.

## The three exceptions that must stay

The extension is better when it is thin, and most abstractions are unnecessary.
**These three are intentional and are not candidates for removal.** They look like things you will never need, and that is expected.

### Exception 1: the state arguments

The call to the core takes an array of pseudo-classes for all elements (`activeStates`) and a map of states for each USS selector (`states`).
The toolbar sets `activeStates`. `states` stays an empty map until v1.1, because it has no UI.

The core already has the state feature, decided with cases in its first milestone. Only the UI is missing. Without the wiring,
v1.1 would have to design again what to send to the webview and how.

The core has settled the key format of `states`: a USS selector. Only the way to enter a selector is open. Both arguments are
**required, not optional (`?`)**. The caller has to pass an empty map explicitly, so that a reader asks why it is empty. Making a required argument
optional breaks this rule in the same way as deleting it.

This opens again when the way to enter a selector is decided.

### Exception 2: the diagnostics panel

Diagnostics are not an extra. **They are what makes partial coverage acceptable.**
This extension can draw only a part of UXML. If it does not say what it could not draw, users take a wrong picture for a right one.
We decline proposals to simplify the panel because "there are no warnings anyway".

### Exception 3: the self-reference check in CI

A CI step checks that the `name` in `package.json` does not equal the name of any dependency. It defends against something we reproduced, not something we imagined.

When a package has an `exports` field, Node lets it import itself by its own name. If this extension were named `uxml-preview`,
`import 'uxml-preview'` would **silently resolve to the extension itself**, not to the core. There is no error and no warning. An experiment confirmed it.
Today there is no `exports` field, so nothing happens. It breaks the moment someone adds one.

## How we work

### One step at a time

**Do not widen the scope of the task yourself**, even when the next step looks obvious. "While I am here" is the most common failure in
this repository. If you find something outside the scope, report it and do not fix it.

### Write a case with expected values before the implementation

If you look at the implementation first, the case declares your own implementation correct.
Do not change an expected value that already exists. When a test does not pass, the implementation is wrong, not the expectation.
If you think the expectation is wrong, **report it and do not change it.**

A test whose header says "do not edit the expectations" (in Korean, "구현에 맞춰 기대값을 고치지 말 것") is pinned. Do not edit it.

### Confirm with a mutation what a test catches

After you write a test, revert the implementation on purpose and confirm that the test fails.
If it still passes, the test proves nothing.

### Write completion conditions as checks

Do not write what will work. Write what proves it. A condition without a check behind it is a hope.
We once used "warnings appear in the list" as a condition, and it passed while the webview had no test coverage at all.

### Suspect the measuring tool first

When a result looks strange, check the tool before the code. In this project, one patch ran four times because a shell
substitution did not work, and a duplicate key in a dump once hid the answer. The tool has often been the cause.

### Stop rule

**If you tried three approaches to one problem and none worked, stop and report.** Do not try a fourth. This is a limit on cost, not giving up.

Before you count to three, ask whether the attempts were really different. Three ways of quoting a string are one attempt.
If you are stuck in one direction, change direction. If you cannot, that is what you report.

Report three things: the three approaches, how each one failed, and which layer blocks you (extension, core, VS Code API or measuring tool).

### A release comes from a commit

Commit the working tree before you package. A package built from staged files matches no commit, and after publishing nobody can
tell what it was built from.

0.2.0 went out that way. A registry does not allow the same version again, so we could not undo it. The best we could do was commit afterwards and compare.

Release order: update the version and documents, **commit**, tag, package, verify, publish.
