#!/bin/sh
# Local tests. Starts a fake GitHub and two `wrangler dev` Workers, runs test/e2e.mjs,
# stops everything. Nothing leaves this machine. Needs Node and wrangler on PATH.
set -u
cd "$(dirname "$0")/.."
TMP=test/.tmp
mkdir -p "$TMP"
PIDS=""
cleanup() { for p in $PIDS; do kill "$p" 2>/dev/null; done; }
trap cleanup EXIT INT TERM

node test/mock-github.mjs 8788 > "$TMP/mock.log" 2>&1 & PIDS="$PIDS $!"

# Test values only. GITHUB_API_BASE points the Worker at the fake GitHub.
wrangler dev --port 8790 --inspector-port 9330 --persist-to "$TMP/good" \
  --var GITHUB_API_BASE:http://127.0.0.1:8788 --var GITHUB_TOKEN:test-github-token \
  --var GITHUB_REPO:member/brain --var ACCESS_KEY:test-access-key-0123456789abcdef0123456789 \
  > "$TMP/good.log" 2>&1 & PIDS="$PIDS $!"
wrangler dev --port 8791 --inspector-port 9331 --persist-to "$TMP/bad" \
  --var GITHUB_API_BASE:http://127.0.0.1:8788 --var GITHUB_TOKEN:wrong-github-token \
  --var GITHUB_REPO:member/brain --var ACCESS_KEY:leave-this-the-check-page-makes-you-one \
  > "$TMP/bad.log" 2>&1 & PIDS="$PIDS $!"

for port in 8790 8791; do
  i=0
  until curl -s -o /dev/null "http://127.0.0.1:$port/health"; do
    i=$((i+1)); [ $i -gt 60 ] && { echo "wrangler dev on $port did not start; see $TMP/*.log"; exit 1; }
    sleep 1
  done
done

node test/e2e.mjs
