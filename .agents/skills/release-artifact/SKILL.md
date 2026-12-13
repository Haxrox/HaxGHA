---
name: haxgha-release-artifact
description: Upload build outputs as named workflow artifacts for attachment by the HaxGHA reusable release workflow.
---

# HaxGHA Release Artifact Action

Use `Haxrox/HaxGHA/actions/release-artifact@release-v1` after building files and before calling `reuse-release.yml`.

```yaml
- id: package
  uses: Haxrox/HaxGHA/actions/release-artifact@release-v1
  with:
    name: app-linux
    path: |
      dist/app
      checksums.txt
```

Pass the artifact name to the release workflow as a JSON array, for example `artifact-names: '["app-linux"]'`. `path` accepts newline-separated paths or globs; missing files fail. Outputs include the artifact name, digest, and ID. Retention defaults to 30 days and compression to level 6. Pin to the chosen release tag.
