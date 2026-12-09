# Chat

A small, fast chat app for a LiteLLM proxy (OpenAI-compatible API). Plain HTML, CSS and JavaScript modules: no build step, no framework, no backend. Your API key and chats stay in your browser.

## Run it locally

Any static file server works. From this folder:

```sh
python3 -m http.server 8000
```

Open http://localhost:8000 (not the file directly; browsers won't load the scripts that way), then enter your LiteLLM URL and API key in Settings.

Your LiteLLM must allow requests from the page's origin (CORS). The page only connects to `https://` URLs, plus servers on your own computer (`http://localhost`, `http://127.0.0.1`) when slop itself is served there over http; for any other `http://` LiteLLM, change `connect-src https:` to `connect-src https: http:` in `index.html`.

## Deploy

**OpenShift, by hand.** `deploy/` holds the least that runs slop: a Deployment, a Service and a Route. No image is built: the pod's first container downloads the slop commit named by `SLOP_COMMIT` in `deploy/deployment.yaml`, and nginx serves it with this repo's `nginx.conf`. The pod has to reach `codeload.github.com` when it starts; if your cluster goes out through a proxy, add an `https_proxy` variable to that container. Your `config.json` (see below) never goes into the repo: you make it a ConfigMap yourself.

```sh
# Once: your defaults (a file with just {} if you have none)
oc create configmap slop-config --from-file=config.json

# Deploy, and again after each upgrade
oc apply -k "https://github.com/ajiron2142/slop//deploy?ref=main"
oc get route slop    # the address
```

To upgrade slop, set `SLOP_COMMIT` to a newer commit of `main` (the full ID), merge that to `main`, and run the `oc apply` line again. A new `SLOP_COMMIT` or image rolls out new pods by itself. `ref=main` applies whatever `deploy/` is on `main`; put a commit ID there instead to apply an older one.

The pod runs `nginx-unprivileged`, so it works under OpenShift's arbitrary UIDs. `nginx.conf` turns on gzip, has the browser re-check app files on each load (so a new release is never mixed with old cached files), caches fonts for a month, and stops other sites from embedding the page.

**Updates.** `.github/dependabot.yml` has Dependabot open pull requests once a week for a newer nginx image, newer browser libraries (the Vendor workflow adds the copied `vendor/` files to that pull request; see `vendor/README.md`) and newer GitHub Actions. You review and merge each one; for nginx, then run the `oc apply` line. Dependabot only reads that file on the repo's default branch, so the default branch has to be `main`.

**GitHub Pages (demo).** `.github/workflows/site.yml` runs the linter and the tests on every push to `main`, then publishes the app's files (the same set the OpenShift pod serves) only if they all pass. If any fails, the site stays as it was and GitHub emails you; the code on `main` stays as it is. Set **Settings → Pages → Source** to "GitHub Actions". Without a LiteLLM URL and key the app just waits for one; sign-in needs a `config.json`, which Pages doesn't have.

## Defaults for everyone (config.json, optional)

A `config.json` in the web root sets slop up for everyone who opens it, so people don't have to type the same addresses into Settings. Each value is a default: it fills a setting until someone changes it in Settings, their own value always wins, and **Reset to default** beside the setting goes back to it. Without a `config.json`, the app is exactly as described above. The repo never contains your details: `config.json` is in `.gitignore`.

```json
{
  "baseUrl": "https://llm.example.com",
  "model": "MODEL_NAME",
  "systemPrompt": "",
  "theme": "linen",
  "gitlabUrl": "https://gitlab.example.com",
  "gitlabClientId": "GITLAB_APPLICATION_ID",
  "m365Tenant": "TENANT_ID",
  "m365ClientId": "CLIENT_ID"
}
```

