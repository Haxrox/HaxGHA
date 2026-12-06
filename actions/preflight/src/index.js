"use strict";

const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");

const ZERO_SHA = "0000000000000000000000000000000000000000";

function getInput(name, { required = false, defaultValue = "" } = {}) {
  const envKey = `INPUT_${name.replace(/ /g, "_").toUpperCase()}`;
  const raw = process.env[envKey];
  const value = raw !== undefined && raw.trim() !== "" ? raw.trim() : defaultValue;

  if (required && !value) {
    throw new Error(`Input required and not supplied: ${name}`);
  }
  return value;
}

function getBooleanInput(name, { defaultValue = false } = {}) {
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

function appendSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  fs.appendFileSync(summaryPath, `${markdown}\n`, "utf8");
}

function unquote(str) {
  const trimmed = str.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function stripUnquotedComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote && line[i - 1] !== "\\") {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseSimpleYamlDict(raw) {
  const nonEmptyLines = raw
    .split(/\r?\n/)
    .map((rawLine) => stripUnquotedComment(rawLine))
    .filter((line) => line.trim().length > 0);

  const minIndent =
    nonEmptyLines.length > 0
      ? Math.min(...nonEmptyLines.map((line) => line.match(/^\s*/)[0].length))
      : 0;

  const result = {};
  let currentKey = null;

  for (const rawLine of nonEmptyLines) {
    const line = rawLine.slice(minIndent);
    const trimmed = line.trim();

    if (!/^\s/.test(line)) {
      const colonIdx = trimmed.indexOf(":");
      if (colonIdx === -1) {
        throw new Error(`Invalid YAML syntax in filters near: ${rawLine}`);
      }
      currentKey = unquote(trimmed.slice(0, colonIdx));
      const rest = trimmed.slice(colonIdx + 1).trim();

      if (!rest) {
        result[currentKey] = [];
      } else if (rest.startsWith("[") && rest.endsWith("]")) {
        const inner = rest.slice(1, -1).trim();
        result[currentKey] = inner
          ? inner.split(",").map((item) => unquote(item)).filter(Boolean)
          : [];
      } else {
        result[currentKey] = [unquote(rest)];
      }
      continue;
    }

    if (trimmed.startsWith("- ") && currentKey !== null) {
      const item = unquote(trimmed.slice(2));
      if (item) {
        result[currentKey].push(item);
      }
      continue;
    }

    throw new Error(`Unsupported YAML syntax in filters near: ${rawLine}`);
  }

  return result;
}

function parseFilters(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) {
    return {};
  }

  let parsed;
  if (trimmed.startsWith("{")) {
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`Input 'filters' JSON is invalid: ${err.message}`);
    }
  } else {
    parsed = parseSimpleYamlDict(trimmed);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Input 'filters' must map job/subjob names to arrays of file glob patterns.");
  }

  const normalized = {};
  for (const [jobName, patterns] of Object.entries(parsed)) {
    if (!Array.isArray(patterns)) {
      throw new Error(`Filter for job '${jobName}' must be an array of glob patterns.`);
    }
    normalized[jobName] = patterns.map((p) => String(p).trim()).filter(Boolean);
  }
  return normalized;
}

function parseTargetBranches(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("[")) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`Input 'target-branches' JSON is invalid: ${err.message}`);
    }
    if (!Array.isArray(parsed)) {
      throw new Error("Input 'target-branches' JSON must be an array of branch patterns.");
    }
    return parsed.map((b) => String(b).trim()).filter(Boolean);
  }

  return trimmed
    .split(/[\r\n,]+/)
    .map((b) => b.trim())
    .filter(Boolean);
}

