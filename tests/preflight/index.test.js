"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const {
  branchMatches,
  evaluateJobs,
  parseJobsConfig,
  parseTargetBranches,
  pathMatches,
  run,
} = require("../../actions/preflight/src/index.js");

function parseGhaOutputs(outputFile) {
  const content = fs.readFileSync(outputFile, "utf8");
  const outputs = {};
  const regex = /^([^<\n]+)<<([^\n]+)\n([\s\S]*?)\n\2$/gm;
  let match;
  while ((match = regex.exec(content)) !== null) {
    outputs[match[1]] = match[3];
  }
  return outputs;
}

async function withEnv(vars, fn) {
  const previous = {};
  for (const [key, val] of Object.entries(vars)) {
    previous[key] = process.env[key];
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
  try {
    return await fn();
  } finally {
    for (const [key, val] of Object.entries(previous)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
  }
}

test("parseJobsConfig parses mapping syntax, list syntax, overrides, and JSON", () => {
  const mappingYaml = `
    # Mapping syntax
    CI.actionlint:
      filters:
        - ".github/**"
        - "actions/**"
      override: true
    CI.node-check-ci-gate:
      filters: ["actions/ci-gate/**"]
      override: false
    CI.zizmor:
      filters:
        - ".github/**"
  `;

  assert.deepEqual(parseJobsConfig(mappingYaml), {
    "CI.actionlint": {
      filters: [".github/**", "actions/**"],
      override: true,
    },
    "CI.node-check-ci-gate": {
      filters: ["actions/ci-gate/**"],
      override: false,
    },
    "CI.zizmor": {
      filters: [".github/**"],
      override: undefined,
    },
  });

  const listYaml = `
    - CI.actionlint:
        filters:
          - ".github/**"
        override: true
    - CI.node-check-preflight:
        filters:
          - "actions/preflight/**"
        override: false
  `;

  assert.deepEqual(parseJobsConfig(listYaml), {
    "CI.actionlint": {
      filters: [".github/**"],
      override: true,
    },
    "CI.node-check-preflight": {
      filters: ["actions/preflight/**"],
      override: false,
    },
  });

  assert.deepEqual(
    parseJobsConfig('{"CI.zizmor":{"filters":[".github/**"],"override":false}}'),
    { "CI.zizmor": { filters: [".github/**"], override: false } }
  );
  assert.deepEqual(parseJobsConfig(""), {});
  assert.throws(() => parseJobsConfig("{bad-json"), /JSON is invalid/);
});

test("parseTargetBranches supports newline, comma, and JSON formats", () => {
  assert.deepEqual(parseTargetBranches("main\nrelease/*"), ["main", "release/*"]);
  assert.deepEqual(parseTargetBranches("main, develop"), ["main", "develop"]);
  assert.deepEqual(parseTargetBranches('["main","staging"]'), ["main", "staging"]);
});

test("evaluateJobs applies per-job override before path glob matching", () => {
  assert.equal(pathMatches(".github/workflows/ci.yml", [".github/**"]), true);
  assert.equal(pathMatches("docs/readme.md", ["**", "!docs/**"]), false);
  assert.equal(branchMatches("main", ["main", "release/*"]), true);

  const configs = {
    "CI.actionlint": { filters: [".github/**"], override: undefined },
    "CI.force-run": { filters: ["never-matches/**"], override: true },
    "CI.force-skip": { filters: [".github/**"], override: false },
  };

  const result = evaluateJobs(configs, [".github/workflows/ci.yml"]);
  assert.deepEqual(result.jobs, {
    "CI.actionlint": true,
    "CI.force-run": true,
    "CI.force-skip": false,
  });
  assert.deepEqual(result.matchedJobs, ["CI.actionlint", "CI.force-run"]);
});

test("run() controls subjobs via path filters and per-job overrides on PRs", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "preflight-subjobs-"));
  const outputFile = path.join(tmpDir, "output.txt");
  const summaryFile = path.join(tmpDir, "summary.md");
  const eventFile = path.join(tmpDir, "event.json");

  fs.writeFileSync(
    eventFile,
    JSON.stringify({
      pull_request: { number: 12, base: { ref: "main" } },
    })
  );

  let prFiles = ["README.md"];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/repos/Haxrox/HaxGHA/pulls/12/files") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(prFiles.map((filename) => ({ filename }))));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseApiUrl = `http://127.0.0.1:${port}`;

  const jobsConfig = `
    CI.actionlint:
      filters:
        - ".github/**"
        - "actions/**"
    CI.zizmor:
      filters:
        - ".github/**"
        - "actions/**"
    CI.node-check-ci-gate:
      filters:
        - "actions/ci-gate/**"
        - "tests/ci-gate/**"
    CI.node-check-preflight:
      filters:
        - "actions/preflight/**"
        - "tests/preflight/**"
  `;

  try {
    // 1. Docs-only PR skips all subjobs
    fs.writeFileSync(outputFile, "");
    fs.writeFileSync(summaryFile, "");

    await withEnv(
      {
        INPUT_JOBS: jobsConfig,
        "INPUT_SKIP-PR-MERGE-TO-TARGET": "true",
        INPUT_TOKEN: "test-token",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_EVENT_PATH: eventFile,
        GITHUB_REPOSITORY: "Haxrox/HaxGHA",
        GITHUB_API_URL: baseApiUrl,
        GITHUB_OUTPUT: outputFile,
        GITHUB_STEP_SUMMARY: summaryFile,
      },
      () => run()
    );

    const skippedOutputs = parseGhaOutputs(outputFile);
    assert.equal(skippedOutputs["should-run"], "false");
    assert.deepEqual(JSON.parse(skippedOutputs.jobs), {
      "CI.actionlint": false,
      "CI.zizmor": false,
      "CI.node-check-ci-gate": false,
      "CI.node-check-preflight": false,
    });

    // 2. Workflow-only PR enables CI.actionlint & CI.zizmor while skipping Node test subjobs
    prFiles = [".github/workflows/ci.yml"];
    fs.writeFileSync(outputFile, "");
    fs.writeFileSync(summaryFile, "");

    await withEnv(
      {
        INPUT_JOBS: jobsConfig,
        "INPUT_SKIP-PR-MERGE-TO-TARGET": "true",
        INPUT_TOKEN: "test-token",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_EVENT_PATH: eventFile,
        GITHUB_REPOSITORY: "Haxrox/HaxGHA",
        GITHUB_API_URL: baseApiUrl,
        GITHUB_OUTPUT: outputFile,
        GITHUB_STEP_SUMMARY: summaryFile,
      },
      () => run()
    );

    const workflowOutputs = parseGhaOutputs(outputFile);
    assert.equal(workflowOutputs["should-run"], "true");
    assert.deepEqual(JSON.parse(workflowOutputs.jobs), {
      "CI.actionlint": true,
      "CI.zizmor": true,
      "CI.node-check-ci-gate": false,
      "CI.node-check-preflight": false,
    });

    const summary = fs.readFileSync(summaryFile, "utf8");
    assert.match(summary, /## Preflight Report/);
    assert.match(summary, /\| `CI\.actionlint` \| ✅ true \| path filter \|/);
  } finally {
    server.close();
  }
});

