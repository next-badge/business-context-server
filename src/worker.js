// worker.js
// Business Context server: a read-only MCP server (Streamable HTTP, JSON responses) that
// serves the Markdown files of one private GitHub repository.
//
//   POST /mcp     JSON-RPC. Needs "Authorization: Bearer <ACCESS_KEY>".
//   GET  /        Check page: is each setting present, can GitHub be read. Never shows a value.
//   GET  /health  The same check as JSON.
//
// Settings (Worker secrets or variables, never in a file):
//   GITHUB_TOKEN   fine-grained token, Contents: read-only, this one repository
//   GITHUB_REPO    owner/name
//   GITHUB_BRANCH  optional, default "main"
//   ACCESS_KEY     at least 32 characters; Hermes sends it as the bearer token
//
// The repository is downloaded as one tarball (a single GitHub call, so it stays inside
// the free plan's subrequest limit) and kept in memory. Every CHECK_SECONDS the Worker
// asks GitHub for the branch's latest commit and downloads again only if it changed.

import { handleRpc, SERVER_INFO, readTar, keepForServing } from "./context_core.js";

const CHECK_SECONDS = 30;
const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024; // unpacked repository size we are willing to read
const MIN_KEY_LENGTH = 32;
const PLACEHOLDERS = ["paste-your", "your-github-name", "leave-this", "change-me"];

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
  "access-control-max-age": "86400",
};

let snapshot = { key: null, sha: null, files: null, checkedAt: 0 };

// ---- Settings ------------------------------------------------------------------

function isPlaceholder(v) {
  const s = String(v || "").toLowerCase();
  return PLACEHOLDERS.some((p) => s.includes(p));
}

function settings(env) {
  const token = String(env.GITHUB_TOKEN || "").trim();
  const repo = String(env.GITHUB_REPO || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  const branch = String(env.GITHUB_BRANCH || "").trim() || "main";
  const key = String(env.ACCESS_KEY || "").trim();
  const status = {
    GITHUB_TOKEN: !token ? "missing" : isPlaceholder(token) ? "example" : "ok",
    GITHUB_REPO: !repo ? "missing" : isPlaceholder(repo) ? "example" : /^[\w.-]+\/[\w.-]+$/.test(repo) ? "ok" : "malformed",
    GITHUB_BRANCH: env.GITHUB_BRANCH ? "ok" : "default",
    ACCESS_KEY: !key ? "missing" : isPlaceholder(key) ? "example" : key.length < MIN_KEY_LENGTH ? "short" : "ok",
  };
  return { token, repo, branch, key, status };
}

// ---- GitHub --------------------------------------------------------------------

class GitHubError extends Error {
  constructor(message, kind) {
    super(message);
    this.kind = kind;
  }
}

function apiBase(env) {
  // GITHUB_API_BASE exists only for the local tests (a fake GitHub). Never set it in Cloudflare.
  return String(env.GITHUB_API_BASE || "https://api.github.com").replace(/\/+$/, "");
}

function ghHeaders(s, accept) {
  return {
    authorization: `Bearer ${s.token}`,
    accept,
    "user-agent": "business-context-server",
    "x-github-api-version": "2022-11-28",
  };
}

async function explain(res, s, env) {
  if (res.status === 401) return new GitHubError("GitHub says the token is wrong or has expired. Make a new token (MEMBER-SETUP.md, step 1) and paste it into GITHUB_TOKEN.", "token");
  if (res.status === 403 || res.status === 429) return new GitHubError("GitHub refused or rate-limited the request (HTTP " + res.status + "). Wait a minute and try again. If it keeps happening, check the token has Contents: Read-only.", "forbidden");
  if (res.status === 404 || res.status === 422 || res.status === 409) {
    // Repository or branch? Ask once more to say which.
    const r = await fetch(`${apiBase(env)}/repos/${s.repo}`, { headers: ghHeaders(s, "application/vnd.github+json") });
    if (r.status === 404) return new GitHubError("GitHub cannot find that repository with this token. Check GITHUB_REPO is exactly your-name/repo-name, and that the token was given access to that repository.", "repo");
    if (res.status === 409) return new GitHubError("The repository is empty. Commit and push your brain from GitHub Desktop first.", "empty");
    return new GitHubError(`The repository has no branch called "${s.branch}". Check the branch name in GitHub Desktop and set GITHUB_BRANCH to it.`, "branch");
  }
  return new GitHubError("GitHub answered HTTP " + res.status + ". Try again in a minute.", "github");
}

async function latestSha(s, env) {
  const res = await fetch(`${apiBase(env)}/repos/${s.repo}/commits/${encodeURIComponent(s.branch)}`, {
    headers: ghHeaders(s, "application/vnd.github.sha"),
  });
  if (!res.ok) throw await explain(res, s, env);
  return (await res.text()).trim();
}

async function download(s, sha, env) {
  const res = await fetch(`${apiBase(env)}/repos/${s.repo}/tarball/${sha}`, {
    headers: ghHeaders(s, "application/vnd.github+json"),
    redirect: "follow",
  });
  if (!res.ok) throw await explain(res, s, env);
  const reader = res.body.pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_ARCHIVE_BYTES) {
      await reader.cancel();
      throw new GitHubError("The repository is too big to read (over 50 MB unpacked). Move large files such as videos out of the brain repository.", "size");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    bytes.set(c, off);
    off += c.length;
  }
  return readTar(bytes, keepForServing);
}

