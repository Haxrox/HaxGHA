"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");

function getInput(name, { required = false, defaultValue = "" } = {}) {
  const envKey = `INPUT_${name.replace(/ /g, "_").toUpperCase()}`;
  const raw = process.env[envKey];
  const value = raw !== undefined && raw.trim() !== "" ? raw.trim() : defaultValue;

  if (required && !value) {
    throw new Error(`Input required and not supplied: ${name}`);
  }
  return value;
}

function getBooleanInput(name, { defaultValue = true } = {}) {
  const raw = getInput(name, { defaultValue: defaultValue ? "true" : "false" }).toLowerCase();
  if (["true", "1", "yes"].includes(raw)) return true;
  if (["false", "0", "no"].includes(raw)) return false;
  throw new Error(`Input '${name}' must be a boolean ('true' or 'false'), got: '${raw}'`);
}

function setOutput(name, value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;

  const delimiter = `ghadelimiter_${crypto.randomUUID()}`;
  const formatted = `${name}<<${delimiter}\n${String(value)}\n${delimiter}\n`;
  fs.appendFileSync(outputPath, formatted, "utf8");
}

function parseJobsMap(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) {
    return {};
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`Input 'jobs' must be valid JSON: ${err.message}`);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Input 'jobs' must be a JSON object mapping job keys to booleans.");
  }

  return parsed;
}

function isTruthyFlag(value) {
  return value === true || String(value).trim().toLowerCase() === "true";
}

function evaluateGate({ jobsMap, jobKey, fallbackKey = "", defaultWhenEmpty = true }) {
  const keys = Object.keys(jobsMap);
  if (keys.length === 0) {
    return {
      shouldRun: defaultWhenEmpty,
      matchedKey: "default",
      reason: defaultWhenEmpty
        ? "Jobs map is empty — running by default."
        : "Jobs map is empty — skipping by default.",
    };
  }

  if (Object.prototype.hasOwnProperty.call(jobsMap, jobKey)) {
    const enabled = isTruthyFlag(jobsMap[jobKey]);
    return {
      shouldRun: enabled,
      matchedKey: jobKey,
      reason: enabled
        ? `Matched '${jobKey}' = true.`
        : `Skipped because '${jobKey}' = false.`,
    };
  }

  if (fallbackKey && Object.prototype.hasOwnProperty.call(jobsMap, fallbackKey)) {
    const enabled = isTruthyFlag(jobsMap[fallbackKey]);
    return {
      shouldRun: enabled,
      matchedKey: fallbackKey,
      reason: enabled
        ? `Matched fallback key '${fallbackKey}' = true.`
        : `Skipped because fallback key '${fallbackKey}' = false.`,
    };
  }

  return {
    shouldRun: false,
    matchedKey: "",
    reason: `Key '${jobKey}'${fallbackKey ? ` (or '${fallbackKey}')` : ""} not enabled in preflight jobs map.`,
  };
}

function run() {
  const jobsMap = parseJobsMap(getInput("jobs", { defaultValue: "{}" }));
  const jobKey = getInput("job-key", { required: true });
  const fallbackKey = getInput("fallback-key");
  const defaultWhenEmpty = getBooleanInput("default-when-empty", { defaultValue: true });

  const result = evaluateGate({
    jobsMap,
    jobKey,
    fallbackKey,
    defaultWhenEmpty,
  });

  setOutput("run", result.shouldRun ? "true" : "false");
  setOutput("matched-key", result.matchedKey);

  if (result.shouldRun) {
    console.log(`::notice title=Preflight Gate::✅ Running '${jobKey}' (${result.reason})`);
  } else {
    console.log(`::notice title=Preflight Gate::⏭️ Skipping '${jobKey}' (${result.reason})`);
  }
}

if (require.main === module) {
  try {
    run();
  } catch (err) {
    console.error(`::error title=Preflight Gate::${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  evaluateGate,
  parseJobsMap,
  run,
};
