#!/usr/bin/env bash
# Publishes the validated HCP release tarballs with npm's browser authentication.
#
# npm offers browser (web) authentication for login and publish 2FA only when it runs in a
# terminal. Under an agent's non-interactive shell it falls back to asking for an authenticator
# code (EOTP). This script runs each npm command inside a pseudo-terminal (`script`), reads the
# authentication link npm prints, and opens it in the default browser. The person approves there.
#
# Usage: publish-browser-auth.sh [--login-only]
set -euo pipefail

root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
cd "$root"
logs="$(mktemp -d "${TMPDIR:-/tmp}/hcp-npm-publish.XXXXXX")"
registry="https://registry.npmjs.org"

# A pseudo-terminal log without carriage returns, colors or spinner control codes.
plain() { tr -d '\r' <"$1" | sed $'s/\x1b\\[[0-9;]*[A-Za-z]//g'; }

# Runs one npm command in a pseudo-terminal, opens the first authentication link it prints, and
# waits for the command to finish. npm polls for the browser approval while it shows its "Press
# ENTER" prompt, so its input stays open (closing it makes npm give up before printing the link).
run_with_browser_auth() {
  local log="$1"; shift
  : >"$log"
  # A pipe that stays open until the marker is removed (macOS `script` rejects a named pipe).
  local alive="$log.alive"
  : >"$alive"
  if [[ "$(uname)" == "Darwin" ]]; then
    { while [[ -e "$alive" ]]; do sleep 1; done; } | script -q "$log" "$@" >/dev/null 2>&1 &
  else
    { while [[ -e "$alive" ]]; do sleep 1; done; } | script -q -c "$(printf '%q ' "$@")" "$log" >/dev/null 2>&1 &
  fi
  local pid=$! opened="" status=0
  while kill -0 "$pid" 2>/dev/null; do
    # npm's last line: a published "+ name@version" or the path of its error log.
    if plain "$log" | grep -aqE '^\+ @|npm (ERR!|error) A complete log'; then sleep 1; kill "$pid" 2>/dev/null || true; break; fi
    if [[ -z "$opened" ]]; then
      local url
      url="$(plain "$log" | grep -aoE 'https://www\.npmjs\.com/(auth|login)/[^[:space:]]+' | head -1 || true)"
      if [[ -n "$url" ]]; then
        echo "Approve in your browser: $url"
        if command -v open >/dev/null; then open "$url"; else xdg-open "$url" >/dev/null 2>&1 || true; fi
        opened=1
      fi
    fi
    sleep 1
  done
  # `wait` on a pipeline waits for every part of it, so end the input loop first.
  rm -f "$alive"
  wait "$pid" || status=$?
  return "$status"
}

if ! npm whoami --registry="$registry" >/dev/null 2>&1; then
  echo "Signing in to npm..."
  run_with_browser_auth "$logs/login.log" npm login --auth-type=web --registry="$registry"
fi
echo "npm user: $(npm whoami --registry="$registry")"
[[ "${1:-}" == "--login-only" ]] && exit 0

manifest="dist/release/manifest.json"
[[ -f "$manifest" ]] || { echo "Missing $manifest. Run: npm run release:check" >&2; exit 1; }

# Publish in manifest (dependency) order. A version already on the registry is never replaced.
node -e '
  const m = require(require("path").resolve(process.argv[1]));
  for (const p of m.packages) console.log([p.name, p.version, p.filename, p.sha256].join("\t"));
' "$manifest" | while IFS=$'\t' read -r name version filename sha256; do
  artifact="dist/release/$filename"
  actual="$(shasum -a 256 "$artifact" | cut -d' ' -f1)"
  [[ "$actual" == "$sha256" ]] || { echo "Release artifact changed: $name" >&2; exit 1; }
  if npm view "$name@$version" version --registry="$registry" >/dev/null 2>&1; then
    echo "$name@$version is already published; skipping."
    continue
  fi
  echo "Publishing $name@$version..."
  log="$logs/${filename%.tgz}.log"
  run_with_browser_auth "$log" npm publish "$artifact" --access public --auth-type=web --registry="$registry" || true
  # Someone else may publish the same version meanwhile; the registry then refuses this copy.
  if plain "$log" | grep -aqF "cannot publish over the previously published versions"; then
    echo "$name@$version was published meanwhile; skipping."
    continue
  fi
  # npm prints "+ name@version" once the registry accepted it; the registry may list it minutes later.
  if ! plain "$log" | grep -aqF "+ $name@$version"; then
    echo "Publish failed for $name@$version. Log: $log" >&2
    exit 1
  fi
  echo "Published $name@$version."
done
