// Business Context server, one file. Paste all of this into your Worker in the Cloudflare dashboard.
// Built from src/ in this repository. Do not edit by hand: change src/ and rebuild.
var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/context_core.js
var SERVER_INFO = { name: "business-context", version: "1.0.0" };
var PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
var DEFAULT_PROTOCOL = "2025-06-18";
var MAX_FILE_BYTES = 1024 * 1024;
var READ_SLICE_CHARS = 8e4;
var INSTRUCTIONS = [
  "Read-only access to the owner's Business Context: the Markdown files of their AI Brain,",
  "read from their private GitHub repository. Use context_search to find files by words",
  "(use the words the files would use, try two or three phrasings), context_index to list",
  "what exists, and context_read to read a whole file before you rely on it. Snippets are",
  "pointers, not sources. If the files do not hold an answer, say so instead of guessing.",
  "Nothing here can be changed through this server."
].join(" ");
var TOOLS = [
  {
    name: "context_index",
    description: 'List the Markdown files in the Business Context, with their sizes. Optional folder narrows the list (for example "vault/sell").',
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string", description: "Only list files under this folder" }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  },
  {
    name: "context_read",
    description: 'Read one Markdown file by its path, as listed by context_index (for example "brain/company.md"). Long files come back in slices; follow the start_line hint to continue.',
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path of the file, as listed by context_index" },
        start_line: { type: "integer", minimum: 1, description: "First line to return (default 1)" }
      },
      required: ["path"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  },
  {
    name: "context_search",
    description: "Word search across the Business Context. Matches whole words, ignoring case. Files holding every word come first. Wrap a phrase in double quotes to match it exactly. Returns paths with up to three matching lines each.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to look for" },
        folder: { type: "string", description: "Only search under this folder" },
        max_results: { type: "integer", minimum: 1, maximum: 50, description: "Default 10" }
      },
      required: ["query"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  }
];
function refusal(path) {
  const p = String(path || "");
  if (!p) return "No path given.";
  const segs = p.split("/");
  if (p.startsWith("/") || segs.some((s) => s === "" || s === "." || s === "..")) {
    return "That path is not allowed. Use a path exactly as context_index lists it.";
  }
  if (segs.some((s) => s.toLowerCase() === "confidential")) {
    return "The confidential folder is never served.";
  }
  if (segs.some((s) => s.startsWith("."))) return "Hidden folders and files are never served.";
  if (!/\.md$/i.test(p)) return "Only Markdown (.md) files are served.";
  return null;
}
__name(refusal, "refusal");
function cleanPath(input) {
  return String(input || "").trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}
