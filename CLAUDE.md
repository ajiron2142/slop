# slop: project rules

A lean, static chat UI for a LiteLLM proxy. These are the musts. Read them before changing anything.

## Product

- **Small and simple.** Add a feature only if it brings a lot of value. Prefer removing to adding.
- **No backend.** Everything runs in the browser from static files (nginx serves them). No server code, no storage service.
- **Ephemeral.** Keep only what must be kept (chats, settings). Pastes live in memory and are gone after a reload.
- **Read-only, everywhere.** slop never writes files or changes anything elsewhere. Changes are suggested as git patches the user reviews and applies themselves.
- **Connections are optional and self-service.** The core app works on its own with just a LiteLLM URL and key. Anything that connects elsewhere (GitLab, Microsoft 365, MCP) is opt-in, set up by each person for themselves, read-only where possible, and needs no one to manage it.
- **Ask before anything heavy or anything that changes how the app works.** Show a mockup (an artifact that also works on a phone, plus a desktop screenshot) before design changes.
- **No emojis in the UI.** Text symbols like ⓘ ⇡ ⇣ ↶ are fine.

## Why it's like this

- Tools go to the model only in chats that turn something on, so plain chats work with models that can't use tools.

## How code is written

These ten were agreed one by one. Every change follows them.

1. **Inline by default.** Code used in one place stays inline where it's used. Pull it into a named function only when it's used in two or more places, talks to an outside system, or is pure (input in, result out) and its name makes the call site clearer.
2. **Clear over clever.** Write code someone can read without stopping to decode it. No ternaries (`a ? b : c`); use if/else instead.
3. **Top to bottom.** Each file reads top to bottom: imports and state first, then setup, then each flow in the order it happens (type, send, reply, save, title). A helper is defined above the code that first uses it; a flow may call a later flow.
4. **Section headers.** Long code is split with `// ---- name ----` section headers, not broken into many small functions. A long function gets headers inside it too.
5. **State in plain sight.** `main.js` owns the app's state (the `state` object and saved settings); no other file changes it. A chat is passed in: `chat.js` adds the reply to `chat.messages`, and a connector changes only its own switch on the chat, then calls `ctx.changed(chat)`. A file may keep its own private state that nothing else reads.
6. **Inline event handlers.** Event handlers are written inline, without a name, right where they're attached. A handler gets a name only when it has to be removed later or two places call it, with a one-line comment saying which.
7. **Comments say why.** Comments say why, never what. Add one where a line would make a reader stop: an odd-looking choice, a workaround, or a number with a reason. If the code already says it, no comment. A comment sits right above the code it explains.
8. **One idea per line.** One idea per line. Keep lines under about 120 characters. When a line holds a list, put one item on each line.
9. **Cleanups change no behaviour.** A cleanup changes how code reads, never what it does. A cleanup commit leaves the tests untouched, and they all pass before and after. If a test has to change, it isn't a cleanup, so it goes in its own commit. Tests follow these same principles. A test that checks code which no longer exists is deleted. Removing a feature is its own commit, not a cleanup: its code, tags and tests go together, and the remaining tests still pass.
10. **Split files by job.** Split a file by job, not by size. A file stays one file while it does one job, however long it gets. When a file starts doing two unrelated jobs, the second job moves to its own file.

A small linter checks three of these by machine: no ternaries, lines under 120 characters (long text and icons excepted), and no unused names. Run it with `npx eslint .`; GitHub runs it on every branch push.

## Code

- **Fix the cause, not the symptom.** When a bug shows up, look for the design choice behind it. If changing that choice removes a whole kind of bug, change it instead of adding a special-case fix. Prefer the fewest, simplest changes.
- **Deterministic rules, never guesses.** Logic follows fixed, stated rules: the same input always gives the same result, and the user can predict it. Don't infer intent from wording, don't add "if it looks like X, assume Y" fallbacks, don't silently fix up bad input. If input breaks a rule, refuse it with a message that shows the right form. Examples:
  - Paths between the app and the model always start with the folder's name (`test/src/app.js`); anything else is refused.
  - The context limit comes only from LiteLLM's `max_input_tokens`; prices only from `input_cost_per_token` and `output_cost_per_token` (0 is free). A missing value is shown as unknown.
  - What the folder tools leave out comes only from the folder's `.gitignore` files; no built-in skip lists.
  - Thresholds are fixed numbers (a paste over 500 lines or 40,000 characters becomes a chip).