function globToRegex(pattern) {
  const clean = pattern.replace(/^\.\//, "").replace(/^\/+/, "");
  let regexStr = "^";
  let i = 0;

  while (i < clean.length) {
    const ch = clean[i];
    if (ch === "*") {
      if (clean[i + 1] === "*") {
        if (clean[i + 2] === "/") {
          regexStr += "(?:.+/)?";
          i += 3;
        } else {
          regexStr += ".*";
          i += 2;
        }
      } else {
        regexStr += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      regexStr += "[^/]";
      i += 1;
    } else if ("\\^$.|+()[]{}".includes(ch)) {
      regexStr += `\\${ch}`;
      i += 1;
    } else {
      regexStr += ch;
      i += 1;
    }
  }

  regexStr += "$";
  return new RegExp(regexStr);
}

function pathMatches(filePath, patterns) {
  const normalizedPath = filePath.replace(/^\.\//, "").replace(/^\/+/, "");
  let matched = false;

  for (const rawPattern of patterns) {
    const isNegated = rawPattern.startsWith("!");
    const pattern = isNegated ? rawPattern.slice(1).trim() : rawPattern.trim();
    if (!pattern) continue;

    const regex = globToRegex(pattern);
    if (regex.test(normalizedPath)) {
      matched = !isNegated;
    }
  }

  return matched;
}

function branchMatches(branchName, patterns) {
  return pathMatches(branchName, patterns);
}

function evaluateFilters(filters, changedFiles) {
  const jobs = {};
  const matchedJobs = [];

  for (const [jobKey, patterns] of Object.entries(filters)) {
    const isMatch = changedFiles.some((file) => pathMatches(file, patterns));
    jobs[jobKey] = isMatch;
    if (isMatch) {
      matchedJobs.push(jobKey);
    }
  }

  return { jobs, matchedJobs };
}

function getNextLink(linkHeader) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match) return match[1];
  }
  return null;
}

async function fetchPaginatedItems(initialUrl, token, extractItems) {
  const items = [];
  let nextUrl = initialUrl;

  while (nextUrl) {
    const resp = await fetch(nextUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "HaxGHA-Preflight",
      },
      signal: AbortSignal.timeout(15000),
    });

    if (!resp.ok) {
      throw new Error(`GitHub API request failed (${resp.status}) for ${nextUrl}`);
    }

    const payload = await resp.json();
    items.push(...extractItems(payload));
    nextUrl = getNextLink(resp.headers.get("link"));
  }

  return items;
}

async function isPrMergeCommit({
  eventName,
  branch,
  targetBranches,
  eventPayload,
  repo,
  sha,
  token,
  apiUrl,
}) {
  if (eventName !== "push" || !branchMatches(branch, targetBranches)) {
    return { isPrMerge: false, reason: "" };
  }

  const headMessage = String(eventPayload?.head_commit?.message || "");
  const mergeMsgMatch = headMessage.match(/^Merge pull request #(\d+)\b/m);
  if (mergeMsgMatch) {
    return {
      isPrMerge: true,
      reason: `PR #${mergeMsgMatch[1]} merged into '${branch}' — skipping redundant post-merge CI.`,
    };
  }

  if (token && repo && sha && sha !== ZERO_SHA) {
    try {
      const baseUrl = apiUrl.replace(/\/$/, "");
      const url = `${baseUrl}/repos/${repo}/commits/${sha}/pulls`;
      const resp = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "HaxGHA-Preflight",
        },
        signal: AbortSignal.timeout(15000),
      });

      if (resp.ok) {
        const pulls = await resp.json();
        if (Array.isArray(pulls)) {
          const mergedPr = pulls.find(
            (pr) => pr?.merged_at && pr?.base?.ref === branch
          );
          if (mergedPr) {
            return {
              isPrMerge: true,
              reason: `PR #${mergedPr.number} merged into '${branch}' — skipping redundant post-merge CI.`,
            };
          }
        }
      }
    } catch (err) {
      console.log(
        `::notice title=Preflight::Could not query commit PRs API (${err.message}); falling back to changed-file evaluation.`
      );
    }
  }

  return { isPrMerge: false, reason: "" };
}

function getChangedFilesFromGit(beforeSha, afterSha) {
  try {
    if (beforeSha && beforeSha !== ZERO_SHA && afterSha && afterSha !== ZERO_SHA) {
      const out = execFileSync(
        "git",
        ["diff", "--name-only", `${beforeSha}..${afterSha}`],
        { encoding: "utf8" }
      );
      return out.split(/\r?\n/).map((f) => f.trim()).filter(Boolean);
    }

    const out = execFileSync(
      "git",
      ["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"],
      { encoding: "utf8" }
    );
    return out.split(/\r?\n/).map((f) => f.trim()).filter(Boolean);
  } catch {
    return null;
  }
}