__name(cleanPath, "cleanPath");
function normFolder(folder) {
  const f = cleanPath(folder).replace(/\/+$/, "");
  return f ? f + "/" : "";
}
__name(normFolder, "normFolder");
function cString(bytes, start, len) {
  let end = start;
  while (end < start + len && bytes[end] !== 0) end++;
  return new TextDecoder().decode(bytes.subarray(start, end));
}
__name(cString, "cString");
function octal(bytes, start, len) {
  const s = cString(bytes, start, len).trim();
  return s ? parseInt(s, 8) : 0;
}
__name(octal, "octal");
function paxRecords(text2) {
  const out = {};
  let i = 0;
  while (i < text2.length) {
    const sp = text2.indexOf(" ", i);
    if (sp < 0) break;
    const len = parseInt(text2.slice(i, sp), 10);
    if (!len) break;
    const rec = text2.slice(sp + 1, i + len - 1);
    const eq = rec.indexOf("=");
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}
__name(paxRecords, "paxRecords");
function readTar(bytes, keep) {
  const files = {};
  let off = 0;
  let paxPath = null;
  while (off + 512 <= bytes.length) {
    const header = bytes.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 48);
    const dataStart = off + 512;
    const dataEnd = dataStart + size;
    off = dataStart + Math.ceil(size / 512) * 512;
    if (type === "x") {
      paxPath = paxRecords(new TextDecoder().decode(bytes.subarray(dataStart, dataEnd))).path || null;
      continue;
    }
    if (type === "g") continue;
    let name = paxPath;
    paxPath = null;
    if (!name) {
      const prefix = cString(header, 345, 155);
      const base = cString(header, 0, 100);
      name = prefix ? prefix + "/" + base : base;
    }
    if (type !== "0" && type !== "\0") continue;
    const slash = name.indexOf("/");
    const path = slash >= 0 ? name.slice(slash + 1) : name;
    if (!path || !keep(path, size)) continue;
    files[path] = new TextDecoder().decode(bytes.subarray(dataStart, dataEnd));
  }
  return files;
}
__name(readTar, "readTar");
function keepForServing(path, size) {
  return refusal(path) === null && size <= MAX_FILE_BYTES;
}
__name(keepForServing, "keepForServing");
function kb(n) {
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`;
}
__name(kb, "kb");
function renderIndex(files, args = {}) {
  const folder = normFolder(args.folder);
  const paths = Object.keys(files).filter((p) => p.startsWith(folder)).sort();
  if (!paths.length) {
    return folder ? `No Markdown files under ${folder}. Call context_index with no folder to see everything.` : "The Business Context holds no Markdown files yet.";
  }
  const lines = paths.map((p) => `- ${p} (${kb(new TextEncoder().encode(files[p]).length)})`);
  return `${paths.length} Markdown file${paths.length === 1 ? "" : "s"}${folder ? " under " + folder : ""}:
${lines.join("\n")}`;
}
__name(renderIndex, "renderIndex");
function renderRead(files, args = {}) {
  const path = cleanPath(args.path);
  const why = refusal(path);
  if (why) return { error: why };
  let text2 = files[path];
  if (text2 == null) {
    const lower = path.toLowerCase();
    const hit = Object.keys(files).find((p) => p.toLowerCase() === lower);
    if (!hit) return { error: `No file at ${path}. Call context_index or context_search to find the right path.` };
    text2 = files[hit];
  }
  const lines = text2.split("\n");
  const start = Math.max(1, parseInt(args.start_line, 10) || 1);
  if (start > lines.length) return { error: `${path} has only ${lines.length} lines.` };
  let out = "";
  let end = start - 1;
  while (end < lines.length && out.length + lines[end].length + 1 <= READ_SLICE_CHARS) {
    out += lines[end] + "\n";
    end++;
  }
  if (end === start - 1) {
    out = lines[end].slice(0, READ_SLICE_CHARS) + "\n";
    end++;
  }
  const more = end < lines.length ? `
[Truncated at line ${end} of ${lines.length}. Continue with start_line=${end + 1}.]` : "";
  return { text: `# ${path}${start > 1 ? ` (from line ${start})` : ""}

${out}${more}` };
}
__name(renderRead, "renderRead");
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
__name(escapeRe, "escapeRe");
var STOP = /* @__PURE__ */ new Set(["a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "how", "i", "in", "is", "it", "my", "of", "on", "or", "our", "the", "this", "to", "we", "what", "when", "where", "which", "who", "why", "with", "you", "your"]);
function parseQuery(query) {
  const terms = [];
  const q = String(query || "");
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  while (m = re.exec(q)) {
    if (m[1]) {
      const phrase = m[1].trim();
      if (phrase) terms.push({ text: phrase, phrase: true });
    } else {
      const w = m[2].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      if (w && !STOP.has(w.toLowerCase())) terms.push({ text: w, phrase: false });
    }
  }
  return terms;
}
__name(parseQuery, "parseQuery");
function termRe(term) {
  const body = escapeRe(term.text).replace(/\s+/g, "\\s+");
  const tail = term.phrase ? "" : "(?:s|es)?";
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}${tail}(?![\\p{L}\\p{N}])`, "giu");
}
__name(termRe, "termRe");
function clip(line, max = 220) {
  const t = line.trim();
  return t.length > max ? t.slice(0, max - 3) + "..." : t;
}
__name(clip, "clip");
function search(files, args = {}) {
  const terms = parseQuery(args.query);
  if (!terms.length) return { error: "Give at least one word to search for." };
  const folder = normFolder(args.folder);
  const max = Math.min(50, Math.max(1, parseInt(args.max_results, 10) || 10));
  const res = terms.map(termRe);
  const hits = [];
  for (const [path, text2] of Object.entries(files)) {
    if (!path.startsWith(folder)) continue;
    const hay = path + "\n" + text2;
    const counts = res.map((re) => (hay.match(re) || []).length);
    const held = counts.filter((c) => c > 0).length;
    if (!held) continue;
    const total = counts.reduce((a, b) => a + b, 0);
    const lines = text2.split("\n");
    const snippets = [];
    for (let i = 0; i < lines.length && snippets.length < 3; i++) {
      if (res.some((re) => {
        re.lastIndex = 0;
        return re.test(lines[i]);
      })) snippets.push(`  ${i + 1}: ${clip(lines[i])}`);
    }
    res.forEach((re) => re.lastIndex = 0);
    hits.push({ path, held, total, snippets });
  }
  if (!hits.length) return { text: `No file matches ${terms.map((t) => `"${t.text}"`).join(" ")}${folder ? " under " + folder : ""}. Try other words the files would use.` };
  hits.sort((a, b) => b.held - a.held || b.total - a.total || a.path.localeCompare(b.path));
  const all = hits.filter((h) => h.held === terms.length).length;
  const shown = hits.slice(0, max);
  const head = all ? `${hits.length} file${hits.length === 1 ? "" : "s"} matched; ${all} hold every word.` : `No file holds every word; showing files with the most of them.`;
  const body = shown.map((h) => `${h.path} (${h.total} match${h.total === 1 ? "" : "es"})
${h.snippets.join("\n")}`).join("\n\n");
  return { text: `${head}

${body}${hits.length > max ? `

[${hits.length - max} more. Narrow with folder or add a word.]` : ""}` };
}
__name(search, "search");
function ok(id, result) {
  return { jsonrpc: "2.0", id, result };
}
__name(ok, "ok");
function err(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}
__name(err, "err");
function toolText(text2, isError) {
  const r = { content: [{ type: "text", text: text2 }] };
  if (isError) r.isError = true;
  return r;
}
__name(toolText, "toolText");
async function callTool(name, args, ctx) {
  args = args && typeof args === "object" ? args : {};
  if (name === "context_read") {
    const why = refusal(cleanPath(args.path));
    if (why) return toolText(why, true);
  }
  const files = await ctx.getFiles();
  if (name === "context_index") return toolText(renderIndex(files, args));
  const out = name === "context_read" ? renderRead(files, args) : search(files, args);
  return out.error ? toolText(out.error, true) : toolText(out.text);
}
__name(callTool, "callTool");
async function handleRpc(msg, ctx) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return err(null, -32600, "Invalid Request");
  const id = msg.id === void 0 ? null : msg.id;
  const isNotification = msg.id === void 0;
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return isNotification ? null : err(id, -32600, "Invalid Request");
  }
  if (msg.method.startsWith("notifications/") || isNotification) return null;
  const params = msg.params && typeof msg.params === "object" ? msg.params : {};
  switch (msg.method) {
    case "initialize": {
      const asked = params.protocolVersion;
      return ok(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : DEFAULT_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: TOOLS });
    case "tools/call": {
      if (!TOOLS.some((t) => t.name === params.name)) return err(id, -32602, `Unknown tool: ${params.name}`);
      try {
        return ok(id, await callTool(params.name, params.arguments, ctx));
      } catch (e) {
        return ok(id, toolText("Could not read the Business Context: " + (e && e.message ? e.message : String(e)), true));
      }
    }
    default:
      return err(id, -32601, `Method not found: ${msg.method}`);
  }
}
__name(handleRpc, "handleRpc");

