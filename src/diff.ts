import { analyzeManifest } from './analyzer.js';
import { DEFAULT_MODEL_ID } from './pricing.js';
import { estimateToolTokens } from './tokenizer.js';
import type { DiffReport, Finding, McpManifest, ToolDiffEntry } from './types.js';

export interface DiffOptions {
  model?: string;
  failOnRegression?: number;
  sessionTurns?: number;
  monthlySessions?: number;
}

function toolKey(server: string, name: string): string {
  return `${server}/${name}`;
}

function findingKey(f: Finding): string {
  return `${f.rule}|${f.severity}|${f.server}|${f.tool ?? ''}`;
}

function formatSigned(n: number): string {
  if (n > 0) return `+${n.toLocaleString()}`;
  return n.toLocaleString();
}

function formatSignedUsd(n: number): string {
  const fixed = Math.abs(n).toFixed(2);
  if (n > 0) return `+$${fixed}`;
  if (n < 0) return `-$${fixed}`;
  return '$0.00';
}

/**
 * Computes a complete before/after diff between two MCP manifests, including
 * per-tool token deltas, new/resolved anti-pattern findings, monthly cost delta,
 * and optional regression gate evaluation.
 */
export function diffManifests(
  before: McpManifest,
  after: McpManifest,
  options?: DiffOptions,
): DiffReport {
  const model = options?.model ?? DEFAULT_MODEL_ID;
  const beforeReport = analyzeManifest(before, {
    model,
    sessionTurns: options?.sessionTurns,
    monthlySessions: options?.monthlySessions,
  });
  const afterReport = analyzeManifest(after, {
    model,
    sessionTurns: options?.sessionTurns,
    monthlySessions: options?.monthlySessions,
  });

  const beforeMap = new Map<string, { server: string; name: string; tokens: number; raw: string }>();
  const afterMap = new Map<string, { server: string; name: string; tokens: number; raw: string }>();

  for (const s of before.servers) {
    for (const t of s.tools) {
      beforeMap.set(toolKey(s.server, t.name), {
        server: s.server,
        name: t.name,
        tokens: estimateToolTokens(t).total,
        raw: JSON.stringify(t),
      });
    }
  }

  for (const s of after.servers) {
    for (const t of s.tools) {
      afterMap.set(toolKey(s.server, t.name), {
        server: s.server,
        name: t.name,
        tokens: estimateToolTokens(t).total,
        raw: JSON.stringify(t),
      });
    }
  }

  const added: ToolDiffEntry[] = [];
  const removed: ToolDiffEntry[] = [];
  const changed: ToolDiffEntry[] = [];
  let unchangedCount = 0;

  for (const [key, b] of beforeMap.entries()) {
    const a = afterMap.get(key);
    if (!a) {
      removed.push({
        server: b.server,
        tool: b.name,
        status: 'removed',
        beforeTokens: b.tokens,
        afterTokens: 0,
        deltaTokens: -b.tokens,
      });
    } else if (a.raw !== b.raw || a.tokens !== b.tokens) {
      changed.push({
        server: b.server,
        tool: b.name,
        status: 'changed',
        beforeTokens: b.tokens,
        afterTokens: a.tokens,
        deltaTokens: a.tokens - b.tokens,
      });
    } else {
      unchangedCount += 1;
    }
  }

  for (const [key, a] of afterMap.entries()) {
    if (!beforeMap.has(key)) {
      added.push({
        server: a.server,
        tool: a.name,
        status: 'added',
        beforeTokens: 0,
        afterTokens: a.tokens,
        deltaTokens: a.tokens,
      });
    }
  }

  added.sort((x, y) => y.deltaTokens - x.deltaTokens);
  removed.sort((x, y) => x.deltaTokens - y.deltaTokens);
  changed.sort((x, y) => Math.abs(y.deltaTokens) - Math.abs(x.deltaTokens));

  const beforeFindings = new Map<string, Finding>();
  const afterFindings = new Map<string, Finding>();
  for (const f of beforeReport.findings) beforeFindings.set(findingKey(f), f);
  for (const f of afterReport.findings) afterFindings.set(findingKey(f), f);

  const newFindings: Finding[] = [];
  const resolvedFindings: Finding[] = [];
  for (const [k, f] of afterFindings.entries()) {
    if (!beforeFindings.has(k)) newFindings.push(f);
  }
  for (const [k, f] of beforeFindings.entries()) {
    if (!afterFindings.has(k)) resolvedFindings.push(f);
  }

  const deltaTokens = afterReport.totalTokens - beforeReport.totalTokens;
  const deltaPercent =
    beforeReport.totalTokens > 0
      ? Number(((deltaTokens / beforeReport.totalTokens) * 100).toFixed(1))
      : afterReport.totalTokens > 0
        ? 100
        : 0;

  const monthlyUncachedDelta = Number(
    (afterReport.cost.monthlyUncachedUsd - beforeReport.cost.monthlyUncachedUsd).toFixed(2),
  );
  const monthlyCachedDelta = Number(
    (afterReport.cost.monthlyCachedUsd - beforeReport.cost.monthlyCachedUsd).toFixed(2),
  );

  const failOnRegression = options?.failOnRegression;
  const regressionFailed =
    failOnRegression !== undefined && deltaTokens > failOnRegression;

  return {
    model: afterReport.cost.model.id,
    modelLabel: afterReport.cost.model.label,
    before: {
      servers: beforeReport.totalServers,
      tools: beforeReport.totalTools,
      tokens: beforeReport.totalTokens,
      grade: beforeReport.grade,
      monthlyUncachedUsd: beforeReport.cost.monthlyUncachedUsd,
      monthlyCachedUsd: beforeReport.cost.monthlyCachedUsd,
    },
    after: {
      servers: afterReport.totalServers,
      tools: afterReport.totalTools,
      tokens: afterReport.totalTokens,
      grade: afterReport.grade,
      monthlyUncachedUsd: afterReport.cost.monthlyUncachedUsd,
      monthlyCachedUsd: afterReport.cost.monthlyCachedUsd,
    },
    deltaTokens,
    deltaPercent,
    monthlyUncachedDelta,
    monthlyCachedDelta,
    added,
    removed,
    changed,
    unchangedCount,
    newFindings,
    resolvedFindings,
    failOnRegression,
    regressionFailed,
  };
}