async function getChangedFiles({
  eventName,
  eventPayload,
  repo,
  sha,
  token,
  apiUrl,
}) {
  const baseUrl = apiUrl.replace(/\/$/, "");

  if (
    (eventName === "pull_request" || eventName === "pull_request_target") &&
    eventPayload?.pull_request?.number
  ) {
    const prNumber = eventPayload.pull_request.number;
    if (token && repo) {
      const url = `${baseUrl}/repos/${repo}/pulls/${prNumber}/files?per_page=100`;
      const files = await fetchPaginatedItems(url, token, (payload) =>
        Array.isArray(payload) ? payload.map((f) => f.filename).filter(Boolean) : []
      );
      return files;
    }
  }

  if (eventName === "push") {
    const beforeSha = String(eventPayload?.before || "");
    const afterSha = String(eventPayload?.after || sha || "");

    if (token && repo && beforeSha && beforeSha !== ZERO_SHA && afterSha && afterSha !== ZERO_SHA) {
      try {
        const url = `${baseUrl}/repos/${repo}/compare/${beforeSha}...${afterSha}`;
        const resp = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "HaxGHA-Preflight",
          },
          signal: AbortSignal.timeout(15000),
        });
        if (resp.ok) {
          const payload = await resp.json();
          if (Array.isArray(payload?.files)) {
            return payload.files.map((f) => f.filename).filter(Boolean);
          }
        }
      } catch {
        // Fall back to local git diff below
      }
    }

    const gitFiles = getChangedFilesFromGit(beforeSha, afterSha);
    if (gitFiles !== null) {
      return gitFiles;
    }

    const commitFiles = new Set();
    const commits = Array.isArray(eventPayload?.commits) ? eventPayload.commits : [];
    for (const commit of commits) {
      for (const f of [...(commit.added || []), ...(commit.modified || []), ...(commit.removed || [])]) {
        commitFiles.add(f);
      }
    }
    return [...commitFiles];
  }

  return null;
}

function buildSummaryMarkdown({
  shouldRun,
  skipReason,
  eventName,
  branch,
  skipPrMergeToMain,
  jobs,
  changedFiles,
}) {
  const statusLine = shouldRun ? "✅ Running Matching Jobs" : "⏭️ Skipped";
  const lines = [
    "## Preflight Report",
    "",
    "| Metric | Value |",
    "|---|---|",
    `| **Decision** | ${statusLine} |`,
    `| **Event** | \`${eventName || "unknown"}\` |`,
    `| **Branch** | \`${branch || "unknown"}\` |`,
    `| **Skip PR Merge to Main** | \`${skipPrMergeToMain}\` |`,
  ];

  if (!shouldRun && skipReason) {
    lines.push(`| **Skip Reason** | ${skipReason} |`);
  }

  const jobEntries = Object.entries(jobs);
  if (jobEntries.length > 0) {
    lines.push("", "### Job / Subjob Control", "", "| Target | Run |", "|---|---|");
    for (const [jobKey, enabled] of jobEntries) {
      lines.push(`| \`${jobKey}\` | ${enabled ? "✅ true" : "⏭️ false"} |`);
    }
  }

  if (Array.isArray(changedFiles)) {
    lines.push("", `### Changed Files (${changedFiles.length})`, "");
    if (changedFiles.length === 0) {
      lines.push("_No changed files detected._");
    } else {
      for (const file of changedFiles.slice(0, 50)) {
        lines.push(`- \`${file}\``);
      }
      if (changedFiles.length > 50) {
        lines.push(`- _...and ${changedFiles.length - 50} more file(s)_`);
      }
    }
  }

  return lines.join("\n");
}

