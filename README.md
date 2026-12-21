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

For OpenShift (or any container platform), the `Dockerfile` builds the image. The image is `nginx-unprivileged`, so it runs under OpenShift's arbitrary UIDs. `nginx.conf` turns on gzip, has the browser re-check app files on each load (so a new release is never mixed with old cached files), caches fonts for a month, and stops other sites from embedding the page.

**GitHub Pages (demo).** `.github/workflows/site.yml` runs the linter and the tests on every push to `main`, then publishes the app's files (the same set as the image) only if they all pass. If any fails, the site stays as it was and GitHub emails you; the code on `main` stays as it is. Set **Settings → Pages → Source** to "GitHub Actions". Without a LiteLLM URL and key the app just waits for one.

## Defaults for everyone (config.json, optional)

A `config.json` in the web root sets slop up for everyone who opens it, so people don't have to type the same addresses into Settings. Each value is a default: it fills a setting (shown greyed in the box) until someone changes it in Settings, and their own value always wins. Without a `config.json`, the app is exactly as described above. The repo never contains your details: `config.json` is in `.gitignore` and isn't copied into the image.

```json
{
  "baseUrl": "https://llm.example.com",
  "theme": "linen",
  "gitlabUrl": "https://gitlab.example.com",
  "gitlabClientId": "GITLAB_APPLICATION_ID",
  "m365Tenant": "TENANT_ID",
  "m365ClientId": "CLIENT_ID"
}
```

- Every key is optional, and each is text. These are the only settings it can set; anything else is refused with a message in Settings, and the rest of the file still applies.
- The model and the system prompt stay each person's own (Settings remembers the last model you picked), so one edit here can't change everyone's chats.
- `theme` is one of the themes' ids: `linen`, `bauhaus`, `highlight`, or `""` for the plain look.
- **Never put a secret in it.** Anyone who can load the page can read `config.json`, so `apiKey` is refused. The GitLab and Microsoft 365 client IDs aren't secrets (both are public, single-page apps).
- **Changing it reaches everyone.** slop reads `config.json` on every load and doesn't copy it into anyone's browser, so an edit applies on the next reload to everyone who hasn't changed that setting. People who did keep their own value; emptying the box goes back to the default.
- MCP servers aren't included: each one keeps its own token and tool list in the browser, so people still connect them in Settings.

**Provide it** (copy `config.example.json` and fill it in):

Locally, put `config.json` in this folder next to `index.html`. On OpenShift, mount it as that one file from a ConfigMap:

```sh
oc create configmap chat-config --from-file=config.json
#   in the Deployment:
#   volumes:      [{ name: config, configMap: { name: chat-config } }]
#   volumeMounts: [{ name: config, mountPath: /usr/share/nginx/html/config.json, subPath: config.json }]
```

To change it later: `oc create configmap chat-config --from-file=config.json --dry-run=client -o yaml | oc apply -f -`, then restart the pods (`oc rollout restart deployment/<name>`), because a ConfigMap mounted with `subPath` isn't updated in running pods.

## How it's organised

```
index.html        the page
style.css         the whole look, built on tokens; themes/ only change tokens
app/
  main.js         the state, and what each click and key does to it
  chat.js         one reply: history, system prompt, the tool loop, the steps it shows
  api.js          LiteLLM: models, prices, the streaming request
  store.js        chats and settings in IndexedDB, config.json, export and import
  view.js         drawing: messages and their steps, chat list, chips, + menu, usage line
  markdown.js     safe markdown, coloured code blocks with Copy
  patch.js        git patches: the block, and the Copy for terminal command
  paste.js        long pastes the model searches
  read.js         reading text in numbered lines, search; shared by the tools
  grep.js         the search worker, so a search that never ends can be stopped
  signin.js       browser sign-in (PKCE) for GitLab and Microsoft 365
  dom.js, boot.js tiny helpers; boot.js applies the theme before the page shows
  tools/          one file per connector, all the same shape (see CLAUDE.md)
    folder.js     a local folder, read-only
    gitlab.js     a GitLab project, read-only
    m365.js       Microsoft 365 mail and Teams chats, read-only
    mcp.js        any MCP server, read-only tools only
    web.js        web pages from an allow list, read-only
```