async function getFiles(env) {
  const s = settings(env);
  const cacheKey = `${s.repo}@${s.branch}`;
  const now = Date.now();
  if (snapshot.files && snapshot.key === cacheKey && now - snapshot.checkedAt < CHECK_SECONDS * 1000) return snapshot.files;
  const sha = await latestSha(s, env);
  if (!(snapshot.files && snapshot.key === cacheKey && snapshot.sha === sha)) {
    const files = await download(s, sha, env);
    snapshot = { key: cacheKey, sha, files, checkedAt: now };
  } else {
    snapshot.checkedAt = now;
  }
  return snapshot.files;
}

// ---- Key check -------------------------------------------------------------------

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

async function sameSecret(a, b) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// ---- HTTP helpers -----------------------------------------------------------------

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS },
  });
}

function text(message, status, extra = {}) {
  return new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...CORS, ...extra } });
}

function freshKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""); // 48 characters
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const SAYS = {
  ok: ["good", "Set."],
  default: ["good", "Not set, so it uses main. That is right for most people."],
  missing: ["bad", "Missing. Add it in Cloudflare: your Worker, Settings, Variables and Secrets."],
  example: ["bad", "Still the example text from the setup page. Replace it with your real value."],
  malformed: ["bad", "Does not look like your-name/repo-name. Copy it from the address of your repository on github.com."],
  short: ["bad", "Too short. It must be at least 32 characters. Use the fresh key below."],};

async function check(env) {
  const s = settings(env);
  let github = { ok: false, message: "Not checked yet: fix the GitHub settings above first." };
  if (s.status.GITHUB_TOKEN === "ok" && s.status.GITHUB_REPO === "ok") {
    try {
      const files = await getFiles(env);
      github = { ok: true, files: Object.keys(files).length, message: `Connected. ${Object.keys(files).length} Markdown files can be read.` };
    } catch (e) {
      github = { ok: false, message: e instanceof GitHubError ? e.message : "Could not reach GitHub: " + (e && e.message ? e.message : String(e)) };
    }
  }
  const ready = github.ok && s.status.ACCESS_KEY === "ok";
  return { s, github, ready };
}

