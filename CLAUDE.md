# slop: project rules

A lean, static chat UI for a LiteLLM proxy. These are the musts. Read them before changing anything.

## Product

- **Small and simple.** Add a feature only if it brings a lot of value. Prefer removing to adding.
- **No backend.** Everything runs in the browser from static files (nginx serves them). No server code, no storage service.
- **Ephemeral.** Keep only what must be kept (chats, settings). Pastes and a reply's activity live in memory and are gone after a reload.
- **Read-only, everywhere.** slop never writes files or changes anything elsewhere. Changes are suggested as git patches the user reviews and applies themselves.
- **Connections are optional and self-service.** The core app works on its own with just a LiteLLM URL and key. Anything that connects elsewhere (sign-in, GitLab, …) is opt-in, set up by each person for themselves, read-only where possible, and needs no one to manage it.
- **Ask before anything heavy or anything that changes how the app works.** Show a mockup (an artifact that also works on a phone, plus a desktop screenshot) before design changes.
- **No emojis in the UI.** Text symbols like ⓘ ⇡ ⇣ ↶ are fine.

## Why it's like this

- Tools go to the model only in chats that turn something on, so plain chats work with models that can't use tools.
- The sandbox runs code in its own page, in a sandboxed frame with no same-origin access, so nothing it runs can reach slop, the network or storage.
- Pictures are drawn for white in every theme, so a shared picture looks the same everywhere.
- Copy reply keeps pictures as markdown image references to data URLs: raw SVG pasted into markdown breaks in common renderers.

## How code is written

These ten were agreed one by one. Every change follows them.

1. **Inline by default.** Code used in one place stays inline where it's used. Pull it into a named function only when it's used in two or more places, talks to an outside system, or is pure (input in, result out) and its name makes the call site clearer.
2. **Clear over clever.** Write code someone can read without stopping to decode it. No ternaries (`a ? b : c`); use if/else instead.
3. **Top to bottom.** Each file reads top to bottom: imports and state first, then setup, then each flow in the order it happens (type, send, reply, save, title). A function is defined above the code that first uses it.
4. **Section headers.** Long code is split with `// ---- name ----` section headers, not broken into many small functions. A long function gets headers inside it too.
5. **State in plain sight.** Only `main.js` changes the app's shared state (the `state` object and saved settings). Other files ask `main.js` to change it through a callback and never change it themselves. A file may keep its own private state that nothing else reads.
6. **Inline event handlers.** Event handlers are written inline, without a name, right where they're attached. A handler gets a name only when it has to be removed later or two places call it, with a one-line comment saying which.
7. **Comments say why.** Comments say why, never what. Add one where a line would make a reader stop: an odd-looking choice, a workaround, or a number with a reason. If the code already says it, no comment. A comment sits right above the code it explains.
8. **One idea per line.** One idea per line. Keep lines under about 120 characters. When a line holds a list, put one item on each line.
9. **Cleanups change no behaviour.** A cleanup changes how code reads, never what it does. A cleanup commit leaves the tests untouched, and they all pass before and after. If a test has to change, it isn't a cleanup, so it goes in its own commit. Tests follow these same principles. A test that checks code which no longer exists is deleted. Removing a feature is its own commit, not a cleanup: its code, tags and tests go together, and the remaining tests still pass.
10. **Split files by job.** Split a file by job, not by size. A file stays one file while it does one job, however long it gets. When a file starts doing two unrelated jobs, the second job moves to its own file.

A small linter checks three of these by machine: no ternaries, lines under 120 characters (long text and icons excepted), and no unused names. Run it with `npx eslint .`; GitHub runs it on every branch push.

## Code

- **Deterministic rules, never guesses.** Logic follows fixed, stated rules: the same input always gives the same result, and the user can predict it. Don't infer intent from wording, don't add "if it looks like X, assume Y" fallbacks, don't silently fix up bad input. If input breaks a rule, refuse it with a message that shows the right form. Examples:
  - Paths between the app and the model always start with the folder's name (`test/src/app.js`); anything else is refused.
  - The context limit comes only from LiteLLM's `max_input_tokens`; prices only from `input_cost_per_token` and `output_cost_per_token` (0 is free). A missing value is shown as unknown.
  - What the folder tools leave out comes only from the folder's `.gitignore` files; no built-in skip lists.
  - Thresholds are fixed numbers (a paste over 500 lines or 40,000 characters becomes a chip).
- **Flat tool inputs.** slop's own tools take only plain strings, numbers, yes/no, or one choice from a short list (`kind`: `"mail"`, `"chats"`, `"all"`); no lists or nested objects, so every model calls them right the first time. MCP and OpenAPI tools pass their servers' own inputs through unchanged.
- **Modular, like Legos: a folder per feature.** Each optional feature lives in its own folder, `app/<feature>/`, with its scripts and its styles. Every line outside that folder that hooks it in is tagged with a comment naming the feature (`// gitlab`, `<!-- gitlab -->`, `/* gitlab */`). Removing a feature means deleting its folder, its suite, and every line with its tag; nothing else. Removing one must never touch the others. No plug-in system.
- **Connectors stand alone.** No connector uses another's code, state or results; what they share lives in the core (`lines.js`, `oidc.js`). The model may use several in one chat, but none relies on another.
- **No dependencies.** Plain ES modules, no build step. The only libraries are vendored in `vendor/` (see its README), and new ones need a very good reason.
- **Components** are a `.js` + `.css` pair with the same name. Components use theme tokens, never fixed colours; themes only set tokens and overrides, never layout.
- **One look for "chosen" or "on"**: the row is tinted, like the open chat, and the name in its `.mark` span turns semibold (`base.css`). No underlines; where the keyboard is gets a thin outline instead.
- **Match the surrounding code**: its comment density, naming and idiom.

## Checks

- `npm test` runs every browser suite against a fake LiteLLM (`npm test -- <suite>` for one; it prints only failures, `-- --all` prints every check). Every feature has a suite; add checks with each change and keep them all passing.
- **The tests are the gate.** If something broke and they didn't catch it, the tests are what's missing:
  - Every bug that got past them gets a check first: add one that fails because of the bug, then fix it and watch it pass.
  - A new check isn't trusted until it has been seen failing (break the code on purpose, run it, put the code back).
  - Passing means "nothing we know of is broken", not "it's all good": look at the real UI too, and turn what you find into checks.
  - A check that fails at random is fixed straight away, so a red result always means something real.
- **Tests stay on Node and Playwright.** New checks come only from real flows and real bugs.
- **Speed claims use numbers:** `npm run bench` before and after.
- **Tests are Legos too.** Each feature's checks live in its own suite, `tests/suites/<feature>.mjs`, named like its folder and never inside `app/`, so tests never ship. It is removed along with the feature; a core suite never touches an add-on, while an add-on's suite may rely on the core.
- **Check rules, not looks.** A check earns its place when it guards a rule or behaviour we'd hate to lose (paths outside the folder are refused, pictures never go back to the model). Avoid pinning details that may change on purpose; keep timing limits generous so they don't flake. Extra checks in an existing scenario are nearly free; a new scenario (reload, connect, wait for a reply) costs seconds per run.
- Look at the real UI (screenshots at desktop size) after visual changes, in more than one theme.