test("run() uses per-job overrides on workflow_dispatch without needing file diffs", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "preflight-override-"));
  const outputFile = path.join(tmpDir, "output.txt");
  const summaryFile = path.join(tmpDir, "summary.md");
  fs.writeFileSync(outputFile, "");
  fs.writeFileSync(summaryFile, "");

  const releaseJobsConfig = `
    CI.actionlint:
      filters:
        - ".github/**"
        - "actions/**"
      override: true
    CI.node-check-ci-gate:
      filters:
        - "actions/ci-gate/**"
      override: true
    CI.node-check-preflight:
      filters:
        - "actions/preflight/**"
      override: false
  `;

  await withEnv(
    {
      INPUT_JOBS: releaseJobsConfig,
      "INPUT_SKIP-PR-MERGE-TO-TARGET": "false",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF_NAME: "main",
      GITHUB_OUTPUT: outputFile,
      GITHUB_STEP_SUMMARY: summaryFile,
    },
    () => run()
  );

  const outputs = parseGhaOutputs(outputFile);
  assert.equal(outputs["should-run"], "true");
  assert.deepEqual(JSON.parse(outputs.jobs), {
    "CI.actionlint": true,
    "CI.node-check-ci-gate": true,
    "CI.node-check-preflight": false,
  });

  const summary = fs.readFileSync(summaryFile, "utf8");
  assert.match(summary, /\| `CI\.node-check-ci-gate` \| ✅ true \| override \(`true`\) \|/);
  assert.match(summary, /\| `CI\.node-check-preflight` \| ⏭️ false \| override \(`false`\) \|/);
});

