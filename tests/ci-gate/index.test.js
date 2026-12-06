"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const {
  formatDateInZone,
  formatDuration,
  parseJobResults,
  resolveEvaluatedJobs,
  run,
} = require("../../actions/ci-gate/src/index.js");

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

test("parseJobResults validates JSON object structure", () => {
  assert.deepEqual(parseJobResults('{"lint":{"result":"success"}}'), {
    lint: { result: "success" },
  });
  assert.deepEqual(parseJobResults(""), {});
  assert.deepEqual(parseJobResults("   "), {});

  assert.throws(() => parseJobResults("not-json"), /must be valid JSON/);
  assert.throws(() => parseJobResults("[]"), /must be a JSON object/);
});

test("formatDateInZone and formatDuration format timestamps and elapsed time", () => {
  const sample = new Date("2026-12-06T18:30:00Z");
  assert.equal(formatDateInZone(sample, "UTC", "UTC"), "2026-12-06 18:30:00 UTC");
  assert.match(
    formatDateInZone(sample, "America/Vancouver", "PT"),
    /^2026-12-06 (10|11):30:00 (PST|PDT|GMT-[78])$/
  );

  assert.equal(formatDuration(1000, 1000), "0s");
  assert.equal(formatDuration(1000, 46000), "45s");
  assert.equal(formatDuration(1000, 126000), "2m 5s (125s)");
});

test("resolveEvaluatedJobs merges sub-workflow API jobs with top-level skipped jobs", () => {
  const topLevel = {
    preflight: { result: "success" },
    CI: { result: "success" },
    deploy: { result: "skipped" },
  };

  const apiJobs = [
    { name: "preflight / Preflight", result: "success" },
    { name: "CI / actionlint", result: "skipped" },
    { name: "CI / zizmor", result: "success" },
  ];

  assert.deepEqual(resolveEvaluatedJobs(topLevel, apiJobs), [
    { name: "preflight / Preflight", result: "success" },
    { name: "CI / actionlint", result: "skipped" },
    { name: "CI / zizmor", result: "success" },
    { name: "deploy", result: "skipped" },
  ]);
});

test("run() passes on success + skipped jobs and writes summary report", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-gate-pass-"));
  const outputFile = path.join(tmpDir, "output.txt");
  const summaryFile = path.join(tmpDir, "summary.md");
  fs.writeFileSync(outputFile, "");
  fs.writeFileSync(summaryFile, "");

  await withEnv(
    {
      "INPUT_JOB-RESULTS": JSON.stringify({
        lint: { result: "success" },
        docs: { result: "skipped" },
      }),
      INPUT_TOKEN: "",
      GITHUB_OUTPUT: outputFile,
      GITHUB_STEP_SUMMARY: summaryFile,
    },
    () => run()
  );

  const outputs = parseGhaOutputs(outputFile);
  assert.equal(outputs.status, "passed");
  assert.equal(outputs["failed-count"], "0");

  const summary = fs.readFileSync(summaryFile, "utf8");
  assert.match(summary, /## CI Gate Report/);
  assert.match(summary, /✅ Passed \(exit code 0\)/);
  assert.match(summary, /\*\*Start Time \(Vancouver\)\*\*/);
  assert.match(summary, /\| `lint` \| ✅ success \|/);
  assert.match(summary, /\| `docs` \| ⏭️ skipped \|/);
});

test("run() fails with exit code 1 when an upstream job fails", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-gate-fail-"));
  const outputFile = path.join(tmpDir, "output.txt");
  const summaryFile = path.join(tmpDir, "summary.md");
  fs.writeFileSync(outputFile, "");
  fs.writeFileSync(summaryFile, "");

  await assert.rejects(
    () =>
      withEnv(
        {
          "INPUT_JOB-RESULTS": JSON.stringify({
            lint: { result: "success" },
            build: { result: "failure" },
            test: { result: "cancelled" },
          }),
          INPUT_TOKEN: "",
          GITHUB_OUTPUT: outputFile,
          GITHUB_STEP_SUMMARY: summaryFile,
        },
        () => run()
      ),
    /One or more upstream CI jobs did not succeed/
  );

  const outputs = parseGhaOutputs(outputFile);
  assert.equal(outputs.status, "failed");
  assert.equal(outputs["failed-count"], "2");

  const summary = fs.readFileSync(summaryFile, "utf8");
  assert.match(summary, /❌ Failed \(exit code 1\)/);
  assert.match(summary, /\| \*\*Error Code\*\* \| `1` \|/);
  assert.match(summary, /\| `build` \| ❌ failure \|/);
  assert.match(summary, /\| `test` \| ❌ cancelled \|/);
});

