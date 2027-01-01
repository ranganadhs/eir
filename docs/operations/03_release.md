# Release Runbook

Releases are built and published from a Mac with Apple Silicon. There are no GitHub workflows.

## Workflow

1. Work on a branch, open a pull request, merge it into `main`.
2. Check out the latest `main` with a clean tree.
3. Try the build without publishing: `scripts/release.sh 0.2.0 --dry-run`.
4. Publish: `scripts/release.sh 0.2.0`.

The script installs dependencies, runs `vp run check`, builds the disk image, uploads it with its
SHA-256 to a draft release and publishes the draft, which creates the `v0.2.0` tag. It does not run
the tests: run the affected ones before merging.

Use a higher version for every release. A published release is not changed; delete it and its tag to
replace it.

## One-time setup

Create a [fine-grained token](https://github.com/settings/personal-access-tokens/new) limited to this
repository with **Contents: Read and write**, and store it in the Keychain (the command asks for it):

```sh
security add-generic-password -U -a "$USER" -s eir-release-token -w
```

`pnpm` and the Node version in `package.json` must be on `PATH`. Without a Rust toolchain the script
takes the memory monitor from `/Applications/Eir.app`.

## Installing

Open the disk image and drag Eir into Applications. The app has no Apple Developer ID signature, so
macOS asks for **Open Anyway** in System Settings → Privacy & Security, and the app cannot update
itself.

## Kept from earlier releases

`apps/server/src/policy/fixtures/v*.json` are frozen policy snapshots from shipped releases. Never
edit or delete their keys. On each release, copy `fixtures/current.json` to `vX.Y.Z.json`.
