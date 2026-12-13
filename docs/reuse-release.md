# Reusable Release

Automates semantic versioning (`major`, `minor`, `patch`), creates an annotated release tag, force-updates a floating major tag, and publishes a GitHub Release with annotations and a step summary.

**Workflow file:** [`.github/workflows/reuse-release.yml`](../.github/workflows/reuse-release.yml)

## Usage

### Standard Repository Release (`v1.0.1`, `v1`)

```yaml
on:
  workflow_dispatch:
    inputs:
      bump:
        description: "Version increment"
        type: choice
        required: true
        default: patch
        options: [patch, minor, major]

jobs:
  release:
    uses: Haxrox/HaxGHA/.github/workflows/reuse-release.yml@release-v1
    permissions:
      contents: write
    with:
      bump: ${{ inputs.bump }}
```

### Prefixed Component Release (e.g. `my-tool-v1.0.1`, `my-tool-v1`)

```yaml
jobs:
  release:
    uses: Haxrox/HaxGHA/.github/workflows/reuse-release.yml@release-v1
    permissions:
      contents: write
    with:
      version-prefix: "my-tool"
      version-separator: "-"
      bump: minor
      generate-notes: true
```

## Inputs

| Input | Type | Required | Default | Description |
|---|---|---|---|---|
| `bump` | `string` | Yes | — | Version increment type: `major`, `minor`, or `patch`. |
| `version-prefix` | `string` | No | `""` | Optional tag prefix before `v<major>.<minor>.<patch>` (e.g. `ci-gate` produces `ci-gate-v1.0.0`). |
| `version-separator` | `string` | No | `"-"` | Separator between `version-prefix` and `v`: `/`, `-`, or `_`. Ignored when `version-prefix` is empty. |
| `ref` | `string` | No | `""` | Commit SHA, branch, or tag to release. Defaults to `${{ github.sha }}`. |
| `generate-notes` | `boolean` | No | `true` | Whether GitHub auto-generates release notes. When `false`, uses `"Release <new-tag>"`. |
| `artifact-names` | `string` | No | `[]` | JSON array of artifact names from this workflow run to attach (for example, `["linux-x64","windows-x64"]`). Every artifact must come from the commit being released. |
| `artifact-digests` | `string` | No | `[]` | JSON array of SHA-256 artifact digests to attach. Accepts values with or without the `sha256:` prefix. Each digest must identify an artifact from the commit being released. |

## Outputs

| Output | Description |
|---|---|
| `tag-increment` | Version transition string (e.g. `v1.0.0 -> v1.0.1`, or `\<none\> -> v1.0.1`). |
| `new-tag` | Newly created semantic version tag. |
| `major-tag` | Updated floating major tag (e.g. `v1` or `ci-gate-v1`). |
| `commit-sha` | Target git commit SHA tagged for the release. |
| `commit-url` | URL to the target git commit. |
| `tag-url` | URL to the release tag page. |
| `release-url` | URL to the created GitHub Release. |
| `action-url` | URL to the GitHub Actions workflow run. |

## Permissions

The caller job must grant:

```yaml
permissions:
  actions: read
  contents: write
```

When either artifact input is used, the reusable workflow looks up the selected artifacts in the calling workflow run, checks that they belong to the target commit, downloads them, and uploads their files to the GitHub Release. Missing, expired, ambiguous, or mismatched artifacts fail the release job. Artifact names and digests are JSON arrays because reusable workflow inputs are strings.

## Build-to-release handoff

Use [`actions/release-artifact`](../actions/release-artifact/action.yml) after building to upload the files and capture the artifact name and digest. It fails if the configured paths match no files. The release job can select the uploaded artifact by name or digest:

```yaml
jobs:
  build:
    runs-on: ubuntu-latest
    outputs:
      artifact-name: ${{ steps.package.outputs.artifact-name }}
      artifact-digest: ${{ steps.package.outputs.artifact-digest }}
    steps:
      - uses: actions/checkout@v7
      - run: ./build-release.sh
      - id: package
        uses: Haxrox/HaxGHA/actions/release-artifact@release-v1
        with:
          name: release-linux-x64
          path: |
            dist/*.tar.gz
            dist/*.sha256

  release:
    needs: build
    uses: Haxrox/HaxGHA/.github/workflows/reuse-release.yml@release-v1
    permissions:
      actions: read
      contents: write
    with:
      bump: patch
      artifact-digests: '["${{ needs.build.outputs.artifact-digest }}"]'
```

Use either input, or both to select artifacts by either identifier; duplicate selections are deduplicated. Keep build and release jobs in the same workflow run. Build from the commit being released so the reusable release workflow can verify the artifact run's source commit.

The handoff artifact defaults to the repository's configured Actions artifact retention (`retention-days: 0`); GitHub Actions artifacts cannot have unlimited retention. The files uploaded to the GitHub Release are separate release assets and remain available with that release until it is deleted or the assets are removed. Set a positive `retention-days` on the composite action only if you want the temporary handoff artifact to have a specific retention period.

## Behavior

1. **Checkout & Validation:** Checks out the repository with `fetch-depth: 0` at `inputs.ref || github.sha`, then validates `bump` (`major`, `minor`, `patch`) and `version-separator` (`/`, `-`, `_`).
2. **Version Computation:** Fetches all tags and finds the highest existing `<prefix>v<major>.<minor>.<patch>` tag via `sort -V`. If no matching tag exists, it starts from `1.0.0` as the base before applying `bump` (resulting in `1.0.1` for `patch`, `1.1.0` for `minor`, or `2.0.0` for `major`).
3. **Tagging:** Configures git as `github-actions[bot]`, fails if `new-tag` already exists, creates an annotated `new-tag`, and force-updates the annotated floating `major-tag`.
4. **GitHub Release:** Runs `gh release create` targeting the resolved commit SHA.
5. **Reporting:** Emits `::notice` annotations and writes a `## Release Summary` table to `$GITHUB_STEP_SUMMARY` with links to the commit, tag, release, and workflow run.