- Every key is optional, and each is text. These are the only settings it can set; anything else is refused with a message in Settings, and the rest of the file still applies.
- `theme` is one of the themes' ids: `linen`, `bauhaus`, or `""` for the plain look.
- **Never put a secret in it.** Anyone who can load the page can read `config.json`, so `apiKey` is refused. The GitLab and Microsoft 365 client IDs aren't secrets (both are public, single-page apps).
- **Changing it reaches everyone.** slop reads `config.json` on every load and doesn't copy it into anyone's browser, so an edit applies on the next reload to everyone who hasn't changed that setting. People who did keep their own value until they press Reset.
- A setting someone sets back to the default (picking the default model or theme again counts) follows the default again.
- MCP servers aren't included: each one keeps its own token and tool list in the browser, so people still connect them in Settings.

**Provide it** (copy `config.example.json` and fill it in):

Locally, put `config.json` next to `index.html`. On OpenShift, make it a ConfigMap, which `deploy/` mounts as that one file:

```sh
oc create configmap slop-config --from-file=config.json
```

To change it later: `oc create configmap slop-config --from-file=config.json --dry-run=client -o yaml | oc apply -f -`, then restart the pods (`oc rollout restart deployment/slop`), because a ConfigMap mounted with `subPath` isn't updated in running pods.

## Sign-in (optional)

Instead of pasting an API key, people can sign in with your organisation's identity provider (Microsoft Entra ID, GitLab, Keycloak or any other OpenID Connect provider). It runs entirely in the browser (authorization code with PKCE, no backend and no secret), and it only turns on when `config.json` (see above) has an `"oidc"` section. A pasted API key (a LiteLLM virtual key, say) always wins over the sign-in, and Settings says so; clear the key to go back to the sign-in. Either way takes effect at once, with no reload.

```json
{
  "baseUrl": "https://llm.example.com",
  "oidc": {
    "issuer": "https://idp.example.com",
    "clientId": "CLIENT_ID",
    "scope": "openid profile offline_access API_SCOPE",
    "token": "access"
  }
}
```

- `baseUrl` is the LiteLLM base URL's default, like any other default above.
- `issuer` is the provider's address; the app reads `{issuer}/.well-known/openid-configuration` to find the rest.
- `token` is the token sent to LiteLLM: `"access"` (the default) or `"id"`, whichever your LiteLLM accepts.

**Register the app with your provider** as a single-page application (a *public* client: no secret), with the redirect URI set to the exact address people open, including the trailing slash (e.g. `https://chat.example.com/`).

- **Entra ID:** App registrations, then Authentication, then add a *Single-page application* platform with that redirect URI. The issuer is `https://login.microsoftonline.com/<tenant-id>/v2.0`. Put the API's scope (e.g. `api://<api-app-id>/access`) in `scope`. Its refresh tokens for single-page apps last about a day, so expect to click Sign in daily (usually without a password).
- **GitLab:** User Settings (or Admin), then Applications; untick *Confidential*, tick `openid` and `profile`. The issuer is your GitLab address.
- **Keycloak:** a client with *Client authentication* off and *Standard flow* on, the redirect URI under *Valid redirect URIs*, and the app's address under *Web origins*. The issuer is `https://<keycloak>/realms/<realm>`.

**LiteLLM has to accept the token.** By default it expects its own `sk-` keys; it needs its JWT authentication set up for your provider, or a gateway in front of it that checks the token. Check before rolling out: `curl -H "Authorization: Bearer <token>" https://<litellm>/v1/models` should list models.

**Provide `config.json`** as above, with the `"oidc"` section added.

How it behaves: the sign-in lasts while the tab is open (it's kept in that tab's session storage, not saved with your chats); the token is refreshed a minute before it expires; a 401 gets one fresh token and one retry, then shows LiteLLM's own reason for turning it down, like any other error; Sign out (in Settings) forgets it. The "Signed in as" name is read from the ID token for display only. The page's security policy already allows any `https://` address, so nothing else needs configuring.

## How it's organised

