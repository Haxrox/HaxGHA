# Reusable CI Gate

Aggregates the results of upstream GitHub Actions jobs (`needs`) into a single gate check, emits workflow annotations, and writes a Markdown report to the workflow step summary.

**Workflow file:** [`.github/workflows/reuse-ci-gate.yml`](../.github/workflows/reuse-ci-gate.yml)

## Why Use It

When a workflow has multiple parallel or conditional CI jobs, configuring branch protection rules to require each individual job can be brittle—especially if jobs are renamed, added, or conditionally skipped. By adding a single `ci-gate` job with `if: ${{ always() }}` and passing `toJSON(needs)`, branch protection only needs to require `CI Gate`.

## Usage

```yaml
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: echo "lint"

  test:
    runs-on: ubuntu-latest
    steps:
      - run: echo "test"

  ci-gate:
    name: CI Gate
    needs: [lint, test]
    if: ${{ always() }}
    uses: Haxrox/HaxGHA/.github/workflows/reuse-ci-gate.yml@ci-gate-v1
    with:
      job-results: ${{ toJSON(needs) }}
```

> **Important:** Always include `if: ${{ always() }}` on the caller's gate job so that it still runs and fails explicitly when an upstream job fails or is cancelled.

## Inputs

| Input | Type | Required | Default | Description |
|---|---|---|---|---|
| `job-results` | `string` | Yes | — | JSON object of upstream job results, typically `${{ toJSON(needs) }}`. |

## Outputs

None.

## Permissions

The workflow job declares `permissions: {}` (no repository or token permissions required).

## Behavior

1. Parses `inputs.job-results` with `jq`, extracting each job key and its `.result` (defaulting to `"unknown"` if missing).
2. Evaluates each job's result:
   - `success`: Emits a `::notice` annotation (`✅`).
   - `skipped`: Emits a `::warning` annotation (`⏭️`).
   - Any other status (e.g., `failure`, `cancelled`, `unknown`): Emits an `::error` annotation (`❌`) and increments the failure counter.
3. Writes a `## CI Gate Report` Markdown summary to `$GITHUB_STEP_SUMMARY` containing:
   - Overall gate status (`Passed` or `Failed` with exit code)
   - Start time in `America/Vancouver` and `UTC`
   - Execution duration
   - Error code and error message (when failed)
   - A `### Job Results` table listing every upstream job and its status
4. Exits with code `1` if one or more upstream jobs did not finish with `success` or `skipped`.
