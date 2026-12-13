# Reusable Release

Creates an annotated tag and GitHub Release for a caller-supplied semantic version tag, force-updates the floating major tag, and attaches selected workflow artifacts. Calculate the tag separately with [`actions/release-version-calculate`](../actions/release-version-calculate/action.yml). This lets the caller update source files and push a commit before invoking the release workflow.

**Workflow file:** [`.github/workflows/reuse-release.yml`](../.github/workflows/reuse-release.yml)

Related action guides: [calculate a release version](release-version-calculate.md) and [package release artifacts](release-artifact.md).

## Usage

Calculate a version in a normal job, make any desired source edits, push that commit, then pass the calculated tag and pushed commit to the release job:

```yaml
jobs:
  calculate:
    runs-on: ubuntu-latest
    outputs:
      new-tag: ${{ steps.version.outputs.new-tag }}
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - id: version
        uses: Haxrox/HaxGHA/actions/release-version-calculate@release-v1
        with:
          bump: patch
      # Optional: update source version files and push the resulting commit.

  release:
    needs: calculate
    uses: Haxrox/HaxGHA/.github/workflows/reuse-release.yml@release-v1
    permissions:
      actions: read
      contents: write
    with:
      release-tag: ${{ needs.calculate.outputs.new-tag }}
      ref: ${{ github.sha }} # replace with the pushed commit SHA when source files were edited
```

### Standard Repository Release (`v1.0.1`, `v1`)

```yaml
jobs:
  release:
    uses: Haxrox/HaxGHA/.github/workflows/reuse-release.yml@release-v1
    permissions:
      contents: write
    with:
      release-tag: v1.0.1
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
      release-tag: my-tool-v1.1.0
      generate-notes: true
```

## Inputs

| Input | Type | Required | Default | Description |
|---|---|---|---|---|
| `release-tag` | `string` | Yes | — | Pre-calculated full tag, such as `v1.2.3` or `my-tool-v1.2.3`. |
| `version-prefix` | `string` | No | `""` | Optional prefix used to validate the supplied tag and update the matching floating major tag. |
| `version-separator` | `string` | No | `"-"` | Separator between `version-prefix` and `v`: `/`, `-`, or `_`. |
| `ref` | `string` | No | `""` | Commit SHA, branch, or tag to release. Defaults to `${{ github.sha }}`; pass the commit created after source edits. |
| `generate-notes` | `boolean` | No | `true` | Whether GitHub auto-generates release notes. When `false`, uses `"Release <new-tag>"`. |
| `artifact-names` | `string` | No | `[]` | JSON array of artifact names from this workflow run to attach (for example, `["linux-x64","windows-x64"]`). Every artifact must come from the commit being released. |
| `artifact-digests` | `string` | No | `[]` | JSON array of SHA-256 artifact digests to attach. Accepts values with or without the `sha256:` prefix. Each digest must identify an artifact from the commit being released. |

## Outputs

| Output | Description |
|---|---|
| `tag-increment` | Kept for compatibility; contains the released tag. |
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
      release-tag: v1.0.1
      artifact-digests: '["${{ needs.build.outputs.artifact-digest }}"]'
```

Use either input, or both to select artifacts by either identifier; duplicate selections are deduplicated. Keep build and release jobs in the same workflow run. Build from the commit being released so the reusable release workflow can verify the artifact run's source commit.

The handoff artifact defaults to the repository's configured Actions artifact retention (`retention-days: 0`); GitHub Actions artifacts cannot have unlimited retention. The files uploaded to the GitHub Release are separate release assets and remain available with that release until it is deleted or the assets are removed. Set a positive `retention-days` on the composite action only if you want the temporary handoff artifact to have a specific retention period.

## Behavior

1. **Checkout & Validation:** Checks out `inputs.ref || github.sha` and validates the supplied `release-tag` against the optional prefix.
2. **Tagging:** Fails if `release-tag` already exists, creates an annotated tag at the checked-out commit, and force-updates the matching floating major tag.
3. **GitHub Release & Assets:** Creates a GitHub Release targeting that commit and uploads selected workflow artifacts.
4. **Reporting:** Emits `::notice` annotations and writes a `## Release Summary` table to `$GITHUB_STEP_SUMMARY`.