async function run() {
  const filters = parseFilters(getInput("filters"));
  const skipPrMergeToMain = getBooleanInput("skip-pr-merge-to-main", { defaultValue: true });
  const targetBranches = parseTargetBranches(
    getInput("target-branches", { defaultValue: "main" })
  );
  const token = getInput("token");

  const eventName = process.env.GITHUB_EVENT_NAME || "";
  const repo = process.env.GITHUB_REPOSITORY || "";
  const sha = process.env.GITHUB_SHA || "";
  const apiUrl = process.env.GITHUB_API_URL || "https://api.github.com";

  let eventPayload = {};
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (eventPath && fs.existsSync(eventPath)) {
    eventPayload = JSON.parse(fs.readFileSync(eventPath, "utf8"));
  }

  const rawRef =
    eventPayload?.pull_request?.base?.ref ||
    process.env.GITHUB_REF_NAME ||
    (process.env.GITHUB_REF || "").replace(/^refs\/heads\//, "");
  const branch = rawRef || "main";

  // 1. Check whether post-merge PR push to target branch should be skipped
  if (skipPrMergeToMain) {
    const mergeCheck = await isPrMergeCommit({
      eventName,
      branch,
      targetBranches,
      eventPayload,
      repo,
      sha,
      token,
      apiUrl,
    });

    if (mergeCheck.isPrMerge) {
      const skippedJobs = Object.fromEntries(
        Object.keys(filters).map((key) => [key, false])
      );

      setOutput("should-run", "false");
      setOutput("jobs", JSON.stringify(skippedJobs));
      setOutput("matched-jobs", "[]");
      setOutput("skip-reason", mergeCheck.reason);

      console.log(`::notice title=Preflight::⏭️ Skipping CI — ${mergeCheck.reason}`);
      appendSummary(
        buildSummaryMarkdown({
          shouldRun: false,
          skipReason: mergeCheck.reason,
          eventName,
          branch,
          skipPrMergeToMain,
          jobs: skippedJobs,
          changedFiles: null,
        })
      );
      return;
    }
  }

  // 2. If no filters are configured, enable CI unconditionally
  const filterKeys = Object.keys(filters);
  if (filterKeys.length === 0) {
    setOutput("should-run", "true");
    setOutput("jobs", "{}");
    setOutput("matched-jobs", "[]");
    setOutput("skip-reason", "");

    console.log("::notice title=Preflight::✅ No path filters configured — running CI.");
    appendSummary(
      buildSummaryMarkdown({
        shouldRun: true,
        skipReason: "",
        eventName,
        branch,
        skipPrMergeToMain,
        jobs: {},
        changedFiles: null,
      })
    );
    return;
  }

  // 3. Evaluate changed files against job/subjob filters
  const changedFiles = await getChangedFiles({
    eventName,
    eventPayload,
    repo,
    sha,
    token,
    apiUrl,
  });

  // For events without a file diff (e.g. workflow_dispatch), run all configured jobs
  if (changedFiles === null) {
    const allEnabled = Object.fromEntries(filterKeys.map((key) => [key, true]));
    setOutput("should-run", "true");
    setOutput("jobs", JSON.stringify(allEnabled));
    setOutput("matched-jobs", JSON.stringify(filterKeys));
    setOutput("skip-reason", "");

    console.log(
      `::notice title=Preflight::✅ Event '${eventName || "manual"}' has no diff — running all ${filterKeys.length} job(s): ${filterKeys.join(", ")}`
    );
    appendSummary(
      buildSummaryMarkdown({
        shouldRun: true,
        skipReason: "",
        eventName,
        branch,
        skipPrMergeToMain,
        jobs: allEnabled,
        changedFiles: null,
      })
    );
    return;
  }

  const { jobs, matchedJobs } = evaluateFilters(filters, changedFiles);
  const shouldRun = matchedJobs.length > 0;
  const skipReason = shouldRun ? "" : "No changed files matched any job filter.";

  setOutput("should-run", shouldRun ? "true" : "false");
  setOutput("jobs", JSON.stringify(jobs));
  setOutput("matched-jobs", JSON.stringify(matchedJobs));
  setOutput("skip-reason", skipReason);

  if (shouldRun) {
    console.log(
      `::notice title=Preflight::✅ Running ${matchedJobs.length}/${filterKeys.length} job(s): ${matchedJobs.join(", ")}`
    );
  } else {
    console.log(`::notice title=Preflight::⏭️ Skipping CI — ${skipReason}`);
  }

  appendSummary(
    buildSummaryMarkdown({
      shouldRun,
      skipReason,
      eventName,
      branch,
      skipPrMergeToMain,
      jobs,
      changedFiles,
    })
  );
}

if (require.main === module) {
  run().catch((err) => {
    console.error(`::error title=Preflight::${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  branchMatches,
  buildSummaryMarkdown,
  evaluateFilters,
  getChangedFiles,
  globToRegex,
  isPrMergeCommit,
  parseFilters,
  parseTargetBranches,
  pathMatches,
  run,
};
