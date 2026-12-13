# Preflight Gate

The `preflight-gate` action reads the job decision map emitted by [`reuse-preflight.yml`](reuse-preflight.md) and tells a caller whether a specific job or matrix leg should run.

**Action:** [`actions/preflight-gate`](../actions/preflight-gate/action.yml)

## Usage

```yaml
- id: gate
  uses: Haxrox/HaxGHA/actions/preflight-gate@preflight-v1
  with:
    jobs: ${{ needs.preflight.outputs.jobs }}
    job-key: CI.test-${{ matrix.target }}
    fallback-key: CI.test

- if: ${{ steps.gate.outputs.run == 'true' }}
  run: ./run-tests.sh
```

## Inputs

| Input | Required | Default | Description |
|---|---:|---|---|
| `jobs` | No | `{}` | JSON decision map from preflight. |
| `job-key` | Yes | — | Primary key to look up. |
| `fallback-key` | No | `""` | Key checked only when `job-key` is absent. |
| `default-when-empty` | No | `true` | Whether to run when `jobs` is empty. |

## Outputs

| Output | Description |
|---|---|
| `run` | `true` when the selected decision allows the job to run. |
| `matched-key` | Decision key used, or `default` when the map is empty. |

An explicit primary-key decision takes precedence over the fallback. An empty map runs by default; set `default-when-empty: 'false'` to skip in that case.
