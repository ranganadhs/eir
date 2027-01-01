#!/usr/bin/env bash
# Builds the macOS app from main and publishes it as a GitHub release. See docs/operations/releasing.md.
# Usage: scripts/release.sh <version> [--dry-run]
set -euo pipefail

version="${1:-}"
dry_run="${2:-}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Usage: scripts/release.sh <x.y.z> [--dry-run]"; exit 1; }

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
source "$root/scripts/release-github.sh"

[[ "$(uname -sm)" == "Darwin arm64" ]] || { echo "Releases are built on an Apple Silicon Mac."; exit 1; }
git fetch -q origin main --tags
if [[ "$dry_run" != "--dry-run" ]]; then
  [[ -z "$(git status --porcelain)" ]] || { echo "There are uncommitted changes."; exit 1; }
  [[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || { echo "Check out the latest main first."; exit 1; }
  ! git rev-parse -q --verify "refs/tags/v$version" >/dev/null || { echo "v$version already exists."; exit 1; }
  github_token >/dev/null
fi

pnpm install --frozen-lockfile
node_modules/.bin/vp run check

[[ -f .env ]] || cp .env.example .env
# The memory monitor is Rust. Without a Rust toolchain, take the one from an installed Eir.
helper_dir="native/resource-monitor/target/aarch64-apple-darwin/release"
if ! command -v cargo >/dev/null; then
  mkdir -p "$helper_dir"
  [[ -f "$helper_dir/t3-resource-monitor" ]] ||
    cp /Applications/Eir.app/Contents/Resources/resource-monitor/t3-resource-monitor "$helper_dir/"
  export T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR=1
fi
# Xcode's linker cannot read a newer command-line-tools SDK.
sdk="$(xcode-select -p)/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk"
[[ -d "$sdk" ]] && export SDKROOT="$sdk"

node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch arm64 --build-version "$version"
dmg="release/Eir-$version-arm64.dmg"
hdiutil verify -quiet "$dmg"
(cd release && shasum -a 256 "Eir-$version-arm64.dmg" >"Eir-$version-arm64.dmg.sha256")

if [[ "$dry_run" == "--dry-run" ]]; then
  echo "Dry run: built $dmg. Nothing was published."
  exit 0
fi

# A draft stays hidden until both files are up; publishing it creates the tag.
id="$(github_api POST /releases "$(node -e 'console.log(JSON.stringify({tag_name:"v"+process.argv[1],target_commitish:process.argv[2],name:"Eir "+process.argv[1],generate_release_notes:true,draft:true}))' "$version" "$(git rev-parse HEAD)")" | json_field id)"
github_upload "$id" "$dmg"
github_upload "$id" "$dmg.sha256"
github_api PATCH "/releases/$id" '{"draft":false,"make_latest":"true"}' | json_field html_url
