// mock-github.mjs
// A fake GitHub API for the local tests. Serves test/fixture/ as the repository
// "member/brain" on branch "main", shaped like the real thing:
//   GET /repos/member/brain                 -> 200 (404 for any other repo)
//   GET /repos/member/brain/commits/main    -> the commit sha as text (422 for other branches)
//   GET /repos/member/brain/tarball/<sha>   -> 302 to /codeload/..., like GitHub
//   GET /codeload/<sha>.tar.gz              -> gzip tar: pax global header, top folder
//                                              "member-brain-<sha>/", pax "path" for long names
// Every /repos call needs "Authorization: Bearer test-github-token", else 401.
// Usage: node mock-github.mjs <port>

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const PORT = Number(process.argv[2] || 8788);
const TOKEN = "test-github-token";
const SHA = "abc123def4567890abc123def4567890abc12345";
const ROOT = process.env.FIXTURE_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "fixture");

function walk(dir, rel = "") {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const abs = path.join(dir, name);
    const r = rel ? rel + "/" + name : name;
    if (fs.statSync(abs).isDirectory()) out.push({ dir: true, path: r }, ...walk(abs, r));
    else out.push({ dir: false, path: r, data: fs.readFileSync(abs) });
  }
  return out;
}

function header(name, size, type) {
  const h = Buffer.alloc(512, 0);
  h.write(name.slice(0, 100), 0, "utf8");
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148);
  h.write(type, 156);
  h.write("ustar\0", 257);
  h.write("00", 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}

function pad(buf) {
  const rest = buf.length % 512;
  return rest ? Buffer.concat([buf, Buffer.alloc(512 - rest, 0)]) : buf;
}

function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let len = body.length + 1;
  while (String(len).length + body.length !== len) len++;
  return Buffer.from(String(len) + body);
}

function tarball() {
  const top = `member-brain-${SHA.slice(0, 7)}`;
  const parts = [];
  const g = paxRecord("comment", SHA);
  parts.push(header("pax_global_header", g.length, "g"), pad(g));
  parts.push(header(top + "/", 0, "5"));
  for (const e of walk(ROOT)) {
    const name = `${top}/${e.path}${e.dir ? "/" : ""}`;
    if (Buffer.byteLength(name) > 100) {
      const x = paxRecord("path", name);
      parts.push(header("PaxHeader", x.length, "x"), pad(x));
    }
    if (e.dir) parts.push(header(name, 0, "5"));
    else parts.push(header(name, e.data.length, "0"), pad(e.data));
  }
  parts.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(parts));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const send = (status, body, headers = {}) => {
    res.writeHead(status, headers);
    res.end(body);
  };
  if (url.pathname.startsWith("/codeload/")) {
    return send(200, tarball(), { "content-type": "application/x-gzip" });
  }
  if (!url.pathname.startsWith("/repos/")) return send(404, "{}");
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, JSON.stringify({ message: "Bad credentials" }));
  const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(url.pathname);
  if (!m || m[1] !== "member/brain") return send(404, JSON.stringify({ message: "Not Found" }));
  const rest = m[2] || "";
  if (rest === "") return send(200, JSON.stringify({ full_name: "member/brain", private: true }));
  if (rest.startsWith("/commits/")) {
    if (decodeURIComponent(rest.slice(9)) !== "main") return send(422, JSON.stringify({ message: "No commit found" }));
    return send(200, SHA, { "content-type": "text/plain" });
  }
  if (rest === `/tarball/${SHA}`) return send(302, "", { location: `http://127.0.0.1:${PORT}/codeload/${SHA}.tar.gz` });
  return send(404, JSON.stringify({ message: "Not Found" }));
});

server.listen(PORT, "127.0.0.1", () => console.log(`mock github on ${PORT}`));
