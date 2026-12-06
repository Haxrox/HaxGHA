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
  evaluateFilters,
  parseFilters,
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

test("parseFilters parses indented YAML block lists, inline arrays, comments, and JSON", () => {
  const yamlInput = `
    # Subjob filters
    CI.actionlint:
      - ".github/**"
      - "actions/**"
    CI.test-preflight: ["actions/preflight/**", "tests/preflight/**"] # inline array
  `;

  assert.deepEqual(parseFilters(yamlInput), {
    "CI.actionlint": [".github/**", "actions/**"],
    "CI.test-preflight": ["actions/preflight/**", "tests/preflight/**"],
  });

  assert.deepEqual(
    parseFilters('{"CI.zizmor":[".github/**","actions/**"]}'),
    { "CI.zizmor": [".github/**", "actions/**"] }
  );
  assert.deepEqual(parseFilters(""), {});
  assert.throws(() => parseFilters("{bad-json"), /JSON is invalid/);
});

test("parseTargetBranches supports newline, comma, and JSON formats", () => {
  assert.deepEqual(parseTargetBranches("main\nrelease/*"), ["main", "release/*"]);
  assert.deepEqual(parseTargetBranches("main, develop"), ["main", "develop"]);
  assert.deepEqual(parseTargetBranches('["main","staging"]'), ["main", "staging"]);
});

test("pathMatches, branchMatches, and evaluateFilters handle subjobs, globs, and negations", () => {
  assert.equal(pathMatches(".github/workflows/ci.yml", [".github/**"]), true);
  assert.equal(pathMatches("docs/readme.md", ["**", "!docs/**"]), false);
  assert.equal(branchMatches("main", ["main", "release/*"]), true);

  const filters = {
    "CI.actionlint": [".github/**", "actions/**"],
    "CI.test-ci-gate": ["actions/ci-gate/**", "tests/ci-gate/**"],
    "CI.test-preflight": ["actions/preflight/**", "tests/preflight/**"],
  };

  const result = evaluateFilters(filters, ["actions/preflight/src/index.js"]);
  assert.deepEqual(result.jobs, {
    "CI.actionlint": true,
    "CI.test-ci-gate": false,
    "CI.test-preflight": true,
  });
  assert.deepEqual(result.matchedJobs, ["CI.actionlint", "CI.test-preflight"]);
});

test("run() controls subjobs per changed file and skips when only docs change", async () => {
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

  const filters = `
    CI.actionlint:
      - ".github/**"
      - "actions/**"
    CI.zizmor:
      - ".github/**"
      - "actions/**"
    CI.test-ci-gate:
      - "actions/ci-gate/**"
      - "tests/ci-gate/**"
    CI.test-preflight:
      - "actions/preflight/**"
      - "tests/preflight/**"
  `;

  try {
    // 1. Docs-only PR skips all subjobs
    fs.writeFileSync(outputFile, "");
    fs.writeFileSync(summaryFile, "");

    await withEnv(
      {
        INPUT_FILTERS: filters,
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
      "CI.test-ci-gate": false,
      "CI.test-preflight": false,
    });

    // 2. Workflow-only PR enables CI.actionlint & CI.zizmor while skipping Node test subjobs
    prFiles = [".github/workflows/ci.yml"];
    fs.writeFileSync(outputFile, "");
    fs.writeFileSync(summaryFile, "");

    await withEnv(
      {
        INPUT_FILTERS: filters,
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
      "CI.test-ci-gate": false,
      "CI.test-preflight": false,
    });
    assert.deepEqual(JSON.parse(workflowOutputs["matched-jobs"]), [
      "CI.actionlint",
      "CI.zizmor",
    ]);

    const summary = fs.readFileSync(summaryFile, "utf8");
    assert.match(summary, /## Preflight Report/);
    assert.match(summary, /\| `CI\.actionlint` \| ✅ true \|/);
    assert.match(summary, /\| `CI\.test-ci-gate` \| ⏭️ false \|/);
  } finally {
    server.close();
  }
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

  const filters = `
    CI.actionlint:
      - ".github/**"
      - "actions/**"
    CI.test-preflight:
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
        INPUT_FILTERS: filters,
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
        INPUT_FILTERS: filters,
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
      "CI.test-preflight": false,
    });
  } finally {
    process.chdir(origCwd);
    server.close();
  }
});