test("run() respects skip-pr-merge-to-target=true vs skip-pr-merge-to-target=false on PR merge to target branch", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "preflight-merge-"));
  const repoDir = path.join(tmpDir, "repo");
  fs.mkdirSync(repoDir);

  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });

  fs.writeFileSync(path.join(repoDir, "README.md"), "# Init\n");
  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-m", "chore: initial"], { cwd: repoDir });
  const beforeSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoDir,
    encoding: "utf8",
  }).trim();

  fs.mkdirSync(path.join(repoDir, "actions/ci-gate"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, "actions/ci-gate/action.yml"), "name: CI Gate\n");
  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-m", "feat: add ci-gate (#42)"], { cwd: repoDir });
  const afterSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoDir,
    encoding: "utf8",
  }).trim();

  const eventFile = path.join(tmpDir, "push-event.json");
  fs.writeFileSync(
    eventFile,
    JSON.stringify({
      before: beforeSha,
      after: afterSha,
      head_commit: { message: "feat: add ci-gate (#42)" },
    })
  );

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === `/repos/Haxrox/HaxGHA/commits/${afterSha}/pulls`) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify([
          { number: 42, merged_at: "2026-12-06T12:00:00Z", base: { ref: "main" } },
        ])
      );
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseApiUrl = `http://127.0.0.1:${port}`;

  const jobsConfig = `
    CI.actionlint:
      filters:
        - ".github/**"
        - "actions/**"
    CI.node-check-preflight:
      filters:
        - "actions/preflight/**"
  `;

  const origCwd = process.cwd();
  process.chdir(repoDir);

  try {
    // 1. skip-pr-merge-to-target = true -> skips post-merge CI on target branch
    const outSkip = path.join(tmpDir, "out-skip.txt");
    const sumSkip = path.join(tmpDir, "sum-skip.md");
    fs.writeFileSync(outSkip, "");
    fs.writeFileSync(sumSkip, "");

    await withEnv(
      {
        INPUT_JOBS: jobsConfig,
        "INPUT_SKIP-PR-MERGE-TO-TARGET": "true",
        "INPUT_TARGET-BRANCHES": "main",
        INPUT_TOKEN: "test-token",
        GITHUB_EVENT_NAME: "push",
        GITHUB_EVENT_PATH: eventFile,
        GITHUB_REF_NAME: "main",
        GITHUB_SHA: afterSha,
        GITHUB_REPOSITORY: "Haxrox/HaxGHA",
        GITHUB_API_URL: baseApiUrl,
        GITHUB_OUTPUT: outSkip,
        GITHUB_STEP_SUMMARY: sumSkip,
      },
      () => run()
    );

    const skippedOutputs = parseGhaOutputs(outSkip);
    assert.equal(skippedOutputs["should-run"], "false");
    assert.match(skippedOutputs["skip-reason"], /PR #42 merged into 'main'/);

    // 2. skip-pr-merge-to-target = false -> runs matching subjobs even on PR merge to target branch
    const outRun = path.join(tmpDir, "out-run.txt");
    const sumRun = path.join(tmpDir, "sum-run.md");
    fs.writeFileSync(outRun, "");
    fs.writeFileSync(sumRun, "");

    await withEnv(
      {
        INPUT_JOBS: jobsConfig,
        "INPUT_SKIP-PR-MERGE-TO-TARGET": "false",
        "INPUT_TARGET-BRANCHES": "main",
        INPUT_TOKEN: "test-token",
        GITHUB_EVENT_NAME: "push",
        GITHUB_EVENT_PATH: eventFile,
        GITHUB_REF_NAME: "main",
        GITHUB_SHA: afterSha,
        GITHUB_REPOSITORY: "Haxrox/HaxGHA",
        GITHUB_API_URL: baseApiUrl,
        GITHUB_OUTPUT: outRun,
        GITHUB_STEP_SUMMARY: sumRun,
      },
      () => run()
    );

    const runOutputs = parseGhaOutputs(outRun);
    assert.equal(runOutputs["should-run"], "true");
    assert.deepEqual(JSON.parse(runOutputs.jobs), {
      "CI.actionlint": true,
      "CI.node-check-preflight": false,
    });
  } finally {
    process.chdir(origCwd);
    server.close();
  }
});
