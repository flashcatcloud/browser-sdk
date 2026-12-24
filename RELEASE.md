# Release Guide

All npm and CDN releases go through a single automated path: tagging a commit with `v*` and pushing
the tag triggers `.github/workflows/deploy-auto.yml`.

## Prerequisites

- A clean checkout on the latest `publish` branch. Every release, prereleases included, is cut from
  `publish`: `yarn release` refuses any other branch, and the pipeline preflight refuses a tag whose
  commit is not on `publish`, before anything is published.
- Push permission to `origin` for branches and `v*` tags.

## Cutting a Release

```bash
git checkout publish
git pull --ff-only origin publish
yarn install --immutable
yarn release
```

`yarn release` runs `lerna version --exact --force-publish` and:

1. Prompts for the next version — pick a full version (`0.7.0`) or a prerelease (`0.7.0-beta.1`,
   `0.7.0-rc.1`).
2. Updates `CHANGELOG.md` and opens it in your editor (`git var GIT_EDITOR`, `$VISUAL`, or `$EDITOR`).
   The generated entries all go under `**Internal Changes:**`; write the customer-facing notes under
   `**Public Changes:**`. Only the Public part becomes the GitHub Release body.
   After the editor closes, the Public part is checked with the same script CI uses
   (`.github/scripts/extract-release-notes.sh`). If it is empty, `yarn release` stops before the
   commit and the tag. Run `git checkout HEAD -- .` to drop the half-done version bump, then run
   `yarn release` again and write the notes when the editor opens.
3. Updates package versions, peer dependencies, `lerna.json`, and lockfiles.
4. Commits the version bump, creates the `v<version>` tag, and pushes both to `origin`.

Lerna only bumps, commits, tags and pushes. It does not publish to npm and does not create the
GitHub Release; the tag pipeline below does both.

## What the Pipeline Does

Pushing a `v*` tag triggers **Automatic Deployment** (`.github/workflows/deploy-auto.yml`):

1. **Release preflight**: verifies the tag matches `lerna.json` and `HEAD` and points at a commit on
   `publish`, extracts the Public
   release notes from `CHANGELOG.md` (fails if missing or empty), runs `yarn format`,
   `yarn build`, `yarn lint`, `scripts/check-packages.js`, `yarn typecheck`, unit tests, TypeScript
   and SSR compatibility checks, builds the release bundles, and verifies ES5 compatibility.
2. **CDN deployment (`deploy-prod`)**: uploads the verified bundles to OSS under
   `https://static.flashcat.cloud/browser-sdk/v<version>/`.
   - Full releases (`vX.Y.Z`): if `<version>` is the highest published full release, also updates
     `https://static.flashcat.cloud/browser-sdk/latest/` and refreshes the CDN directory cache.
     `static.flashduty.com` serves the same files from its own cache, which is refreshed as well.
   - Prereleases (`vX.Y.Z-beta.1`, etc.): uploads only to `/browser-sdk/v<version>/` and leaves
     `latest` untouched.
3. **npm publish (`publish-npm`)**: publishes all public `@flashcatcloud/*` packages from the tagged
   commit with `lerna publish from-package`. It authenticates through npm Trusted Publishing (see
   below), so there is no npm token in the repository secrets, and npm attaches provenance to each
   version.
   - Full releases publish under npm's default `latest` dist-tag.
   - Prereleases publish under their prerelease identifier dist-tag (e.g. `0.7.0-beta.1` ->
     `--dist-tag beta`) and never overwrite npm `latest`.
4. **GitHub Release (`github-release`)**: after npm publish succeeds, creates (or updates) the
   `v<version>` GitHub Release with the Public section of `CHANGELOG.md` as its body. Prereleases are
   marked as prereleases and never become the latest release.
5. **Notifications**: sends the DingTalk success notification only after the GitHub Release is
   published, and the failure notification when any of the jobs above fails.

## npm Trusted Publishing

npm accepts a publish from this repository only through Trusted Publishing: the `publish-npm` job
asks GitHub for an OIDC token (`id-token: write`), and lerna exchanges it with npm for a one-off
publish token per package. Nothing has to be renewed.

The job runs in the GitHub environment `npm-publish`, which only admits `v*` tags (repository
Settings → Environments). npm only trusts tokens from that environment, so a branch that edits the
workflow cannot publish.

Each public package needs a trusted publisher on npmjs.com. Add it once per package, and when a new
public package is added, before its first release:

- Package settings → **Trusted Publisher** → **GitHub Actions**
- Organization or user: `flashcatcloud`; repository: `browser-sdk`; workflow filename:
  `deploy-auto.yml`; environment: `npm-publish`.
