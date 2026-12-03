// context_core.js
// Pure logic for the Business Context server: which files may be served, the tar reader,
// the three tools, and JSON-RPC. No Workers APIs here, so it also runs under plain Node.
// worker.js wraps it with HTTP, the key check and the GitHub download.

export const SERVER_INFO = { name: "business-context", version: "1.0.0" };
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const DEFAULT_PROTOCOL = "2025-06-18";

export const MAX_FILE_BYTES = 1024 * 1024; // a Markdown file bigger than 1 MB is skipped
export const READ_SLICE_CHARS = 80000; // context_read returns long files in slices of this size

export const INSTRUCTIONS = [
  "Read-only access to the owner's Business Context: the Markdown files of their AI Brain,",
  "read from their private GitHub repository. Use context_search to find files by words",
  "(use the words the files would use, try two or three phrasings), context_index to list",
  "what exists, and context_read to read a whole file before you rely on it. Snippets are",
  "pointers, not sources. If the files do not hold an answer, say so instead of guessing.",
  "Nothing here can be changed through this server.",
].join(" ");

export const TOOLS = [
  {
    name: "context_index",
    description:
      "List the Markdown files in the Business Context, with their sizes. Optional folder narrows the list (for example \"vault/sell\").",
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string", description: "Only list files under this folder" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "context_read",
    description:
      "Read one Markdown file by its path, as listed by context_index (for example \"brain/company.md\"). Long files come back in slices; follow the start_line hint to continue.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path of the file, as listed by context_index" },
        start_line: { type: "integer", minimum: 1, description: "First line to return (default 1)" },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "context_search",
    description:
      "Word search across the Business Context. Matches whole words, ignoring case. Files holding every word come first. Wrap a phrase in double quotes to match it exactly. Returns paths with up to three matching lines each.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to look for" },
        folder: { type: "string", description: "Only search under this folder" },
        max_results: { type: "integer", minimum: 1, maximum: 50, description: "Default 10" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

// ---- What may be served ----------------------------------------------------

// A path is servable only if it ends in .md, has no hidden segment (.git, .claude, ...),
// no ".." and no folder called confidential at any depth. Returns null if fine, or the reason.
export function refusal(path) {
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

export function cleanPath(input) {
  return String(input || "").trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function normFolder(folder) {
  const f = cleanPath(folder).replace(/\/+$/, "");
  return f ? f + "/" : "";
}

// ---- Tar reader (GitHub tarballs: ustar with pax headers) -----------------------

function cString(bytes, start, len) {
  let end = start;
  while (end < start + len && bytes[end] !== 0) end++;
  return new TextDecoder().decode(bytes.subarray(start, end));
}

function octal(bytes, start, len) {
  const s = cString(bytes, start, len).trim();
  return s ? parseInt(s, 8) : 0;
}

function paxRecords(text) {
  // Records look like "<len> key=value\n".
  const out = {};
  let i = 0;
  while (i < text.length) {
    const sp = text.indexOf(" ", i);
    if (sp < 0) break;
    const len = parseInt(text.slice(i, sp), 10);
    if (!len) break;
    const rec = text.slice(sp + 1, i + len - 1);
    const eq = rec.indexOf("=");
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

// Reads an uncompressed tar archive. Calls keep(path) for each regular file; files it
// accepts are decoded as UTF-8 and returned as { path: text }. GitHub wraps everything in
// one top folder ("owner-repo-sha/"), which is stripped.
export function readTar(bytes, keep) {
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
    if (type !== "0" && type !== "\0") continue; // folders, links and the rest
    const slash = name.indexOf("/");
    const path = slash >= 0 ? name.slice(slash + 1) : name;
    if (!path || !keep(path, size)) continue;
    files[path] = new TextDecoder().decode(bytes.subarray(dataStart, dataEnd));
  }
  return files;
}

export function keepForServing(path, size) {
  return refusal(path) === null && size <= MAX_FILE_BYTES;
}

// ---- The three tools ---------------------------------------------------------------

function kb(n) {
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`;
}

export function renderIndex(files, args = {}) {
  const folder = normFolder(args.folder);
  const paths = Object.keys(files).filter((p) => p.startsWith(folder)).sort();
  if (!paths.length) {
    return folder ? `No Markdown files under ${folder}. Call context_index with no folder to see everything.` : "The Business Context holds no Markdown files yet.";
  }
  const lines = paths.map((p) => `- ${p} (${kb(new TextEncoder().encode(files[p]).length)})`);
  return `${paths.length} Markdown file${paths.length === 1 ? "" : "s"}${folder ? " under " + folder : ""}:\n${lines.join("\n")}`;
}

export function renderRead(files, args = {}) {
  const path = cleanPath(args.path);
  const why = refusal(path);
  if (why) return { error: why };
  let text = files[path];
  if (text == null) {
    const lower = path.toLowerCase();
    const hit = Object.keys(files).find((p) => p.toLowerCase() === lower);
    if (!hit) return { error: `No file at ${path}. Call context_index or context_search to find the right path.` };
    text = files[hit];
  }
  const lines = text.split("\n");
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
  const more = end < lines.length ? `\n[Truncated at line ${end} of ${lines.length}. Continue with start_line=${end + 1}.]` : "";
  return { text: `# ${path}${start > 1 ? ` (from line ${start})` : ""}\n\n${out}${more}` };
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const STOP = new Set(["a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "how", "i", "in", "is", "it", "my", "of", "on", "or", "our", "the", "this", "to", "we", "what", "when", "where", "which", "who", "why", "with", "you", "your"]);

export function parseQuery(query) {
  const terms = [];
  const q = String(query || "");
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(q))) {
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

function termRe(term) {
  // Whole word, any case; a plain word also matches its simple plural.
  const body = escapeRe(term.text).replace(/\s+/g, "\\s+");
  const tail = term.phrase ? "" : "(?:s|es)?";
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}${tail}(?![\\p{L}\\p{N}])`, "giu");
}

function clip(line, max = 220) {
  const t = line.trim();
  return t.length > max ? t.slice(0, max - 3) + "..." : t;
}

export function search(files, args = {}) {
  const terms = parseQuery(args.query);
  if (!terms.length) return { error: "Give at least one word to search for." };
  const folder = normFolder(args.folder);
  const max = Math.min(50, Math.max(1, parseInt(args.max_results, 10) || 10));
  const res = terms.map(termRe);
  const hits = [];
  for (const [path, text] of Object.entries(files)) {
    if (!path.startsWith(folder)) continue;
    const hay = path + "\n" + text;
    const counts = res.map((re) => (hay.match(re) || []).length);
    const held = counts.filter((c) => c > 0).length;
    if (!held) continue;
    const total = counts.reduce((a, b) => a + b, 0);
    const lines = text.split("\n");
    const snippets = [];
    for (let i = 0; i < lines.length && snippets.length < 3; i++) {
      if (res.some((re) => { re.lastIndex = 0; return re.test(lines[i]); })) snippets.push(`  ${i + 1}: ${clip(lines[i])}`);
    }
    res.forEach((re) => (re.lastIndex = 0));
    hits.push({ path, held, total, snippets });
  }
  if (!hits.length) return { text: `No file matches ${terms.map((t) => `"${t.text}"`).join(" ")}${folder ? " under " + folder : ""}. Try other words the files would use.` };
  hits.sort((a, b) => b.held - a.held || b.total - a.total || a.path.localeCompare(b.path));
  const all = hits.filter((h) => h.held === terms.length).length;
  const shown = hits.slice(0, max);
  const head = all
    ? `${hits.length} file${hits.length === 1 ? "" : "s"} matched; ${all} hold every word.`
    : `No file holds every word; showing files with the most of them.`;
  const body = shown.map((h) => `${h.path} (${h.total} match${h.total === 1 ? "" : "es"})\n${h.snippets.join("\n")}`).join("\n\n");
  return { text: `${head}\n\n${body}${hits.length > max ? `\n\n[${hits.length - max} more. Narrow with folder or add a word.]` : ""}` };
}

// ---- JSON-RPC ---------------------------------------------------------------------

function ok(id, result) {
  return { jsonrpc: "2.0", id, result };
}
function err(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}
function toolText(text, isError) {
  const r = { content: [{ type: "text", text }] };
  if (isError) r.isError = true;
  return r;
}

// ctx: { getFiles: async () => ({ path: text }) }
export async function callTool(name, args, ctx) {
  args = args && typeof args === "object" ? args : {};
  if (name === "context_read") {
    // Refuse before touching GitHub, so a bad path never costs a download.
    const why = refusal(cleanPath(args.path));
    if (why) return toolText(why, true);
  }
  const files = await ctx.getFiles();
  if (name === "context_index") return toolText(renderIndex(files, args));
  const out = name === "context_read" ? renderRead(files, args) : search(files, args);
  return out.error ? toolText(out.error, true) : toolText(out.text);
}

export async function handleRpc(msg, ctx) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return err(null, -32600, "Invalid Request");
  const id = msg.id === undefined ? null : msg.id;
  const isNotification = msg.id === undefined;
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
        instructions: INSTRUCTIONS,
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