- **Flat tool inputs.** slop's own tools take only plain strings, numbers, yes/no, or one choice from a short list (`kind`: `"mail"`, `"chats"`, `"all"`); no lists or nested objects, so every model calls them right the first time. MCP tools pass their servers' own inputs through unchanged.
- **Connectors are plain objects with one shape.** Each connector is one file in `app/tools/`, made by `createX(ctx)`, and listed once in `main.js` (paste's tools, part of the core, join the same list). Removing one means deleting its file, its line in that list, and its suite. Every part is optional:
  - `name`: what it's called; with `settings`, the title its box folds under in Settings
  - `menu(chat)`: its items in the + menu, `[{ label, checked?, run() }]`
  - `chips(chat)`: what shows over the message box, `[{ label, title?, open?(), remove() }]` (with `open`, clicking the label opens it)
  - `tools(chat)`: the tools it offers this chat
  - `prompt(chat)`: its line in the system prompt
  - `roots(chat)`: what its file paths start with in this chat; with any, the model is asked for patches (once, naming them all)
  - `run(name, args, chat, signal)`: runs one of its tools, giving `{ label, result }`
  - `settings()`: its part of Settings, as an element, drawn when Settings opens. The connector keeps that box and redraws only it when its own state changes (`ctx.changed()` redraws the rest of the page, never another connector's box). What's typed there is saved when its button is pressed, with the save awaited, as the core's Save does
  - `defaults`: the settings it keeps, with their starting values; config.json may set the text ones
  - `start()`: runs once on load, giving a sign-in message or `''`
  - `ready(chat)`: throws when this chat can't use it yet
  - `ctx` gives `settings()`, `saveSettings(changes)`, `changed(chat?)` and `notify(text)`.
  - A part that throws never stops the app: in `start()`, `menu`, `chips` or `settings` it shows a notice; in `ready`, `tools`, `prompt` or `run` it ends that reply or tool call with the error.
- **The core never names a connector.** No code in `app/*.js` imports from `app/tools/` or names a connector, except the one list in `main.js`. What the core needs from a connector becomes an optional part of the shape.
- **Names have one owner.** A connector's tool names and setting keys are its own; the core refuses a clash (a tool name ends the reply with a message, a setting key stops the app on load).
- **Connectors stand alone.** No connector uses another's code, state or results; what they share lives in the core (`read.js`, `signin.js`, `patch.js`). The model may use several in one chat, but none relies on another.
- **No dependencies.** Plain ES modules, no build step. The only libraries are vendored in `vendor/` (see its README), and new ones need a very good reason.
- **One stylesheet.** `style.css` holds the whole look, built on tokens (`var(--ink)`, `var(--line)`, …). A theme in `themes/` only sets tokens and a few overrides, never layout.
- **Match the surrounding code**: its comment density, naming and idiom.

## Checks

- `npm test` runs every browser suite against a fake LiteLLM (`npm test -- <suite>` for one; it prints only failures, `-- --all` prints every check). Every feature has a suite; add checks with each change and keep them all passing.
- **The tests are the gate.** If something broke and they didn't catch it, the tests are what's missing:
  - Every bug that got past them gets a check first: add one that fails because of the bug, then fix it and watch it pass.
  - A new check isn't trusted until it has been seen failing (break the code on purpose, run it, put the code back).
  - Passing means "nothing we know of is broken", not "it's all good": look at the real UI too, and turn what you find into checks.
  - A check that fails at random is fixed straight away, so a red result always means something real.
- **Tests stay on Node and Playwright.** New checks come only from real flows and real bugs.
- **Tests are Legos too.** Each connector's checks live in its own suite, `tests/suites/<connector>.mjs`, named like its file and never inside `app/`, so tests never ship. It is removed along with the feature; a core suite never touches an add-on, while an add-on's suite may rely on the core.
- **Check rules, not looks.** A check earns its place when it guards a rule or behaviour we'd hate to lose (paths outside the folder are refused, a paste's text never goes into an export). Avoid pinning details that may change on purpose; keep timing limits generous so they don't flake. Extra checks in an existing scenario are nearly free; a new scenario (reload, connect, wait for a reply) costs seconds per run.
- Look at the real UI (screenshots at desktop size) after visual changes, in more than one theme.