- Allowed actions: **Allow npm publish** checked (lerna publishes directly); **Allow npm dist-tag**
  unchecked.

The packages are `@flashcatcloud/browser-core`, `browser-logs`, `browser-rum`, `browser-rum-core`,
`browser-rum-react`, `browser-rum-slim` and `browser-worker` (`yarn lerna ls` lists them).

If a package has no trusted publisher, `publish-npm` fails on that package with an authentication
error. Add the trusted publisher and re-run the failed job; packages already published are skipped.

## Post-Release Verification

Replace `<version>` with the released version (without the leading `v`, e.g. `0.7.0` or
`0.7.0-beta.1`):

```bash
# 1. npm package is published and resolvable
npm view @flashcatcloud/browser-rum@<version> version

# 2. Versioned CDN bundle returns HTTP 200
curl -sfI "https://static.flashcat.cloud/browser-sdk/v<version>/flashcat-rum.js" | head -n 1

# 3. Negative control: a non-existent version returns HTTP 404
curl -sI "https://static.flashcat.cloud/browser-sdk/v0.0.0-nonexistent/flashcat-rum.js" | head -n 1
```

For full releases, also confirm `https://static.flashcat.cloud/browser-sdk/latest/flashcat-rum.js`
serves the new version once the CDN cache refresh completes (typically a few minutes), and that
`https://static.flashduty.com/browser-sdk/latest/flashcat-rum.js` does too.

## Staging Preview

To test bundles before cutting a release tag, merge your branch into `staging` (via PR). Pushing to
`staging` automatically triggers **Staging Deployment** (`.github/workflows/deploy-staging.yml`),
which uploads bundles to `https://static.flashcat.cloud/browser-sdk-staging/v<version>/`, refreshes
the staging CDN directory cache, and updates `/browser-sdk-staging/latest/` when `<version>` is the
highest published full version in staging, without publishing to npm. Do not merge `staging` back
into feature branches or `publish`.

## Handling a Failed Release

A failed check never changes the version number. What to do depends on how far the run got.

### Preflight failed

Preflight runs before anything is published, so the version has not shipped anywhere. Keep the
version: delete the tag, fix the problem, and tag the same version again.

1. Confirm nothing was published: in the workflow run, `deploy-prod` and `publish-npm` are
   `skipped`, and `npm view @flashcatcloud/browser-rum@<version> version` prints nothing.
2. Delete the tag on GitHub and locally:

   ```bash
   git push origin :refs/tags/v<version>
   git tag -d v<version>
   ```

3. Fix the problem through a pull request to `publish`. `lerna.json` and the packages keep
   `<version>`; update this version's section in `CHANGELOG.md` in the same pull request if the fix
   changes what users see.
4. Tag the fixed `publish` head with the same version and push the tag. Do not run `yarn release`
   here: it would bump to the next version.

   ```bash
   git checkout publish
   git pull --ff-only origin publish
   git tag -a v<version> -m v<version>
   git push origin v<version>
   ```

Anyone who fetched the deleted tag still has it locally, pointing at the old commit, and `git fetch`
will not replace it. They update it with `git fetch origin --tags --force`.

### A publishing job failed

Once `publish-npm` has run, the version may be on npm, and npm never accepts the same version
twice. Do not delete or move the tag.

- **`deploy-prod`, `publish-npm` or `github-release` failed on an infrastructure error** (OSS, npm
  registry, GitHub API): re-run the failed jobs of that workflow run from the Actions page. Each job
  is safe to re-run: the CDN upload overwrites the same files, npm publish only publishes what is
  not published yet, and the Release step edits the Release when it already exists.
- **The published code itself is wrong**: fix it on `publish` and release the next patch version
  with `yarn release`.

## Fixing the Notes of a Published Release

The GitHub Release body is copied from `CHANGELOG.md` when the tag pipeline runs. To fix it later,
correct the version's section in `CHANGELOG.md` through a pull request to `publish`, then update
the Release from that file. Do not re-run the tag pipeline for this: it would upload to the CDN and
run npm publish again.

```bash
VERSION=<version>   # without the leading v
bash .github/scripts/extract-release-notes.sh --changelog CHANGELOG.md --version "$VERSION" \
  --level 2 --output /tmp/release-notes.md --public-only
gh release edit "v$VERSION" --notes-file /tmp/release-notes.md   # or `gh release create "v$VERSION" --title "v$VERSION" --verify-tag --notes-file ...` when it has none
```

Tags up to `v0.7.1` were released before the pipeline created GitHub Releases, so they have no
Release.
