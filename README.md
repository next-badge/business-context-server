# Business Context server

A small, read-only MCP server on your own Cloudflare account. It serves the Markdown files of your private AI Brain repository on GitHub to your Hermes agent.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/next-badge/business-context-server)

**Setting it up:** follow [MEMBER-SETUP.md](MEMBER-SETUP.md). No terminal.

## What it does

| Address | What |
|---|---|
| `POST /mcp` | MCP over Streamable HTTP (JSON responses). Needs `Authorization: Bearer <ACCESS_KEY>`. |
| `GET /` | Check page: whether each setting is present, whether GitHub can be read, what to paste into Hermes. Never shows a value. |
| `GET /health` | The same check as JSON. |

Tools: `context_index` (list `.md` paths), `context_read` (one file by path, in slices for long files), `context_search` (whole-word match, paths plus up to three matching lines).

Never served: anything not ending in `.md`, any folder named `confidential` at any depth, hidden folders (`.git`, `.claude`, ...), files over 1 MB.

## Settings

All four are Worker secrets (or variables), set on the Deploy to Cloudflare setup page or in the dashboard. None live in a file.

| Name | Required | What |
|---|---|---|
| `GITHUB_TOKEN` | yes | Fine-grained token, **Only select repositories** (the brain repo), **Contents: Read-only** |
| `GITHUB_REPO` | yes | `owner/name` |
| `GITHUB_BRANCH` | no | Defaults to `main` |
| `ACCESS_KEY` | yes | At least 32 characters. The check page offers a fresh one while it is missing |

The server refuses `/mcp` with 503 until `ACCESS_KEY` is a real key, and with 401 for a missing or wrong bearer.

## How it reads GitHub

One `commits/<branch>` call (the latest sha) at most every 30 seconds, and one tarball download when the sha changes. The files live in the Worker's memory between requests. Two GitHub calls per refresh keeps it inside the free plan's subrequest limit no matter how many files the brain holds. No KV, no database, nothing to provision.

## Develop and test

Needs Node and wrangler.

```
npm test
```

`test/run.sh` starts a fake GitHub (`test/mock-github.mjs`, serving `test/fixture/` as a GitHub-style tarball) and two `wrangler dev` Workers, then runs `test/e2e.mjs`: auth (no key, wrong key), the MCP handshake, index, read, search, refusals (`confidential/`, hidden folders, non-`.md`, `..`), and the check page. Nothing leaves the machine. `GITHUB_API_BASE` exists only to point the Worker at the fake; never set it in Cloudflare.

## Publishing this as the template (Next Badge, once)

The Deploy to Cloudflare button only works from a **public** GitHub repository whose root is this folder. The template holds no secrets.

1. On github.com, create a new **public** repository, for example `business-context-server`, with no README.
2. Copy the contents of this folder into it, including the hidden files `.dev.vars.example` and `.gitignore`. `.dev.vars.example` is what makes the setup page ask for the secrets.
3. Commit and push.
4. In this README and in `MEMBER-SETUP.md`, replace `next-badge` with the owner of that repository. Commit and push.
5. Click the button yourself once with a test repository before giving it to members.