// src/worker.js
var CHECK_SECONDS = 30;
var MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
var MIN_KEY_LENGTH = 32;
var PLACEHOLDERS = ["paste-your", "your-github-name", "leave-this", "change-me"];
var CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
  "access-control-max-age": "86400"
};
var snapshot = { key: null, sha: null, files: null, checkedAt: 0 };
function isPlaceholder(v) {
  const s = String(v || "").toLowerCase();
  return PLACEHOLDERS.some((p) => s.includes(p));
}
__name(isPlaceholder, "isPlaceholder");
function settings(env) {
  const token = String(env.GITHUB_TOKEN || "").trim();
  const repo = String(env.GITHUB_REPO || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  const branch = String(env.GITHUB_BRANCH || "").trim() || "main";
  const key = String(env.ACCESS_KEY || "").trim();
  const status = {
    GITHUB_TOKEN: !token ? "missing" : isPlaceholder(token) ? "example" : "ok",
    GITHUB_REPO: !repo ? "missing" : isPlaceholder(repo) ? "example" : /^[\w.-]+\/[\w.-]+$/.test(repo) ? "ok" : "malformed",
    GITHUB_BRANCH: env.GITHUB_BRANCH ? "ok" : "default",
    ACCESS_KEY: !key ? "missing" : isPlaceholder(key) ? "example" : key.length < MIN_KEY_LENGTH ? "short" : "ok"
  };
  return { token, repo, branch, key, status };
}
__name(settings, "settings");
var GitHubError = class extends Error {
  static {
    __name(this, "GitHubError");
  }
  constructor(message, kind) {
    super(message);
    this.kind = kind;
  }
};
function apiBase(env) {
  return String(env.GITHUB_API_BASE || "https://api.github.com").replace(/\/+$/, "");
}
__name(apiBase, "apiBase");
function ghHeaders(s, accept) {
  return {
    authorization: `Bearer ${s.token}`,
    accept,
    "user-agent": "business-context-server",
    "x-github-api-version": "2022-11-28"
  };
}
__name(ghHeaders, "ghHeaders");
async function explain(res, s, env) {
  if (res.status === 401) return new GitHubError("GitHub says the token is wrong or has expired. Make a new token (MEMBER-SETUP.md, step 1) and paste it into GITHUB_TOKEN.", "token");
  if (res.status === 403 || res.status === 429) return new GitHubError("GitHub refused or rate-limited the request (HTTP " + res.status + "). Wait a minute and try again. If it keeps happening, check the token has Contents: Read-only.", "forbidden");
  if (res.status === 404 || res.status === 422 || res.status === 409) {
    const r = await fetch(`${apiBase(env)}/repos/${s.repo}`, { headers: ghHeaders(s, "application/vnd.github+json") });
    if (r.status === 404) return new GitHubError("GitHub cannot find that repository with this token. Check GITHUB_REPO is exactly your-name/repo-name, and that the token was given access to that repository.", "repo");
    if (res.status === 409) return new GitHubError("The repository is empty. Commit and push your brain from GitHub Desktop first.", "empty");
    return new GitHubError(`The repository has no branch called "${s.branch}". Check the branch name in GitHub Desktop and set GITHUB_BRANCH to it.`, "branch");
  }
  return new GitHubError("GitHub answered HTTP " + res.status + ". Try again in a minute.", "github");
}
__name(explain, "explain");
async function latestSha(s, env) {
  const res = await fetch(`${apiBase(env)}/repos/${s.repo}/commits/${encodeURIComponent(s.branch)}`, {
    headers: ghHeaders(s, "application/vnd.github.sha")
  });
  if (!res.ok) throw await explain(res, s, env);
  return (await res.text()).trim();
}
__name(latestSha, "latestSha");
async function download(s, sha, env) {
  const res = await fetch(`${apiBase(env)}/repos/${s.repo}/tarball/${sha}`, {
    headers: ghHeaders(s, "application/vnd.github+json"),
    redirect: "follow"
  });
  if (!res.ok) throw await explain(res, s, env);
  const reader = res.body.pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks = [];
  let total = 0;
  for (; ; ) {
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
__name(download, "download");
async function getFiles(env) {
  const s = settings(env);
  const cacheKey = `${s.repo}@${s.branch}`;
  const now = Date.now();
  if (snapshot.files && snapshot.key === cacheKey && now - snapshot.checkedAt < CHECK_SECONDS * 1e3) return snapshot.files;
  const sha = await latestSha(s, env);
  if (!(snapshot.files && snapshot.key === cacheKey && snapshot.sha === sha)) {
    const files = await download(s, sha, env);
    snapshot = { key: cacheKey, sha, files, checkedAt: now };
  } else {
    snapshot.checkedAt = now;
  }
  return snapshot.files;
}
__name(getFiles, "getFiles");
async function sha256(text2) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text2)));
}
__name(sha256, "sha256");
async function sameSecret(a, b) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
__name(sameSecret, "sameSecret");
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS }
  });
}
__name(json, "json");
function text(message, status, extra = {}) {
  return new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...CORS, ...extra } });
}
__name(text, "text");
function freshKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
__name(freshKey, "freshKey");
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
__name(esc, "esc");
var SAYS = {
  ok: ["good", "Set."],
  default: ["good", "Not set, so it uses main. That is right for most people."],
  missing: ["bad", "Missing. Add it in Cloudflare: your Worker, Settings, Variables and Secrets."],
  example: ["bad", "Still the example text from the setup page. Replace it with your real value."],
  malformed: ["bad", "Does not look like your-name/repo-name. Copy it from the address of your repository on github.com."],
  short: ["bad", "Too short. It must be at least 32 characters. Use the fresh key below."]
};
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
__name(check, "check");
function page(origin, c) {
  const rows = Object.entries(c.s.status).map(([name, st]) => {
    const [cls, msg] = SAYS[st];
    return `<tr><td><code>${name}</code></td><td class="${cls}">${cls === "good" ? "OK" : "Fix"}</td><td>${esc(msg)}</td></tr>`;
  }).join("");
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
__name(page, "page");
var worker_default = {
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
          github: { ok: c.github.ok, files: c.github.files, message: c.github.message }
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
    if (!m || !await sameSecret(m[1], s.key)) {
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
    const ctx = { getFiles: /* @__PURE__ */ __name(() => getFiles(env), "getFiles") };
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((msg) => handleRpc(msg, ctx)))).filter(Boolean);
      return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
    }
    const res = await handleRpc(body, ctx);
    return res ? json(res) : new Response(null, { status: 202, headers: CORS });
  }
};
export {
  worker_default as default
};