A reply works like this: `chat.js` asks every connector what this chat has (its tools and its line in the system prompt), streams the answer, runs the tools the model asks for (all at once, up to 20 rounds), and sends their results back until the model answers. While it works, a status line says what it's doing; what it did folds into a list of steps under the reply (its thinking, and each tool call with what it asked and what came back). Tools go to the model only in chats that turn something on, so plain chats work with models that can't use tools.

## Built in

- **Paste**: a paste over 500 lines or 40,000 characters becomes a chip. The model gets the first and last lines and searches the rest with `search_paste` and `read_paste`. Kept only until the page reloads.
- **Patches**: with a folder or GitLab project on, the model answers change requests with one git patch. It shows as a block with a row per file and **Copy for terminal**, which copies one `git apply --recount --stat --summary --apply` command with the patch between `<<'END_OF_PATCH'` and `END_OF_PATCH`. Paste it in the repo and press Enter: git applies all of it or nothing. A block that breaks the rules (a line that isn't part of a patch, the marker itself, a control character) stays a plain code block with a note.

## Connectors

All optional, all read-only, each turned on per chat from the **+** menu and shown as a chip (× takes it off).

- **Folder** (Chrome and Edge): `list_files`, `search_files`, `read_file`. Paths start with the folder's name; anything outside it is refused. What's left out comes only from the folder's `.gitignore` files. The chip shows the git branch.
- **GitLab**: connect in Settings with a GitLab application (scopes `openid read_api`, not confidential, redirect URI this page's address). Pick a project from the list of yours (or type `group/project@branch`), and click its chip to pick another branch. Tools: `gitlab_list`, `gitlab_search`, `gitlab_read`, and `gitlab_api` for pipelines, jobs and their logs, merge requests and the rest (GET only; long logs come as their start and end).
- **Microsoft 365**: connect in Settings with the tenant ID and an Entra app's client ID (a single-page app, redirect URI this page's address). Asks only for `Mail.Read` and `Chat.Read`. Tools: `m365_search` (mail, chats or all) and `m365_read`.
- **MCP servers**: add any server's address (and token, if it needs one) in Settings. Only tools the server marks read-only are offered; the rest are counted as hidden. The server has to allow this page's address (CORS).
- **Web**: list the sites slop may read in Settings (or `webAllow` in config.json): `docs.example.com` is that host only, `*.example.com` every host under example.com but not example.com itself. Tools: `web_find` (numbered lines matching a pattern) and `web_read` (the page as plain text, 200 lines at a time, without scripts, menus or footers). Only https, never with your cookies; a redirect off the list is refused. The browser reads the page, so the site has to allow this page's address (CORS), and many don't.

A sign-in that grants more than reading is refused. Tokens live in the tab's session storage, not saved with the chats.

## Testing

```sh
npm ci
npx playwright install chromium
npm test              # every suite; npm test -- folder for one; -- --all prints every check
npx eslint .
```

The suites run the real page in a headless browser against a fake LiteLLM, GitLab and Microsoft 365 (`tests/servers.mjs`) and a fake MCP server (`tests/suites/mcp.mjs`). GitHub runs the linter and tests on every push; on `main` it publishes the site only when they pass.

## Security

- A strict Content-Security-Policy in `index.html`: only this site's own scripts, styles, fonts and images, and connections only to `https://` URLs (and, when slop is served over http on your own computer, to its own files and servers on that computer).
- Replies are rendered as markdown and always sanitised with DOMPurify; everything else (titles, your messages, file names) goes in as plain text.
- Your API key and chats live only in this browser's IndexedDB and go nowhere but your LiteLLM URL. **Delete all local data** in Settings removes them.
- Attachments are read in the browser: images up to 10 MB, text files cut at 100,000 characters. Imported chats are checked before they're saved.
- Nothing in the app writes files or changes anything elsewhere. Changes come as patches you review and apply yourself.
