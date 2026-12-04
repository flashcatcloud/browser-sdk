# Agent guide

Notes for anyone (human or coding agent) changing or releasing this repository.

## Branches

`publish` is the release branch. Pull requests target `publish`, and every release (prereleases included) is tagged on it; `yarn release` and the release preflight both refuse any other branch.

## Release notes

Every release publishes this version's section of `CHANGELOG.md` as the GitHub Release body. The release workflow cuts that section out with `.github/scripts/extract-release-notes.sh` **before anything is published**, and the run fails when the section is missing, empty, or present more than once. There is no fallback text, so a release without notes does not go out.

- Write the section before you tag the release.
- Write user-facing changes only: what someone using the SDK will notice (new features, fixes, behaviour changes, required migrations). Leave out CI, refactoring and test-only changes.
- Use exactly the heading format below. The version in the heading must equal the version being released.
- `.github/scripts/extract-release-notes.sh` is shared by all Flashcat SDK repositories. Keep it byte-identical to the other copies; change it everywhere or not at all.

Heading: `## vX.Y.Z` (for a prerelease, `## vX.Y.Z-beta.1`).

`yarn release` adds the section for you, with every commit listed under `**Internal Changes:**`. Fill in `**Public Changes:**` by hand. Only the Public part becomes the Release body; the Internal part never does. If the Public part is empty, `yarn release` stops before it commits and tags, and the release preflight checks it again before the CDN upload and before npm.

```md
## v0.8.0

**Public Changes:**

- ✨ Collect ...
- 🐛 Fix ...

**Internal Changes:**

- (generated)
```

## Releasing

See [RELEASE.md](RELEASE.md). In short: on `publish`, run `yarn release`, which bumps the version and pushes the `vX.Y.Z` tag; the tag triggers `.github/workflows/deploy-auto.yml` (CDN, npm, then the GitHub Release). A prerelease version gets a GitHub Release marked as a prerelease, never as the latest release. A failed preflight never changes the version: delete the tag, fix on `publish`, and tag the same version again (see RELEASE.md, Handling a Failed Release).
