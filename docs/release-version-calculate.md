# Release Version Calculate

The `release-version-calculate` composite action finds the highest existing semantic version tag with the configured prefix and calculates the next version. It only calculates and reports a version; it does not create tags or releases.

**Action:** [`actions/release-version-calculate`](../actions/release-version-calculate/action.yml)

## Usage

Check out the repository with its tags available, then use the action. Its output can be used to edit version fields before pushing a commit and invoking [`reuse-release.yml`](reuse-release.md) with that tag and final commit ref.

```yaml
- uses: actions/checkout@v7
  with:
    fetch-depth: 0
- id: version
  uses: Haxrox/HaxGHA/actions/release-version-calculate@release-v1
  with:
    bump: patch
    version-prefix: my-tool
    version-separator: '-'
```

The action fetches tags from `origin`, so the checkout must have permission to read the repository and an `origin` remote.

## Inputs

| Input | Required | Default | Description |
|---|---:|---|---|
| `bump` | Yes | — | `major`, `minor`, or `patch`. |
| `version-prefix` | No | `""` | Optional prefix before `v`, such as `my-tool`. |
| `version-separator` | No | `-` | Separator after a non-empty prefix: `/`, `-`, or `_`. |

## Outputs

| Output | Description |
|---|---|
| `previous-tag` | Highest matching tag, or `<none>`. |
| `new-tag` | Full calculated tag, for example `my-tool-v1.2.4`. |
| `version` | Semantic version without its tag prefix. |
| `major-tag` | Floating major tag, for example `my-tool-v1`. |
| `tag-increment` | Previous tag followed by the calculated tag. |

If no matching tag exists, the base is `1.0.0` before applying the requested bump. A `patch` bump therefore starts at `1.0.1`.