test("run() expands paginated sub-workflow jobs from GitHub Actions API without job-results", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-gate-api-"));
  const outputFile = path.join(tmpDir, "output.txt");
  const summaryFile = path.join(tmpDir, "summary.md");
  fs.writeFileSync(outputFile, "");
  fs.writeFileSync(summaryFile, "");

  let baseApiUrl = "";
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, baseApiUrl);
    if (url.pathname === "/repos/Haxrox/HaxGHA/actions/runs/98765/jobs") {
      const page = url.searchParams.get("page") || "1";
      if (page === "1") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          Link: `<${baseApiUrl}/repos/Haxrox/HaxGHA/actions/runs/98765/jobs?per_page=100&page=2>; rel="next"`,
        });
        res.end(
          JSON.stringify({
            jobs: [
              { name: "CI / actionlint", status: "completed", conclusion: "success" },
              { name: "CI Gate", status: "in_progress", conclusion: null },
            ],
          })
        );
        return;
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jobs: [{ name: "CI / zizmor", status: "completed", conclusion: "skipped" }],
        })
      );
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  baseApiUrl = `http://127.0.0.1:${port}`;

  try {
    await withEnv(
      {
        "INPUT_JOB-RESULTS": undefined,
        INPUT_TOKEN: "test-token",
        GITHUB_REPOSITORY: "Haxrox/HaxGHA",
        GITHUB_RUN_ID: "98765",
        GITHUB_API_URL: baseApiUrl,
        GITHUB_OUTPUT: outputFile,
        GITHUB_STEP_SUMMARY: summaryFile,
      },
      () => run()
    );

    const outputs = parseGhaOutputs(outputFile);
    assert.equal(outputs.status, "passed");
    assert.deepEqual(JSON.parse(outputs.jobs), [
      { name: "CI / actionlint", result: "success" },
      { name: "CI / zizmor", result: "skipped" },
    ]);

    const summary = fs.readFileSync(summaryFile, "utf8");
    assert.match(summary, /\| `CI \/ actionlint` \| ✅ success \|/);
    assert.match(summary, /\| `CI \/ zizmor` \| ⏭️ skipped \|/);
  } finally {
    server.close();
  }
});

test("run() falls back gracefully when GitHub API returns 403", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-gate-403-"));
  const outputFile = path.join(tmpDir, "output.txt");
  const summaryFile = path.join(tmpDir, "summary.md");
  fs.writeFileSync(outputFile, "");
  fs.writeFileSync(summaryFile, "");

  const server = http.createServer((req, res) => {
    assert.equal(req.method, "GET");
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "Resource not accessible by integration" }));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    await withEnv(
      {
        "INPUT_JOB-RESULTS": JSON.stringify({
          CI: { result: "success" },
        }),
        INPUT_TOKEN: "restricted-token",
        GITHUB_REPOSITORY: "Haxrox/HaxGHA",
        GITHUB_RUN_ID: "98765",
        GITHUB_API_URL: `http://127.0.0.1:${port}`,
        GITHUB_OUTPUT: outputFile,
        GITHUB_STEP_SUMMARY: summaryFile,
      },
      () => run()
    );

    const outputs = parseGhaOutputs(outputFile);
    assert.equal(outputs.status, "passed");
    assert.deepEqual(JSON.parse(outputs.jobs), [{ name: "CI", result: "success" }]);
  } finally {
    server.close();
  }
});

test("run() throws when API returns no jobs and job-results is empty", async () => {
  await assert.rejects(
    () =>
      withEnv(
        {
          "INPUT_JOB-RESULTS": "{}",
          INPUT_TOKEN: "",
        },
        () => run()
      ),
    /No completed jobs found/
  );
});
