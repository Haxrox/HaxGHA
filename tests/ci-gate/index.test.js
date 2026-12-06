"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");

class GateFailedError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = "GateFailedError";
    this.exitCode = exitCode;
    this.alreadyLogged = true;
  }
}

function getInput(name, { required = false, defaultValue = "" } = {}) {
  const envKey = `INPUT_${name.replace(/ /g, "_").toUpperCase()}`;
  const raw = process.env[envKey];
  const value = raw !== undefined && raw.trim() !== "" ? raw.trim() : defaultValue;

  if (required && !value) {
    throw new Error(`Input required and not supplied: ${name}`);
  }
  return value;
}

function setOutput(name, value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;

  const delimiter = `ghadelimiter_${crypto.randomUUID()}`;
  const formatted = `${name}<<${delimiter}\n${String(value)}\n${delimiter}\n`;
  fs.appendFileSync(outputPath, formatted, "utf8");
}

function appendSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  fs.appendFileSync(summaryPath, `${markdown}\n`, "utf8");
}

function formatDateInZone(date, timeZone, fallbackTzLabel) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZoneName: "short",
  }).formatToParts(date);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = map.hour === "24" ? "00" : map.hour;
  const tz = map.timeZoneName || fallbackTzLabel;
  return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}:${map.second} ${tz}`;
}

function formatDuration(startMs, endMs) {
  const elapsed = Math.max(0, Math.floor((endMs - startMs) / 1000));
  const mins = Math.floor(elapsed / 60);
  const secs = elapsed % 60;
  return mins > 0 ? `${mins}m ${secs}s (${elapsed}s)` : `${elapsed}s`;
}

function parseJobResults(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) {
    return {};
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`Input 'job-results' must be valid JSON: ${err.message}`);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Input 'job-results' must be a JSON object mapping job names to results.");
  }

  return parsed;
}

function getNextLink(linkHeader) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match) return match[1];
  }
  return null;
}

async function fetchRunJobs({ repo, runId, token, apiUrl }) {
  if (!token || !repo || !runId) {
    return null;
  }

  const baseUrl = apiUrl.replace(/\/$/, "");
  let nextUrl = `${baseUrl}/repos/${repo}/actions/runs/${runId}/jobs?per_page=100`;
  const completedJobs = [];

  try {
    while (nextUrl) {
      const resp = await fetch(nextUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "HaxGHA-CIGate",
        },
        signal: AbortSignal.timeout(15000),
      });

      if (!resp.ok) {
        console.log(
          `::notice title=CI Gate::Workflow run jobs API returned HTTP ${resp.status}; falling back to top-level job-results (grant actions: read to auto-expand sub-workflow jobs).`
        );
        return null;
      }

      const payload = await resp.json();
      const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
      for (const job of jobs) {
        if (job?.status === "completed") {
          completedJobs.push({
            name: String(job.name || "unknown"),
            result: String(job.conclusion || "unknown"),
          });
        }
      }

      nextUrl = getNextLink(resp.headers.get("link"));
    }
  } catch (err) {
    console.log(
      `::notice title=CI Gate::Could not query workflow run jobs API (${err.message}); falling back to top-level job-results.`
    );
    return null;
  }

  return completedJobs.length > 0 ? completedJobs : null;
}

function resolveEvaluatedJobs(jobResults, apiJobs) {
  if (Array.isArray(apiJobs) && apiJobs.length > 0) {
    const seenNames = apiJobs.map((j) => j.name);
    const merged = [...apiJobs];

    // Include top-level jobs from needs that were skipped before spawning runner jobs
    for (const [key, entry] of Object.entries(jobResults)) {
      const result = String(entry?.result || "unknown");
      if (result === "skipped") {
        const alreadyCovered = seenNames.some(
          (name) => name === key || name.startsWith(`${key} / `)
        );
        if (!alreadyCovered) {
          merged.push({ name: key, result: "skipped" });
        }
      }
    }

    return merged;
  }

  return Object.entries(jobResults).map(([key, entry]) => ({
    name: key,
    result: String(entry?.result || "unknown"),
  }));
}

function evaluateJobs(jobs) {
  let failedCount = 0;
  const rows = [];

  for (const job of jobs) {
    let badge;
    if (job.result === "success") {
      console.log(`::notice title=CI Gate::✅ ${job.name}: ${job.result}`);
      badge = `✅ ${job.result}`;
    } else if (job.result === "skipped") {
      console.log(`::warning title=CI Gate::⏭️ ${job.name}: skipped`);
      badge = "⏭️ skipped";
    } else {
      console.log(`::error title=CI Gate::❌ ${job.name}: ${job.result}`);
      badge = `❌ ${job.result}`;
      failedCount += 1;
    }

    rows.push({ name: job.name, result: job.result, badge });
  }

  return { failedCount, rows };
}

function buildSummaryMarkdown({
  passed,
  exitCode,
  startTimePct,
  startTimeUtc,
  duration,
  errorMessage,
  rows,
}) {
  const statusLine = passed
    ? "✅ Passed (exit code 0)"
    : `❌ Failed (exit code ${exitCode})`;

  const lines = [
    "## CI Gate Report",
    "",
    "| Metric | Value |",
    "|---|---|",
    `| **Gate Status** | ${statusLine} |`,
    `| **Start Time (Vancouver)** | \`${startTimePct}\` |`,
    `| **Start Time (UTC)** | \`${startTimeUtc}\` |`,
    `| **Duration** | \`${duration}\` |`,
  ];

  if (!passed) {
    lines.push(`| **Error Code** | \`${exitCode}\` |`);
    lines.push(`| **Error Message** | ${errorMessage} |`);
  }

  lines.push("", "### Job Results", "", "| Check | Status |", "|---|---|");

  for (const row of rows) {
    lines.push(`| \`${row.name}\` | ${row.badge} |`);
  }

  return lines.join("\n");
}

