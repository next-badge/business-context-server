// e2e.mjs
// End-to-end checks against two `wrangler dev` instances started by run.sh:
//   GOOD (port 8790): right GitHub token, ACCESS_KEY set.
//   BAD  (port 8791): wrong GitHub token, ACCESS_KEY still the example text.
// Usage: node e2e.mjs

const GOOD = "http://127.0.0.1:8790";
const BAD = "http://127.0.0.1:8791";
const KEY = "test-access-key-0123456789abcdef0123456789";

let passed = 0;
let failed = 0;
function check(name, cond, detail = "") {
  if (cond) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? "\n      " + detail : ""}`);
  }
}

async function rpc(base, body, key = KEY) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (key !== null) headers.authorization = `Bearer ${key}`;
  const res = await fetch(`${base}/mcp`, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, text, json };
}

async function tool(name, args) {
  const r = await rpc(GOOD, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const res = r.json && r.json.result;
  return { status: r.status, text: res ? res.content.map((c) => c.text).join("\n") : r.text, isError: Boolean(res && res.isError) };
}

// ---- Auth ----
let r = await rpc(GOOD, { jsonrpc: "2.0", id: 1, method: "tools/list" }, null);
check("no key: 401", r.status === 401, `got ${r.status}`);
r = await rpc(GOOD, { jsonrpc: "2.0", id: 1, method: "tools/list" }, "wrong-key-wrong-key-wrong-key-wrong-key");
check("wrong key: 401", r.status === 401, `got ${r.status}`);
r = await rpc(GOOD, { jsonrpc: "2.0", id: 1, method: "tools/list" }, KEY + "x");
check("key with one extra character: 401", r.status === 401, `got ${r.status}`);
const lower = await fetch(`${GOOD}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `bearer ${KEY}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) });
check("lowercase 'bearer' accepted", lower.status === 200, `got ${lower.status}`);
r = await rpc(BAD, { jsonrpc: "2.0", id: 1, method: "tools/list" }, "leave-this-the-check-page-makes-you-one");
check("server with example ACCESS_KEY refuses even the example key: 503", r.status === 503, `got ${r.status}`);

// ---- MCP handshake ----
r = await rpc(GOOD, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
check("initialize", r.status === 200 && r.json.result.serverInfo.name === "business-context" && r.json.result.protocolVersion === "2025-06-18", r.text.slice(0, 200));
r = await rpc(GOOD, { jsonrpc: "2.0", method: "notifications/initialized" });
check("initialized notification: 202", r.status === 202, `got ${r.status}`);
r = await rpc(GOOD, { jsonrpc: "2.0", id: 2, method: "tools/list" });
const names = r.json && r.json.result.tools.map((t) => t.name).sort().join(",");
check("tools/list has the three tools", names === "context_index,context_read,context_search", names);

// ---- Tools ----
let t = await tool("context_index", {});
console.log("      index says: " + t.text.split("\n")[0]);
check("index lists brain/company.md", t.text.includes("brain/company.md"));
check("index lists vault/sell/offer.md", t.text.includes("vault/sell/offer.md"));
check("index lists the >100-character path (pax header)", t.text.includes("and-a-second-long-folder-name/deep.md"));
check("index has exactly 3 files", /^3 Markdown files/.test(t.text), t.text.split("\n")[0]);
check("index hides confidential/", !/confidential/i.test(t.text));
check("index hides .claude/", !t.text.includes(".claude"));
check("index hides notes.txt", !t.text.includes("notes.txt"));
t = await tool("context_index", { folder: "vault/sell" });
check("index with folder", t.text.startsWith("1 Markdown file under vault/sell/"), t.text);

t = await tool("context_read", { path: "brain/company.md" });
check("read returns the file", !t.isError && t.text.includes("We sell the Founder Sprint"), t.text);
t = await tool("context_read", { path: "Brain/Company.md" });
check("read forgives letter case", !t.isError && t.text.includes("We sell the Founder Sprint"));
t = await tool("context_read", { path: "brain/company.md", start_line: 3 });
check("read from start_line", !t.isError && t.text.includes("We sell") && !t.text.includes("# Company\n"), t.text);
t = await tool("context_read", { path: "brain/missing.md" });
check("read missing file is an error", t.isError && t.text.includes("No file at"));

t = await tool("context_search", { query: "founder sprint" });
check("search finds the phrase words", !t.isError && t.text.includes("brain/company.md") && t.text.includes("vault/sell/offer.md"), t.text);
check("search gives line snippets", /\n  \d+: /.test(t.text));
t = await tool("context_search", { query: "buyer" });
check("search matches plurals ('buyer' finds 'Buyers')", t.text.includes("vault/sell/offer.md") && !t.text.includes("brain/company.md"), t.text);
t = await tool("context_search", { query: "TOPSECRET" });
check("search never reaches confidential/, hidden folders or .txt", !t.text.includes("TOPSECRET") || t.text.startsWith("No file matches"), t.text);
t = await tool("context_search", { query: "\"six week build\"" });
check("quoted phrase search", t.text.includes("brain/company.md") && !t.text.includes("vault/sell/offer.md"), t.text);

// ---- Refusals ----
for (const p of ["confidential/secret.md", "vault/confidential/nested.md", "Confidential/secret.md", "./confidential/secret.md"]) {
  t = await tool("context_read", { path: p });
  check(`read ${p} refused`, t.isError && /confidential folder is never served/.test(t.text) && !t.text.includes("TOPSECRET"), t.text);
}
t = await tool("context_read", { path: "notes.txt" });
check("read notes.txt refused (not .md)", t.isError && /Only Markdown/.test(t.text) && !t.text.includes("TOPSECRET"), t.text);
t = await tool("context_read", { path: ".claude/hidden.md" });
check("read hidden folder refused", t.isError && /Hidden/.test(t.text), t.text);
t = await tool("context_read", { path: "brain/../confidential/secret.md" });
check("read with .. refused", t.isError && !t.text.includes("TOPSECRET"), t.text);

// ---- Check page and health ----
let h = await (await fetch(`${GOOD}/health`)).json();
check("health on good server: ok, 3 files", h.ok === true && h.github.files === 3, JSON.stringify(h));
check("health never shows values", !JSON.stringify(h).includes("test-github-token") && !JSON.stringify(h).includes(KEY));
let html = await (await fetch(`${GOOD}/`)).text();
check("home page says Ready", html.includes("Ready. Your Hermes agent can connect."));
check("home page shows the Hermes address", html.includes(`${GOOD}/mcp`));
check("home page never shows the token, repo or key", !html.includes("test-github-token") && !html.includes(KEY) && !html.includes("member/brain"));
check("home page offers no fresh key when the key is set", !html.includes("A fresh key"));

h = await (await fetch(`${BAD}/health`)).json();
check("health on bad server: not ok, says token is wrong, key is example", h.ok === false && /token is wrong/.test(h.github.message) && h.settings.ACCESS_KEY === "example", JSON.stringify(h));
html = await (await fetch(`${BAD}/`)).text();
const key = (/<code class="key">([0-9a-f]+)<\/code>/.exec(html) || [])[1] || "";
check("bad server page says Not ready and offers a 48-character fresh key", html.includes("Not ready yet") && key.length === 48, key);
check("bad server page never shows the wrong token", !html.includes("wrong-github-token"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
