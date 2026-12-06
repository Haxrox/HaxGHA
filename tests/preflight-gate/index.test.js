"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const {
  evaluateGate,
  parseJobsMap,
  run,
} = require("../../actions/preflight-gate/src/index.js");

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

function withEnv(vars, fn) {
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
    return fn();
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

test("parseJobsMap validates JSON object input", () => {
  assert.deepEqual(parseJobsMap(""), {});
  assert.deepEqual(parseJobsMap("{}"), {});
  assert.deepEqual(parseJobsMap('{"CI.node-check-preflight":true}'), {
    "CI.node-check-preflight": true,
  });

  assert.throws(() => parseJobsMap("invalid-json"), /must be valid JSON/);
  assert.throws(() => parseJobsMap("[]"), /must be a JSON object/);
});

test("evaluateGate handles direct key, fallback key, empty map, and missing key", () => {
  // 1. Direct matrix key match
  assert.deepEqual(
    evaluateGate({
      jobsMap: {
        "CI.node-check-ci-gate": false,
        "CI.node-check-preflight": true,
      },
      jobKey: "CI.node-check-preflight",
      fallbackKey: "CI.node-check",
    }),
    {
      shouldRun: true,
      matchedKey: "CI.node-check-preflight",
      reason: "Matched 'CI.node-check-preflight' = true.",
    }
  );

  // 2. Fallback key match when matrix-specific key is omitted
  assert.deepEqual(
    evaluateGate({
      jobsMap: { "CI.node-check": true },
      jobKey: "CI.node-check-preflight",
      fallbackKey: "CI.node-check",
    }),
    {
      shouldRun: true,
      matchedKey: "CI.node-check",
      reason: "Matched fallback key 'CI.node-check' = true.",
    }
  );

  // 3. Empty map defaults to true (e.g. workflow_dispatch)
  assert.equal(
    evaluateGate({
      jobsMap: {},
      jobKey: "CI.node-check-preflight",
      defaultWhenEmpty: true,
    }).shouldRun,
    true
  );

  // 4. Non-empty map without matching key skips
  assert.equal(
    evaluateGate({
      jobsMap: { "CI.actionlint": true },
      jobKey: "CI.node-check-preflight",
    }).shouldRun,
    false
  );
});

test("run() writes run and matched-key outputs to GITHUB_OUTPUT", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "preflight-gate-"));
  const outputFile = path.join(tmpDir, "output.txt");
  fs.writeFileSync(outputFile, "");

  withEnv(
    {
      INPUT_JOBS: JSON.stringify({
        "CI.node-check-ci-gate": false,
        "CI.node-check-preflight": true,
      }),
      "INPUT_JOB-KEY": "CI.node-check-ci-gate",
      "INPUT_FALLBACK-KEY": "CI.node-check",
      GITHUB_OUTPUT: outputFile,
    },
    () => run()
  );

  const outputs = parseGhaOutputs(outputFile);
  assert.equal(outputs.run, "false");
  assert.equal(outputs["matched-key"], "CI.node-check-ci-gate");
});