async function run() {
  const startDate = new Date();
  const startMs = startDate.getTime();
  const startTimeUtc = formatDateInZone(startDate, "UTC", "UTC");
  const startTimePct = formatDateInZone(startDate, "America/Vancouver", "PT");

  const jobResults = parseJobResults(getInput("job-results", { defaultValue: "{}" }));
  const token = getInput("token");
  const repo = process.env.GITHUB_REPOSITORY || "";
  const runId = process.env.GITHUB_RUN_ID || "";
  const apiUrl = process.env.GITHUB_API_URL || "https://api.github.com";

  const apiJobs = await fetchRunJobs({ repo, runId, token, apiUrl });
  const evaluatedJobs = resolveEvaluatedJobs(jobResults, apiJobs);

  if (evaluatedJobs.length === 0) {
    throw new Error(
      "No completed jobs found via the GitHub Actions API and 'job-results' is empty. Ensure 'actions: read' permission is granted or pass 'job-results: ${{ toJSON(needs) }}'."
    );
  }

  const { failedCount, rows } = evaluateJobs(evaluatedJobs);

  const endMs = Date.now();
  const duration = formatDuration(startMs, endMs);
  const passed = failedCount === 0;
  const exitCode = passed ? 0 : 1;
  const errorMessage = passed
    ? "None"
    : `One or more upstream CI jobs did not succeed (failed/unsuccessful jobs: ${failedCount}).`;

  setOutput("status", passed ? "passed" : "failed");
  setOutput("failed-count", String(failedCount));
  setOutput("duration", duration);
  setOutput("jobs", JSON.stringify(evaluatedJobs));

  const summary = buildSummaryMarkdown({
    passed,
    exitCode,
    startTimePct,
    startTimeUtc,
    duration,
    errorMessage,
    rows,
  });
  appendSummary(summary);

  if (!passed) {
    console.error(`::error::${errorMessage} (status code: ${exitCode})`);
    console.error("CI Gate failed because one or more upstream jobs did not succeed.");
    throw new GateFailedError(errorMessage, exitCode);
  }
}

if (require.main === module) {
  run().catch((err) => {
    if (!err.alreadyLogged) {
      console.error(`::error title=CI Gate::${err.message}`);
    }
    process.exit(err.exitCode || 1);
  });
}

module.exports = {
  GateFailedError,
  buildSummaryMarkdown,
  evaluateJobs,
  fetchRunJobs,
  formatDateInZone,
  formatDuration,
  getNextLink,
  parseJobResults,
  resolveEvaluatedJobs,
  run,
};