```
index.html            the page; loads every stylesheet and app/main.js
nginx.conf            web server settings for the pod in deploy/
deploy/               OpenShift by hand: Deployment, Service, Route (see Deploy)
app/                  behaviour; the core is the files here, each add-on is a folder
  boot.js             applies the saved theme before the first paint (plain script, not a module)
  main.js             state and wiring: sending, streaming, chats, models
  api.js              LiteLLM calls (/v1/models, streaming /v1/chat/completions)
  storage.js          chats in IndexedDB, search, export/import
  folder.js           read-only folder tools for the model (list_files, search_files, read_file)
  lines.js            line search and numbered ranges, shared by the folder tools and smart paste
  ignore.js           which files to leave out, read from the folder's .gitignore files (folder tools and git)
  copy.js             Copy reply: formatted HTML for Teams/Outlook plus markdown, in one click; a partial copy (Ctrl+C) leaves the theme behind
  config.js           settings: built-in defaults, config.json defaults and your own changes (saved in IndexedDB)
  oidc.js             sign-in with an identity provider (OpenID Connect); used by sign-in, GitLab and Microsoft 365
  stats.js            usage maths for the meter and Stats card (tokens, context, cost, speed)
  markdown.js         markdown to sanitised HTML
  highlight.js        syntax colours for code blocks; loads highlight.js on first use (lists the languages)
  theme.js            theme list and switching
  dom.js              tiny DOM helpers ($, el, click-outside-to-close)
  components/         one file per piece of UI
    sidebar.js        chat list, search, mobile menu
    messages.js       message rendering, code copy, retry, per-reply Stats card
    meter.js          usage meter in the header, next to the model (context and cost)
    composer.js       text box, send/stop, attachments (button, paste, drop), folder chip
    picker.js         searchable dropdown (used for models and themes)
    settings.js       settings dialog
    default-note.js   the note under a setting that config.json fills in, with Reset
  activity/           what a reply is doing and did, foldable under it
  flow/               the reply's tree beside its steps: where it went, one ring per call (builds on activity)
  edit/               Edit under your messages: reword one and the model answers again from there
  git/                git, read-only: git_log / git_diff and the branch on the folder chip; reads .git itself
  gitlab/             GitLab, read-only: self-service connect in Settings, a project per chat, four tools
  m365/               Microsoft 365, read-only: mail, Teams chats, calendar and files, and cleaning what it reads
  mcp/                MCP servers, read-only: connect any server in Settings, switch it on per chat
  confluence/         Confluence through a bridge tab, read-only: a bookmarklet, search, and pages as Markdown
  openapi/            OpenAPI specs as read-only (GET) tools, on top of mcp
  paste/              smart paste: long pastes stay in the tab and the model searches them
  patch/              git patches in replies: review per file, Copy for terminal
  titles/             names a chat after its first reply with one short request
  viewer/             image viewer: click an image to see it large
styles/
  base.css            tokens, the chat column's layout, app shell, shared buttons
  components/         one file per core component, same names as app/components
  themes/             one self-contained file per theme (see its README)
fonts/                self-hosted fonts; fonts.css declares them
vendor/               marked, DOMPurify, idb-keyval, highlight.js (never edited)
tests/                browser tests; not part of the deployed app (see tests/README.md)
```

**Rules that keep it small:** each UI piece is a `.js` + `.css` pair with the same name (an add-on keeps both in its folder); components use tokens, never fixed colours; themes only set tokens and overrides, never layout; adding anything means adding a file and one line. Features that come and go (like patches or GitLab) each live in their own folder under `app/` and plug in through small hooks tagged with the folder's name, so removing one means deleting its folder, its suite and its tagged lines, and never touches the rest. Nothing UI-related is remembered unless it has to be: pastes and a reply's activity exist only in this tab.

## How it works

1. `index.html` lays out the page and loads the CSS and `app/main.js`.
2. `main.js` loads your settings (`config.js`) and chats (`storage.js`) from the browser, applies your theme, and fetches the model list (`api.js`).
3. When you send, the **composer** hands the text and attachments to `main.js`, which saves the message and streams the reply from LiteLLM.
4. As the reply streams in, **messages** renders it (markdown via `markdown.js`, always sanitised), and the chat is saved again when it finishes.
5. The **sidebar** lists saved chats; **settings** edits the connection, system prompt and theme.

**Today's date.** Models don't know the date, so the system prompt starts with one line from your computer: "Today is Thursday, October 8, 2026. The user's time zone is America/Denver (UTC-06:00)." There's no time of day, so the line changes only once a day and providers can keep caching the request; if the exact time matters (say, for fresh logs), mention it in your message. Your messages are sent exactly as you typed them.

