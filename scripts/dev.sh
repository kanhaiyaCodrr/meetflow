#!/usr/bin/env bash
# Start the API and the web client together. Ctrl-C stops both.
#   ./scripts/dev.sh
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

for dir in server client; do
  if [ ! -d "$root/$dir/node_modules" ]; then
    echo "[dev] installing $dir dependencies…"
    (cd "$root/$dir" && npm install --no-audit --no-fund)
  fi
done

# Refuse to start against a missing schema: the error you get otherwise is a
# Prisma connection failure on the first request, which is far slower to read.
if [ ! -d "$root/server/prisma/migrations" ]; then
  echo "[dev] no migrations found — run: cd server && npm run setup && npm run prisma:migrate"
  exit 1
fi

pids=()
cleanup() { kill "${pids[@]}" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

(cd "$root/server" && npm run dev) & pids+=($!)
(cd "$root/client" && npm run dev) & pids+=($!)

echo
echo "[dev] API    http://localhost:4000/api/system/health"
echo "[dev] client http://localhost:5173"
echo "[dev] check  http://localhost:5173/diagnostics"
wait