function page(origin, c) {
  const rows = Object.entries(c.s.status)
    .map(([name, st]) => {
      const [cls, msg] = SAYS[st];
      return `<tr><td><code>${name}</code></td><td class="${cls}">${cls === "good" ? "OK" : "Fix"}</td><td>${esc(msg)}</td></tr>`;
    })
    .join("");
  const keyBox = c.s.status.ACCESS_KEY === "ok" ? "" : `
<h2>A fresh key for ACCESS_KEY</h2>
<p>Copy this key and keep it somewhere safe, like your password manager. Put it in Cloudflare as <code>ACCESS_KEY</code>, then put the same key in Hermes. This page makes a new one every time you open it, and it does not keep it.</p>
<p><code class="key">${freshKey()}</code></p>`;
  const hermes = `
<h2>What you put into Hermes</h2>
<p>In Hermes, open <b>MCP</b> and click <b>Add server</b>.</p>
<p>Name: <code>business_context</code></p>
<p>Address (URL): <code>${esc(origin)}/mcp</code></p>
<p>Authentication: <b>Bearer</b>. Paste your ACCESS_KEY as the token.</p>
<p>Hermes keeps the key in its own settings and sends <code>Authorization: Bearer ${"${MCP_BUSINESS_CONTEXT_API_KEY}"}</code> for you.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Business Context: check</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#1a1a1a}
table{border-collapse:collapse;width:100%}td{border-bottom:1px solid #ddd;padding:8px;vertical-align:top}
.good{color:#0a7a2f;font-weight:700}.bad{color:#b00020;font-weight:700}code{background:#f2f2f2;padding:2px 5px;border-radius:4px}
.key{font-size:15px;word-break:break-all}.banner{padding:12px 16px;border-radius:8px;font-weight:700}
.ready{background:#e6f4ea;color:#0a7a2f}.notready{background:#fdecea;color:#b00020}</style></head><body>
<h1>Business Context</h1>
<p class="banner ${c.ready ? "ready" : "notready"}">${c.ready ? "Ready. Your Hermes agent can connect." : "Not ready yet. Fix the red lines below, then reload this page."}</p>
<h2>Your settings</h2>
<p>This page only says whether each setting is there. It never shows what is inside.</p>
<table>${rows}</table>
<h2>GitHub</h2>
<p class="${c.github.ok ? "good" : "bad"}">${esc(c.github.message)}</p>
${keyBox}
${hermes}
<p style="color:#666;font-size:14px">${esc(SERVER_INFO.name)} ${esc(SERVER_INFO.version)}. Read-only. Serves .md files only, never the confidential folder.</p>
</body></html>`;
}

// ---- Entry point --------------------------------------------------------------------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/" || path === "/health") {
      if (request.method !== "GET" && request.method !== "HEAD") return text("Method not allowed", 405, { allow: "GET" });
      const c = await check(env);
      if (path === "/health") {
        return json({
          ok: c.ready,
          server: SERVER_INFO.name,
          version: SERVER_INFO.version,
          settings: c.s.status,
          github: { ok: c.github.ok, files: c.github.files, message: c.github.message },
        });
      }
      return new Response(page(url.origin, c), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }

    if (path !== "/mcp") return text("Not found. The MCP address is /mcp.", 404);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    const s = settings(env);
    if (s.status.ACCESS_KEY !== "ok") {
      return text("This server is not set up yet: ACCESS_KEY is missing or too short. Open the home page of this address to see what to fix.", 503);
    }
    const m = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") || "");
    if (!m || !(await sameSecret(m[1], s.key))) {
      return text("Unauthorized: send the header Authorization: Bearer <your ACCESS_KEY>.", 401, { "www-authenticate": 'Bearer realm="business-context"' });
    }

    if (request.method === "GET") return text("No server-initiated stream here. POST JSON-RPC to this path.", 405, { allow: "POST" });
    if (request.method !== "POST") return text("Method not allowed", 405, { allow: "POST" });

    let body;
    try {
      body = await request.json();
    } catch (e) {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }

    const ctx = { getFiles: () => getFiles(env) };
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((msg) => handleRpc(msg, ctx)))).filter(Boolean);
      return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
    }
    const res = await handleRpc(body, ctx);
    return res ? json(res) : new Response(null, { status: 202, headers: CORS });
  },
};