**Prompt caching.** Claude models cache only what a request marks, so every request marks two places with `cache_control` (LiteLLM's format, which it turns into Anthropic's or Bedrock's own): the system prompt, which also covers the tools sent before it, and the newest message (yours, or the tool results of the round before; a tool result carries its mark on the message itself, which LiteLLM puts on Anthropic's `tool_result` block or turns into a Bedrock cache point). The next request, a new message or another round of tool calls, then reads everything up to there from the cache at a fraction of the price, and the Stats card shows it as cached. LiteLLM's docs say other providers ignore the marks (OpenAI caches by itself). Providers only cache a prompt past a minimum length, so short chats may show nothing cached.

**Connected folders.** In Chrome and Edge the **+** menu also offers **Connect folder (read-only)**. The folder belongs to that one chat and is remembered with it. While a folder is connected, each request also sends three tools: `list_files` (optionally filtered, e.g. `*.yaml`), `search_files` (grep-style, returns matching lines with line numbers) and `read_file` (a whole short file, or a range of lines). The model is told to search first and read only the lines around a match, which keeps token use low on big folders. When the model calls one, the browser reads from the folder (`folder.js`), sends the result back, and asks again, up to 20 rounds; after that it asks once more without tools, so the model answers with what it found. The reply shows a line such as "Read test/src/app.js". With no folder connected, requests are exactly as before, so models without tool support are unaffected. Firefox and Safari don't have this browser feature; there the + menu has no folder item.

**GitLab (read-only, self-service).** Anyone can connect their own GitLab: in Settings, type your GitLab address and slop shows the steps right there: a button that opens your GitLab's Applications page, the name and redirect URI to paste (with Copy buttons), and the boxes to tick (`openid` and `read_api`, not *Confidential*). Paste the Application ID back and click Connect GitLab; your company's sign-on does the rest. Nobody has to set anything up centrally. Then **Connect GitLab project…** in the + menu connects one of your projects to that chat with one click, on its default branch (click the branch on the chip to pick another), and the chat gets the four `gitlab_` tools above. GitLab gets 30 seconds to answer each request, and Stop ends one at once. Every request slop makes to GitLab is a read, and a token that could do more than read (`api`, `write_repository`, …) is refused and never kept. The token lasts while the tab is open, like sign-in's; Disconnect in Settings forgets it.

