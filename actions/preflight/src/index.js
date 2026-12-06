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

function parseInlineArray(rawArray) {
  const inner = rawArray.slice(1, -1).trim();
  if (!inner) return [];
  return inner.split(",").map((item) => unquote(item)).filter(Boolean);
}

function parseOverrideValue(rawVal, jobKey) {
  if (rawVal === undefined || rawVal === null) return undefined;
  if (typeof rawVal === "boolean") return rawVal;

  const trimmed = unquote(String(rawVal)).toLowerCase();
  if (!trimmed || trimmed === "null" || trimmed === "undefined") {
    return undefined;
  }
  if (["true", "1", "yes"].includes(trimmed)) return true;
  if (["false", "0", "no"].includes(trimmed)) return false;

  throw new Error(`Invalid 'override' value for '${jobKey}': expected boolean, got '${rawVal}'`);
}

function parseJobsYaml(raw) {
  const lines = raw.split(/\r?\n/);
  const result = {};
  let currentJob = null;

  for (const rawLine of lines) {
    const cleaned = stripUnquotedComment(rawLine);
    const trimmed = cleaned.trim();
    if (!trimmed) continue;

    // Strip optional leading `- ` (supports both `CI.actionlint:` and `- CI.actionlint:`)
    const hasDash = trimmed.startsWith("- ");
    const body = hasDash ? trimmed.slice(2).trim() : trimmed;

    // Check if this is a `key: value` line (excluding quoted globs that happen to contain `:`)
    const isQuoted =
      (body.startsWith('"') && body.endsWith('"')) ||
      (body.startsWith("'") && body.endsWith("'"));
    const colonIdx = isQuoted ? -1 : body.indexOf(":");

    // Glob list item under current job (e.g. `- ".github/**"`)
    if (hasDash && colonIdx === -1) {
      if (currentJob === null) {
        throw new Error(`Filter item found before any job key near: ${rawLine}`);
      }
      const item = unquote(body);
      if (item) {
        result[currentJob].filters.push(item);
      }
      continue;
    }

    if (colonIdx === -1) {
      throw new Error(`Unsupported YAML syntax in jobs near: ${rawLine}`);
    }

    const key = unquote(body.slice(0, colonIdx));
    const rest = body.slice(colonIdx + 1).trim();

    if (!key) {
      throw new Error(`Empty key in jobs near: ${rawLine}`);
    }

    // Sub-property `filters:` on current job
    if (key === "filters") {
      if (currentJob === null) {
        throw new Error(`'filters' found before any job key near: ${rawLine}`);
      }
      if (!rest) {
        // Block list items follow on subsequent lines
      } else if (rest.startsWith("[") && rest.endsWith("]")) {
        result[currentJob].filters.push(...parseInlineArray(rest));
      } else {
        const single = unquote(rest);
        if (single) result[currentJob].filters.push(single);
      }
      continue;
    }

    // Sub-property `override:` on current job
    if (key === "override") {
      if (currentJob === null) {
        throw new Error(`'override' found before any job key near: ${rawLine}`);
      }
      result[currentJob].override = parseOverrideValue(rest, currentJob);
      continue;
    }

    // Otherwise, start a new job/subjob entry
    currentJob = key;
    result[currentJob] = {
      filters: [],
      override: undefined,
    };

    // Optional shorthand: `CI.actionlint: [".github/**"]`
    if (rest) {
      if (rest.startsWith("[") && rest.endsWith("]")) {
        result[currentJob].filters.push(...parseInlineArray(rest));
      } else {
        result[currentJob].filters.push(unquote(rest));
      }
    }
  }

  return result;
}

function parseJobsConfig(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) {
    return {};
  }

  if (trimmed.startsWith("{")) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`Input 'jobs' JSON is invalid: ${err.message}`);
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Input 'jobs' must be a JSON object mapping job keys to { filters, override }.");
    }

    const normalized = {};
    for (const [jobKey, spec] of Object.entries(parsed)) {
      if (Array.isArray(spec)) {
        normalized[jobKey] = {
          filters: spec.map((p) => String(p).trim()).filter(Boolean),
          override: undefined,
        };
      } else if (spec && typeof spec === "object") {
        const rawFilters = spec.filters === undefined ? [] : spec.filters;
        if (!Array.isArray(rawFilters)) {
          throw new Error(`'filters' for job '${jobKey}' must be an array of glob patterns.`);
        }
        normalized[jobKey] = {
          filters: rawFilters.map((p) => String(p).trim()).filter(Boolean),
          override: parseOverrideValue(spec.override, jobKey),
        };
      } else {
        throw new Error(`Configuration for job '${jobKey}' must be an object with 'filters' and/or 'override'.`);
      }
    }
    return normalized;
  }

  return parseJobsYaml(trimmed);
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

