#!/bin/bash
# Publishes closet-launch/ and its visit counter to jumpstartdeals.co.
# Works from a temporary copy outside the repo, so the scanner app's functions are never uploaded.
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
cp -R "$repo/closet-launch" "$tmp/site"; rm -f "$tmp/site/netlify.toml"
cp -R "$repo/closet-launch-server/functions" "$tmp/functions"
cp "$repo/closet-launch-server/package.json" "$tmp/"
cd "$tmp"; npm install --silent --no-audit --no-fund
npx netlify deploy --prod --no-build --dir=site --functions=functions --site 290c4430-3b76-42c7-a647-07609c7972d0
