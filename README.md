# HaxGHA

A collection of reusable GitHub Actions workflows for CI gating and semantic versioning releases.

[![CI Gate](https://github.com/Haxrox/HaxGHA/actions/workflows/ci-gate.yml/badge.svg)](https://github.com/Haxrox/HaxGHA/actions/workflows/ci-gate.yml)
[![Release Workflow](https://github.com/Haxrox/HaxGHA/actions/workflows/release.yml/badge.svg)](https://github.com/Haxrox/HaxGHA/actions/workflows/release.yml)
[![CI Gate Release](https://img.shields.io/github/v/tag/Haxrox/HaxGHA?filter=ci-gate-v*&sort=semver&label=ci-gate&color=2ea44f&style=flat-square)](https://github.com/Haxrox/HaxGHA/releases?q=ci-gate)
[![Release Tag](https://img.shields.io/github/v/tag/Haxrox/HaxGHA?filter=release-v*&sort=semver&label=release&color=0969da&style=flat-square)](https://github.com/Haxrox/HaxGHA/releases?q=release)
[![Lint & Security](https://img.shields.io/badge/lint-actionlint%20%2B%20zizmor-blue?logo=githubactions&style=flat-square)](https://github.com/Haxrox/HaxGHA/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg?style=flat-square)](LICENSE)
[![Dependabot](https://img.shields.io/badge/dependabot-weekly-025E8C?logo=dependabot&style=flat-square)](.github/dependabot.yml)
## Reusable Components

| Component | Workflow | Latest Tag Prefix | Description | Documentation |
|---|---|---|---|---|
| **Reusable CI Gate** | [`.github/workflows/reuse-ci-gate.yml`](.github/workflows/reuse-ci-gate.yml) | `ci-gate-v*` | Aggregates upstream job results into a single status check and step summary report. | [Reusable CI Gate README](docs/reuse-ci-gate.md) |
| **Reusable Release** | [`.github/workflows/reuse-release.yml`](.github/workflows/reuse-release.yml) | `release-v*` | Computes the next semantic version tag, updates the floating major tag, and creates a GitHub Release. | [Reusable Release README](docs/reuse-release.md) |

## Quick Start

### CI Gate

Use `reuse-ci-gate.yml` as a final gate job in your workflow so branch protection rules only need to require a single `CI Gate` check:

```yaml
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: echo "build"

  test:
    runs-on: ubuntu-latest
    steps:
      - run: echo "test"

  ci-gate:
    name: CI Gate
    needs: [build, test]
    if: ${{ always() }}
    uses: Haxrox/HaxGHA/.github/workflows/reuse-ci-gate.yml@ci-gate-v1
    with:
      job-results: ${{ toJSON(needs) }}
```

### Release

Use `reuse-release.yml` to automate tagged releases and floating major tags:

```yaml
jobs:
  release:
    uses: Haxrox/HaxGHA/.github/workflows/reuse-release.yml@release-v1
    permissions:
      contents: write
    with:
      bump: patch
```

## Repository Structure

- `.github/workflows/reuse-ci-gate.yml` — Reusable CI Gate workflow.
- `.github/workflows/reuse-release.yml` — Reusable Release workflow.
- `.github/workflows/ci.yml` — Internal lint (`actionlint`) and security scan (`zizmor`) workflow.
- `.github/workflows/ci-gate.yml` — Repository CI workflow calling `ci.yml` and `reuse-ci-gate.yml`.
- `.github/workflows/release.yml` — Manual `workflow_dispatch` workflow for releasing `ci-gate` or `release` targets.
- `.github/dependabot.yml` — Weekly Dependabot updates for `github-actions`.
- `actions/` — Reserved for future custom composite/JavaScript actions.

## License

This project is licensed under the [MIT License](LICENSE).