export function renderDiffTerminal(report: DiffReport): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(`mcp-diet diff  |  Model: ${report.modelLabel}`);
  lines.push('='.repeat(72));
  lines.push(
    `Tokens/turn: ${report.before.tokens.toLocaleString()} -> ${report.after.tokens.toLocaleString()} (${formatSigned(report.deltaTokens)} tok, ${report.deltaPercent > 0 ? '+' : ''}${report.deltaPercent}%)`,
  );
  lines.push(
    `Grade: ${report.before.grade} -> ${report.after.grade}  |  Tools: ${report.before.tools} -> ${report.after.tools}  |  Unchanged: ${report.unchangedCount}`,
  );
  lines.push(
    `Monthly cost delta: ${formatSignedUsd(report.monthlyUncachedDelta)} uncached  |  ${formatSignedUsd(report.monthlyCachedDelta)} cached`,
  );

  if (report.failOnRegression !== undefined) {
    const status = report.regressionFailed ? 'FAIL' : 'PASS';
    lines.push(
      `Regression gate: ${status} (delta ${formatSigned(report.deltaTokens)} / max +${report.failOnRegression} tok)`,
    );
  }

  const allChanges = [...report.added, ...report.removed, ...report.changed];
  if (allChanges.length > 0) {
    lines.push('');
    lines.push(`Tool changes (+${report.added.length} added, -${report.removed.length} removed, ~${report.changed.length} changed):`);
    for (const entry of allChanges.slice(0, 20)) {
      const marker = entry.status === 'added' ? '+' : entry.status === 'removed' ? '-' : '~';
      lines.push(
        `  [${marker}] ${entry.server}/${entry.tool}: ${entry.beforeTokens} -> ${entry.afterTokens} tok (${formatSigned(entry.deltaTokens)})`,
      );
    }
    if (allChanges.length > 20) {
      lines.push(`  ... and ${allChanges.length - 20} more change(s).`);
    }
  } else {
    lines.push('');
    lines.push('No tool differences detected.');
  }

  if (report.newFindings.length > 0 || report.resolvedFindings.length > 0) {
    lines.push('');
    lines.push(
      `Findings delta: +${report.newFindings.length} new, -${report.resolvedFindings.length} resolved`,
    );
    for (const f of report.newFindings.slice(0, 6)) {
      lines.push(`  [NEW] ${f.rule} (${f.tool ? `${f.server}/${f.tool}` : f.server})`);
    }
    for (const f of report.resolvedFindings.slice(0, 6)) {
      lines.push(`  [RESOLVED] ${f.rule} (${f.tool ? `${f.server}/${f.tool}` : f.server})`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function renderDiffMarkdown(report: DiffReport): string {
  const statusBadge = report.regressionFailed
    ? '**FAIL** (regression exceeded)'
    : report.deltaTokens <= 0
      ? '**PASS** (reduced or unchanged)'
      : '**PASS** (within budget)';

  const lines: string[] = [
    '## mcp-diet Manifest Diff',
    '',
    `| Metric | Before | After | Delta |`,
    `| --- | ---: | ---: | ---: |`,
    `| Tokens / turn | ${report.before.tokens.toLocaleString()} | ${report.after.tokens.toLocaleString()} | ${formatSigned(report.deltaTokens)} (${report.deltaPercent > 0 ? '+' : ''}${report.deltaPercent}%) |`,
    `| Diet Grade | ${report.before.grade} | ${report.after.grade} | — |`,
    `| Tools | ${report.before.tools} | ${report.after.tools} | ${formatSigned(report.after.tools - report.before.tools)} |`,
    `| Monthly Cost (Uncached) | $${report.before.monthlyUncachedUsd.toFixed(2)} | $${report.after.monthlyUncachedUsd.toFixed(2)} | ${formatSignedUsd(report.monthlyUncachedDelta)} |`,
    `| Monthly Cost (Cached) | $${report.before.monthlyCachedUsd.toFixed(2)} | $${report.after.monthlyCachedUsd.toFixed(2)} | ${formatSignedUsd(report.monthlyCachedDelta)} |`,
    '',
    `**Model:** ${report.modelLabel} · **Status:** ${statusBadge}`,
  ];

  if (report.failOnRegression !== undefined) {
    lines.push(`**Regression Gate:** \`--fail-on-regression ${report.failOnRegression}\` (net ${formatSigned(report.deltaTokens)} tok)`);
  }

  const allChanges = [...report.added, ...report.removed, ...report.changed];
  if (allChanges.length > 0) {
    lines.push('');
    lines.push('### Tool Changes');
    lines.push('');
    lines.push('| Status | Tool | Before | After | Delta |');
    lines.push('| :---: | --- | ---: | ---: | ---: |');
    for (const entry of allChanges) {
      lines.push(
        `| \`${entry.status}\` | \`${entry.server}/${entry.tool}\` | ${entry.beforeTokens} | ${entry.afterTokens} | ${formatSigned(entry.deltaTokens)} |`,
      );
    }
  }

  if (report.newFindings.length > 0 || report.resolvedFindings.length > 0) {
    lines.push('');
    lines.push(`### Anti-Pattern Findings (+${report.newFindings.length} new / -${report.resolvedFindings.length} resolved)`);
    lines.push('');
    for (const f of report.newFindings) {
      lines.push(`- **New** \`${f.rule}\` (${f.tool ? `\`${f.server}/${f.tool}\`` : `\`${f.server}\``}): ${f.message}`);
    }
    for (const f of report.resolvedFindings) {
      lines.push(`- **Resolved** \`${f.rule}\` (${f.tool ? `\`${f.server}/${f.tool}\`` : `\`${f.server}\``})`);
    }
  }

  lines.push('');
  return lines.join('\n');
}