function evaluateJobs(jobConfigs, changedFiles) {
  const jobs = {};
  const matchedJobs = [];

  for (const [jobKey, config] of Object.entries(jobConfigs)) {
    let shouldRunJob;
    if (typeof config.override === "boolean") {
      shouldRunJob = config.override;
    } else if (Array.isArray(changedFiles)) {
      shouldRunJob = changedFiles.some((file) => pathMatches(file, config.filters));
    } else {
      shouldRunJob = true;
    }

    jobs[jobKey] = shouldRunJob;
    if (shouldRunJob) {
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
  skipPrMergeToTarget,
  jobConfigs,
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
    `| **Skip PR Merge to Target** | \`${skipPrMergeToTarget}\` |`,
  ];

  if (!shouldRun && skipReason) {
    lines.push(`| **Skip Reason** | ${skipReason} |`);
  }

  const jobEntries = Object.entries(jobs);
  if (jobEntries.length > 0) {
    lines.push("", "### Job / Subjob Control", "", "| Target | Run | Mode |", "|---|---|---|");
    for (const [jobKey, enabled] of jobEntries) {
      const ov = jobConfigs[jobKey]?.override;
      const mode = typeof ov === "boolean" ? `override (\`${ov}\`)` : "path filter";
      lines.push(`| \`${jobKey}\` | ${enabled ? "✅ true" : "⏭️ false"} | ${mode} |`);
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
  const jobConfigs = parseJobsConfig(getInput("jobs"));
  const skipPrMergeToTarget = getBooleanInput("skip-pr-merge-to-target", { defaultValue: true });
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
  if (skipPrMergeToTarget) {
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
      const jobs = {};
      const matchedJobs = [];
      for (const [key, cfg] of Object.entries(jobConfigs)) {
        const forced = cfg.override === true;
        jobs[key] = forced;
        if (forced) matchedJobs.push(key);
      }

      const shouldRun = matchedJobs.length > 0;
      const skipReason = shouldRun ? "" : mergeCheck.reason;

      setOutput("should-run", shouldRun ? "true" : "false");
      setOutput("jobs", JSON.stringify(jobs));
      setOutput("matched-jobs", JSON.stringify(matchedJobs));
      setOutput("skip-reason", skipReason);

      if (shouldRun) {
        console.log(
          `::notice title=Preflight::✅ Post-merge PR push detected, running ${matchedJobs.length} overridden job(s): ${matchedJobs.join(", ")}`
        );
      } else {
        console.log(`::notice title=Preflight::⏭️ Skipping CI — ${mergeCheck.reason}`);
      }

      appendSummary(
        buildSummaryMarkdown({
          shouldRun,
          skipReason,
          eventName,
          branch,
          skipPrMergeToTarget,
          jobConfigs,
          jobs,
          changedFiles: null,
        })
      );
      return;
    }
  }

  // 2. If no jobs are configured, enable CI unconditionally
  const jobKeys = Object.keys(jobConfigs);
  if (jobKeys.length === 0) {
    setOutput("should-run", "true");
    setOutput("jobs", "{}");
    setOutput("matched-jobs", "[]");
    setOutput("skip-reason", "");

    console.log("::notice title=Preflight::✅ No job filters configured — running CI.");
    appendSummary(
      buildSummaryMarkdown({
        shouldRun: true,
        skipReason: "",
        eventName,
        branch,
        skipPrMergeToTarget,
        jobConfigs: {},
        jobs: {},
        changedFiles: null,
      })
    );
    return;
  }

  // 3. Only fetch changed files if at least one job does NOT have an explicit boolean override
  const needsDiff = Object.values(jobConfigs).some((cfg) => typeof cfg.override !== "boolean");
  const changedFiles = needsDiff
    ? await getChangedFiles({
      eventName,
      eventPayload,
      repo,
      sha,
      token,
      apiUrl,
    })
    : null;

  const { jobs, matchedJobs } = evaluateJobs(jobConfigs, changedFiles);
  const shouldRun = matchedJobs.length > 0;
  const skipReason = shouldRun
    ? ""
    : changedFiles === null
      ? "All configured jobs were disabled via override."
      : "No changed files matched any job filter.";

  setOutput("should-run", shouldRun ? "true" : "false");
  setOutput("jobs", JSON.stringify(jobs));
  setOutput("matched-jobs", JSON.stringify(matchedJobs));
  setOutput("skip-reason", skipReason);

  if (shouldRun) {
    console.log(
      `::notice title=Preflight::✅ Running ${matchedJobs.length}/${jobKeys.length} job(s): ${matchedJobs.join(", ")}`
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
      skipPrMergeToTarget,
      jobConfigs,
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
  evaluateJobs,
  getChangedFiles,
  globToRegex,
  isPrMergeCommit,
  parseJobsConfig,
  parseTargetBranches,
  pathMatches,
  run,
};
