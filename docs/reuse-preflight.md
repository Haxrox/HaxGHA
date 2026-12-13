# Reusable Preflight

Preflight decides whether CI should run by checking changed paths and optional overrides. It can also skip the push workflow run created when a pull request is merged into a configured target branch.

**Workflow:** [`.github/workflows/reuse-preflight.yml`](../.github/workflows/reuse-preflight.yml)  
**Action:** [`actions/preflight`](../actions/preflight/action.yml)

For gating individual jobs or matrix legs from the returned decision map, see the [preflight-gate action guide](preflight-gate.md).

## Use the reusable workflow

Call this once near the start of a workflow, then use its outputs to gate jobs. Pin the reference to a published tag (shown here as `preflight-v1`).

```yaml
jobs:
  preflight:
    uses: Haxrox/HaxGHA/.github/workflows/reuse-preflight.yml@preflight-v1
    with:
      jobs: |
        build:
          filters:
            - "src/**"
            - "package.json"
        docs:
          filters: ["docs/**"]

  build:
    needs: preflight
    if: ${{ needs.preflight.outputs.jobs != '' && fromJSON(needs.preflight.outputs.jobs).build }}
    runs-on: ubuntu-latest
    steps:
      - run: echo "Build changed code"

  docs:
    needs: preflight
    if: ${{ fromJSON(needs.preflight.outputs.jobs).docs }}
    runs-on: ubuntu-latest
    steps:
      - run: echo "Check changed docs"
```

Use `should-run` to gate one job for the entire workflow. `jobs` is a JSON object keyed by configured job names; `matched-jobs` is a JSON array. For example, `fromJSON(needs.preflight.outputs.jobs).build` evaluates the `build` flag. Ensure the job names in the configuration match the keys consumed by caller jobs.

## Inputs

| Input | Type | Default | Description |
|---|---|---|---|
| `jobs` | string | empty | YAML or JSON mapping job keys to `filters` and/or boolean `override`. |
| `skip-pr-merge-to-target` | boolean | `true` | Skip redundant push CI when a PR merge to a target branch is detected. |
| `target-branches` | string | `main` | Target branch names; newline-, comma-, or JSON-array separated. |

Each `filters` list accepts glob patterns. An entry with `override: true` always runs; `override: false` disables it. With no job entries, `should-run` is `true`.

## Outputs

| Output | Meaning |
|---|---|
| `should-run` | `true` if any configured entry is enabled. |
| `jobs` | JSON object mapping each key to a boolean. |
| `matched-jobs` | JSON array of enabled keys. |
| `skip-reason` | Explanation when the workflow should be skipped. |

The workflow needs `contents: read` and `pull-requests: read` for GitHub API lookups. If calling the action directly, check out the repository first and pass a token with those permissions:

```yaml
steps:
  - uses: actions/checkout@v7
  - id: preflight
    uses: Haxrox/HaxGHA/actions/preflight@preflight-v1
    with:
      token: ${{ github.token }}
      jobs: |
        unit-tests:
          filters: ["src/**", "test/**"]
```

Then reference step outputs as `${{ steps.preflight.outputs.should-run }}` or parse the `jobs` JSON output.