**Microsoft 365 (read-only): mail, Teams chats, calendar, and OneDrive and SharePoint files.** Each person connects their own Microsoft 365 account in Settings with the tenant ID and client ID of a Microsoft Entra app registration: platform *Single-page application*, redirect URI this page's exact address (for example `http://localhost:8000/`, trailing slash included), and two delegated Microsoft Graph permissions, `Mail.Read` and `Chat.Read`. Calendar and files are switches under Microsoft 365 in Settings, off by default and changed only while disconnected: **Calendar** adds `Calendars.Read`, **OneDrive and SharePoint files** adds `Files.Read.All`. List those in the app registration too, but some organizations need an admin to approve them first; until then leave the switch off, because sign-in asks only for the permissions whose switches are on, and asking for one that isn't approved fails the whole sign-in. Click Connect Microsoft 365; sign-in runs in the browser (PKCE, no secret). Then **Microsoft 365** in the + menu turns it on for that chat, and the chat gets two tools, or three with the calendar on. `m365_search` searches live, one short list per kind: mail, chats, files (when on) or all of them (the default). Mail and files use Microsoft Search with a KQL query (`from:dana budget`, `received>=2026-11-01`, `filetype:docx budget`). Teams chats are matched by plain words instead (every word must be in the message, its sender's name or the chat's name) over your 20 most recent chats, the 50 latest messages of each, because Microsoft Search for chats also needs `ChannelMessage.Read.All`. `m365_read` reads one result in full, cleaned so it costs few tokens: an email is its own new text, without HTML, the quoted earlier messages or the signature (`full: true` gets the whole email); a Teams chat message comes with the 25 before it; an event comes with its attendees and its description, without the Teams joining details; a file is read as text (Word, PowerPoint, Excel and text files up to 20 MB; a PDF or other file gives its link instead). Teams channel messages aren't searched or read. `m365_calendar` lists the events between two days (the next 7 by default, at most 62), in this computer's time zone, optionally only those with given words in the subject, place, organizer or attendees. Nothing is cached. Every request is a read (the mail and file search query is a POST, as Microsoft Search takes it; a file's bytes come from the short-lived download address Microsoft gives with it), and a token that grants anything more than these read permissions (`Mail.Send`, `Chat.ReadWrite`, `Calendars.ReadWrite`, …) is refused and never kept. Microsoft gets 30 seconds per request; a "slow down" is waited out once for up to 10 seconds, then said plainly, and Stop ends a request at once. The token lasts while the tab is open; Disconnect in Settings forgets it.
**MCP servers (read-only, any server).** slop can use the tools of any MCP server that speaks Streamable HTTP (ThingWorx or anything else; nothing in slop is specific to one). In Settings under *MCP servers*, type the server's address and, if it needs one, a token (sent as `Authorization: Bearer …`), then click Connect server. slop lists the server's tools and keeps only those the server marks read-only (`readOnlyHint`); Settings says how many it hid and why, and slop never calls a hidden one. Each server then has its own switch in the + menu, per chat, like Microsoft 365. Its tools reach the model as `mcp1_<tool>`, `mcp2_<tool>`, …, with descriptions marked as coming from that server; the server's own instructions are ignored and never change slop's prompt. The server gets 30 seconds per call and Stop ends one at once; a long answer is cut at one read's size. The server has to be https and has to allow slop's address (CORS) with the headers `Authorization`, `Content-Type`, `Mcp-Session-Id` and `MCP-Protocol-Version`, and expose `Mcp-Session-Id`; if it doesn't, Connect says exactly that. OAuth sign-in isn't supported yet: use a token. The token is kept with your other settings, like the API key; Disconnect forgets it.
**Confluence through a bridge tab (read-only, optional add-on).** For a Confluence that doesn't let slop's address call its API (CORS), with nothing in between. Type your Confluence's address in Settings under *Confluence bridge*; a **Confluence bridge** link appears: drag it to your bookmarks bar once. Click it on any Confluence page and slop opens (or the slop tab it opened before) and pairs with that tab: Confluence turns on for the open chat and is a switch in the + menu, per chat, like Microsoft 365. The tab then does slop's reading with its own sign-in (its session or Kerberos), so nothing is stored but the address. The chat gets two tools: `confluence_search` (a CQL query; titles, spaces, when changed and short excerpts) and `confluence_read` (one page by id, turned into Markdown inside slop: headings, lists, tables, code blocks and whole links; a long page in parts). The bookmarklet keeps the read-only rule itself, whatever slop asks: it answers only this slop address and the window it opened, and only fetches (GET) Confluence's `/rest/api/search` and `/rest/api/content` addresses. slop only pairs with a tab on the exact address in Settings. Closing that tab, moving it to another page or reloading slop ends the pairing (the chip greys and the tools go) until the bookmark is clicked again. Confluence gets 30 seconds per request and Stop ends one at once. It can't work where Confluence blocks bookmarklets (its Content-Security-Policy) or cuts the link between windows (`Cross-Origin-Opener-Policy`).

**What a reply is doing.** Under "Model" a folded line says what's happening right now (*Waiting for claude-haiku*, *Thinking*, *Running gitlab_read*) with a timer, and when the reply is done, how many steps it took. Click it for every step with its time; click a step for exactly what was asked and what came back, or the model's thinking (shown only for models that send their reasoning). What a model writes just before its tool calls (some models write there what others think) is a note among the steps, so the reply is what it wrote after its last call; the model still gets its notes back. An opened step is at most 200px tall and scrolls; nothing in it is cut, and Ctrl+A inside it selects just that step. It all lives in the tab's memory: after a reload a reply shows its one-line "Read …" summary, and none of it is ever sent to the model.

**When the provider is busy.** A reply the provider turns down as busy or rate-limited (HTTP 429, 500, 502, 503, 504 or 529), before anything has streamed, is asked for again at most twice: after 2 s, then 5 s. A notice says so, and Stop cancels the wait. Nothing else is retried, so text is never repeated.

**One reply at a time.** While a reply is being written the send button is Stop, and Enter stops it too. What it wrote so far stays, and anything you've typed stays in the box for you to send next.

**Edit.** Under each of your messages (when you point at it; always on a touch screen) **Edit** opens your words in a box. **Save** (or Enter) puts the new wording in its place, removes everything after it, and the model answers again; saving it unchanged asks again for a fresh answer. Attachments stay as they were. Esc or Cancel leaves it as it was. Hidden while a reply is being written.

**Unsent drafts.** What you've typed but not sent is kept per chat, and for the next new one, through switching chats and reloads, until the tab closes. Only the text, not attachments.

**Chat titles.** After a chat's first reply, the app sends one short extra request to the same model asking for a title of at most five words (abbreviations allowed). It happens once per chat and the title doesn't change after that. The answer is used only if it's one line of at most 8 words and 60 characters; otherwise, or if the request fails, the chat keeps its first message as its title. The request costs a few hundred tokens, counted in the chat's cost in the usage meter.

**Tools the model can use.** A chat sends only the tools it has a use for, decided again for every message; a plain chat sends none, which is cheapest and works with any model. Every path starts with the folder's name (`test/src/app.js`).

| Tool | What it does | Sent only when |
|---|---|---|
| `list_files` | Lists files in the folder or a subfolder, optionally by pattern (`*.yaml`) | a folder is connected |
| `search_files` | Searches inside files, like grep; matching lines with line numbers | a folder is connected |
| `read_file` | Reads a file, or a range of its lines | a folder is connected |
| `git_log` | Lists commits, by branch, range, file or text | the folder is a git repository |
| `git_diff` | Shows uncommitted changes, one commit, or two compared | the folder is a git repository |
| `gitlab_list` | Lists files in the chat's GitLab project or one of its folders | the chat has a GitLab project connected |
| `gitlab_search` | Searches the project's files; matching lines with line numbers | the chat has a GitLab project connected |
| `gitlab_read` | Reads a file from the project, or a range of its lines | the chat has a GitLab project connected |
| `gitlab_api` | Any read-only GitLab API request for the project (pipelines, jobs and their logs, merge requests, commits, issues, or with an empty path the project itself), with GitLab's links; long JSON in parts, a long job log as its first 100 and last 400 lines | the chat has a GitLab project connected |
| `m365_search` | Searches the user's mail and, with the Files switch on, OneDrive/SharePoint files (KQL) and their 20 most recent Teams chats (plain words); per kind an id, when, who, subject, chat or file name, and a snippet | the chat has Microsoft 365 turned on |
| `m365_calendar` | Lists the user's calendar events between two days, in their time zone, optionally filtered by words | the chat has Microsoft 365 turned on and the Calendar switch is on |
| `m365_read` | Reads one email, Teams chat message, event or file in full, cleaned (no HTML, quoted replies, signature or Teams joining details), long text in parts | the chat has Microsoft 365 turned on |
| `mcpN_<tool>` | A read-only tool of an MCP server you connected in Settings | the server's switch is on in that chat's + menu |
| `confluence_search` | Searches the user's Confluence with a CQL query; per result its page id, title, space, when changed and an excerpt | the chat has Confluence turned on and a Confluence tab is paired |
| `confluence_read` | Reads one Confluence page by id as Markdown, long pages in parts | the chat has Confluence turned on and a Confluence tab is paired |
| `search_paste` | Searches a long paste, like grep | the chat has a pasted chip still in memory |
| `read_paste` | Reads lines of a long paste | the chat has a pasted chip still in memory |

Listing and searching leave out what the folder's `.gitignore` files list. Nothing a tool does can delete or rename files, and git is only ever read.

**Usage meter.** Each request asks LiteLLM to include token usage at the end of the stream (`stream_options.include_usage`), and each reply saves its own counts, timing and cost. On startup the app also reads `/v2/model/info` (or `/model/info`, if that's where your proxy has the data) for each model's context limit, output limit and prices. Each request asks for the model's full output limit (`max_output_tokens`), so a long reply isn't cut short by a lower default; a reply that still hits it says so under the reply. The meter in the chat header, next to the model picker, shows how full the chat's context is, measured against the window of the model that wrote its last reply (so switching chats or picking another model doesn't change a chat's numbers; past 100% it reads `>100%`) and shows what the chat has cost (input written to the provider's cache is priced at the model's `cache_creation_input_token_cost`, read from it at `cache_read_input_token_cost`, each the plain input price when LiteLLM gives none); a model priced at 0 is free, and one without a price shows its cost as unknown. If the proxy allows neither, the meter shows token counts without limits or costs. If your key has a budget, `/key/info` adds it to the meter: spend against the budget and when it resets. A call the provider took but that was stopped or failed before its token report came (it may still be billed) isn't in the figures, so the cost then shows with a `+` (`$0.42+`, at least that much) and the summary says how many calls weren't counted. Each call is priced at its own model's price when it comes, so switching models mid-chat keeps the total right, and a call past 200k input tokens uses the higher `_above_200k_tokens` prices where LiteLLM lists them. **Show detailed stats** in Settings adds a Stats card under each reply: how it ended, then its tokens (sent plus written), total time, writing speed and cost, and below that its tokens split into sent (cached and new) and written, with how many calls to the model the reply took (each sends the whole chat again), and how full the context is.

**Kept fast on purpose.** Theme stylesheets download in the background and only the chosen one is switched on, so themes don't slow the first paint. `boot.js` applies the saved theme before anything shows, so there's no flash of the default. Code colouring loads on first use, a streaming reply only repaints what's needed, and chat search keeps a small in-memory index instead of reloading every chat. The model list shows as soon as the proxy answers; context limits, prices and your budget arrive on their own and never hold up the list (a reply waits for them, since its output limit comes from there). The tool calls in one round all run at once, and their results go back in the order they were asked for. Listing and searching a connected folder reads its subfolders at the same time.

Each component only touches its own part of the page and reports back to `main.js` through callbacks like `onSend` or `onOpen`.

## Testing

`tests/` has about 90 browser checks that run against a fake LiteLLM in roughly 30 seconds. With only Docker:

```sh
docker run --rm -v "$PWD":/app -w /app mcr.microsoft.com/playwright:v1.56.1-noble sh -c "npm ci && npm test"
```

Or with Node.js: `npm ci`, `npx playwright install chromium`, then `npm test`. Playwright is the only dependency and is used for testing only; the app itself still has none. See `tests/README.md`.

## Customising

- **Theme:** add a file in `styles/themes/` and one `<link>` line in `index.html`. See `styles/themes/README.md`.
- **Component:** add `app/components/x.js` and `styles/components/x.css`, create it in `main.js`, and link the CSS in `index.html`. Use tokens (`var(--ink)`, `var(--line)`, …) for colours so every theme applies.
- **Look of everything at once:** change the default tokens at the top of `styles/base.css`.

## Security

- A strict Content-Security-Policy in `index.html`: only this site's own scripts, styles, fonts and images, and connections only to `https://` URLs (and, when slop is served over http on your own computer, to its own files and servers on that computer).
- Model replies are rendered as markdown and always sanitised with DOMPurify; links open in a new tab without access to this page. Remote images in replies are blocked.
- Everything else (titles, your messages, file names) is inserted as plain text, never as HTML.
- Your API key and chats live only in this browser's IndexedDB and are sent nowhere except your LiteLLM URL. Clear the key (Settings saves each box when you leave it) to remove it, or use **Delete all local data**.
- Attachments are read in the browser: images up to 10 MB, text files cut at 100,000 characters. Imported chat files are validated before saving.
- A connected folder is read-only: the browser grants read access only, and nothing in the app can write. The model can only reach files inside the folder you picked, and the browser asks for permission again after a reload. Every path the model sees or gives starts with the folder's name (`test/src/app.js` in a folder called `test`), so it's always clear where a file is; a path without it is refused. Browsers never tell a page where the folder is on your disk, so that's as full as a path gets. Files the model reads are sent to your LiteLLM URL like any message. What listing and searching leave out comes only from the folder's own `.gitignore` files (each one covers its folder and below, as in git), plus `.git` itself; a folder without one is read in full, and a folder you name explicitly is always listed. Searches also skip lockfiles, minified files and binaries, and stop at 100 matching lines. Long files come back 1,000 lines at a time, and files over 4 MB aren't read. Disconnect with the × on the folder chip.
- **Smart paste keeps long pastes in this tab only.** A paste over 500 lines (or about 40,000 characters) becomes a chip instead of text. The model gets the first and last 10 lines and two tools, `search_paste` and `read_paste`, to look at the rest, so it only sends what it needs. The text is never saved: a reload forgets it, and the chat keeps just the chip.
- **slop never writes files; changes come as patches you apply.** With a folder or GitLab project connected, the model is asked to answer change requests with one git patch. A valid patch shows as a block to review: the totals, then one row per file (new and deleted files marked) that opens into its diff. **Copy for terminal** copies one readable command, `git apply --recount --stat --summary --apply` with the patch between `<<'END_OF_PATCH'` and `END_OF_PATCH`. Paste it in your repo folder (any folder works; git just has to be installed) and press Enter: git applies all of it or nothing, and lists what changed. The quoted marker makes the shell treat the patch as plain data, so nothing inside it runs. The model is asked for a four-backtick block, so a ``` line inside the patch (a README's code, say) can't end the block early, and is told the button applies the patch, so it doesn't send you off to run git apply. A patch may start with `diff --git` lines, as `git diff` prints it, or with a `---` line straight followed by a `+++` line, as plain `diff -u` prints it; in that form the copied command gets a `diff --git` line before each file, so git can tell the files apart. A block counts as a patch only if every line is one git patches are made of, no line is the marker itself, and no line has a control character (one a terminal could act on when you paste); otherwise it stays a plain code block with a note naming the line. To undo, `git checkout -- .` (and delete any new files).
- **Git is read-only.** When the connected folder is a git repository, the model also gets `git_log` (commits, filtered by range, path or text) and `git_diff` (uncommitted changes, one commit, or two compared, also as a range like `main..feature`; a file moved without changes shows as one rename, and a merge says it's shown against its first parent). They read the `.git` folder directly in the browser, with no library and no network: nothing can be committed, fetched or pushed. The folder chip shows the branch and how many commits are waiting to push (⇡) or pull (⇣) as of your last fetch, refreshed when you connect, open the chat, after each reply and when you come back to slop from another app or tab. New, untracked files are listed unless a `.gitignore` or `.git/info/exclude` leaves them out. One answer holds about 40,000 characters of diff: a file too big for that shows its start, cut off with a note, and files that don't fit are named (the first 50) for the model to ask for one at a time. Submodules and Git LFS files are named as not compared rather than shown wrong, files outside a sparse checkout are left out as in git, and a worktree or a SHA-256 or reftable repository says plainly that slop can't read it.

## Features

- Model picker with search and recent models
- Attach images (sent to vision models) and text files (inlined) with the button, paste or drag-and-drop; click an image to see it large
- Connect a folder to a chat, read-only, so the model can look through it (Chrome and Edge, models with tool support)
- Git, read-only: when the folder is a repo, the model can read its history and diffs, and the chip shows the branch (e.g. `slop · main ⇡2`)
- Changes as git patches: review each file's diff in the reply, then one Copy for terminal and one paste applies them
- Copy any reply in one click: pastes formatted into Teams, Outlook and Word, and as markdown everywhere else
- Mini window (Chrome and Edge): pop the chat out into a small floating window that stays on top of your terminal; close it to bring the chat back
- Smart paste: paste a long log or command output and the model searches it instead of reading it all, so follow-up questions stay cheap
- Markdown replies with syntax-coloured, copyable code blocks, tables and nested lists
- Chat history with search, export/import, Stop / Retry, Edit, and adding to a reply while it's written
- Themes, switchable in Settings, each with its own code colours
- Usage meter (context used and cost per chat), with optional detailed stats per reply
