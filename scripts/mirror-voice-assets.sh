#!/usr/bin/env bash
# Copies the local voice downloads into this repository's `voice-assets` release.
# Usage: scripts/mirror-voice-assets.sh <manifest>   (lines of: url size sha256)
set -euo pipefail
manifest="${1:?Usage: scripts/mirror-voice-assets.sh <manifest>}"
source "$(cd "$(dirname "$0")" && pwd)/release-github.sh"
work="$(mktemp -d)"

id="$(github_api GET /releases/tags/voice-assets 2>/dev/null | json_field id || true)"
if [[ -z "$id" ]]; then
  # A prerelease is never "latest", so it cannot be mistaken for an app release.
  id="$(github_api POST /releases '{"tag_name":"voice-assets","name":"Voice assets","prerelease":true,"body":"Files Eir downloads for local speech. Engine: audio.cpp. Phoneme data: eSpeak-NG (GPL-3.0, source at https://github.com/espeak-ng/espeak-ng). Voice clips: LibriTTS-R (CC BY 4.0)."}' | json_field id)"
fi
present="$(github_api GET "/releases/$id/assets?per_page=100" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).map(a=>a.name).join("\n")))')"

while read -r url size sha256; do
  name="$(basename "$url")"
  if grep -qxF "$name" <<<"$present"; then echo "have $name"; continue; fi
  curl -sSfL -o "$work/$name" "$url"
  [[ "$(stat -f%z "$work/$name")" == "$size" ]] || { echo "Wrong size: $name"; exit 1; }
  [[ "$(shasum -a 256 "$work/$name" | cut -d' ' -f1)" == "$sha256" ]] || { echo "Wrong checksum: $name"; exit 1; }
  github_upload "$id" "$work/$name"
  echo "uploaded $name"
  rm "$work/$name"
done <"$manifest"
