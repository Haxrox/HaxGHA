# Release Artifact

The `release-artifact` composite action packages build outputs as a named GitHub Actions artifact for later attachment by [`reuse-release.yml`](reuse-release.md).

**Action:** [`actions/release-artifact`](../actions/release-artifact/action.yml)

## Usage

Run after building the files and before the reusable release job, in the same workflow run:

```yaml
- id: package
  uses: Haxrox/HaxGHA/actions/release-artifact@release-v1
  with:
    name: app-linux
    path: |
      dist/app
      dist/*.sha256
```

Pass the artifact name or its digest to the release workflow as a JSON array. The release workflow checks that the selected artifact belongs to the commit being released. Artifact files are attached as release assets; the temporary Actions artifact has its own retention period.

## Inputs

| Input | Required | Default | Description |
|---|---:|---|---|
| `name` | Yes | — | Unique artifact name. |
| `path` | Yes | — | Newline-separated paths, directories, or glob patterns. No matched files causes failure. |
| `retention-days` | No | `0` | Retention in days; `0` uses the repository default. |
| `compression-level` | No | `6` | Compression level from 0 (none) to 9 (maximum). |

## Outputs

| Output | Description |
|---|---|
| `artifact-name` | Uploaded artifact name. |
| `artifact-digest` | SHA-256 digest of the archive. |
| `artifact-id` | GitHub Actions artifact ID. |

The temporary artifact retention is separate from the GitHub Release assets, which remain available with the release until removed or the release is deleted.
