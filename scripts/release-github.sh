#!/usr/bin/env bash
# GitHub release calls shared by release.sh and mirror-voice-assets.sh. Source it, don't run it.
# The token comes from EIR_RELEASE_TOKEN or the macOS Keychain, and never appears in a process list.

repository="${EIR_RELEASE_REPOSITORY:-ranganadhs/eir}"

github_token() {
  local token="${EIR_RELEASE_TOKEN:-}"
  [[ -n "$token" ]] || token="$(security find-generic-password -s eir-release-token -w 2>/dev/null || true)"
  [[ -n "$token" ]] || { echo "No release token. See docs/operations/releasing.md." >&2; return 1; }
  printf '%s' "$token"
}

json_field() {
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s)[process.argv[1]]??""))' "$1"
}

github_api() {
  local method="$1" path="$2" body="${3:-}" token
  token="$(github_token)"
  curl --fail-with-body -sS -X "$method" -H @<(printf 'Authorization: Bearer %s' "$token") \
    -H "Accept: application/vnd.github+json" ${body:+--data-binary "$body"} \
    "https://api.github.com/repos/$repository$path"
}

github_upload() {
  local release_id="$1" file="$2" token
  token="$(github_token)"
  curl --fail-with-body -sS -o /dev/null -H @<(printf 'Authorization: Bearer %s' "$token") \
    -H "Content-Type: application/octet-stream" --data-binary @"$file" \
    "https://uploads.github.com/repos/$repository/releases/$release_id/assets?name=$(basename "$file")"
}
