# Tests

Browser tests for the whole app, in seven suites: `app` (chatting, steps and endings, Stop, Retry, Edit, saved chats, models and usage, safe markdown, themes), `folder`, `paste` (long pastes and patches), `gitlab`, `m365`, `mcp` and `web`. They run the real page against a fake LiteLLM, GitLab, Microsoft 365 and MCP server, so no real server or key is needed.

Nothing here is part of the deployed app: the Dockerfile only copies the app's own files. On GitHub, every push to a branch other than main runs them (`.github/workflows/tests.yml`) and keeps pictures of the app (`tests/shots/`) as a download on the run.

## Run them

**With Docker only** (uses Microsoft's Playwright image, which matches the pinned version):

```sh
docker run --rm -v "$PWD":/app -w /app mcr.microsoft.com/playwright:v1.56.1-noble sh -c "npm ci && npm test"
```

**With Node.js:**

```sh
npm ci
npx playwright install chromium
npm test                 # every suite
npm test -- folder       # one suite
npm test -- --all        # print every check, not just failures
SHOTS=1 npm test         # also save pictures in tests/shots/
```

## What's here

```
run.mjs        starts the servers, runs every suite, prints the results
servers.mjs    the app's web server and the fake LiteLLM, GitLab and Microsoft 365 (Node built-ins only)
helpers.mjs    shared steps: open the app connected to the fake LiteLLM, send a message, pick a model
suites/        app.mjs, folder.mjs, paste.mjs, gitlab.mjs, m365.mjs, mcp.mjs, web.mjs
```

The only dependency is Playwright, pinned to one exact version in `package.json`. If you change it, change the Docker image tag above to match.
