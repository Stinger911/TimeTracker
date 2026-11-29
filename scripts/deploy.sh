#!/usr/bin/env bash
# Builds dist/ and force-pushes it to the gh-pages branch, which GitHub Pages serves.
# Used instead of an Actions workflow because the local gh token has no `workflow` scope.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

npm run build
touch dist/.nojekyll

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cp -R dist/. "$TMP"/

cd "$TMP"
git init -q -b gh-pages
git add -A
git -c user.name="Andrew Abramov" -c user.email="stinger911@gmail.com" \
  commit -q -m "deploy $(date -u +%Y-%m-%dT%H:%M:%SZ)"
git remote add origin "$(cd "$ROOT" && git remote get-url origin)"
git push -q -f origin gh-pages
echo "pushed: $(git rev-parse --short HEAD) -> gh-pages"
