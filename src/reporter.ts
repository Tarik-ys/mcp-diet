import type { AuditReport, DiscoveredConfig, SlimResult } from './types.js';

function padRight(text: string, width: number): string {
  if (text.length >= width) return text.slice(0, width);
  return text + ' '.repeat(width - text.length);
}

function padLeft(text: string, width: number): string {
  if (text.length >= width) return text;
  return ' '.repeat(width - text.length) + text;
}

function asciiBar(value: number, max: number, width = 24): string {
  if (max <= 0) return ' '.repeat(width);
  const filled = Math.max(0, Math.min(width, Math.round((value / max) * width)));
  return '#'.repeat(filled) + '-'.repeat(width - filled);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderTerminalReport(report: AuditReport): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(`mcp-diet audit  |  Grade: ${report.grade}  |  Model: ${report.cost.model.label}`);
  lines.push('='.repeat(72));
  lines.push(
    `Servers: ${report.totalServers}  |  Tools: ${report.totalTools}  |  Total: ${report.totalTokens.toLocaleString()} tok/turn (${report.contextPercent}% of ${Math.round(report.cost.model.contextWindow / 1000)}k ctx)`,
  );
  lines.push(
    `Breakdown: descriptions ${report.descriptionTokens.toLocaleString()} tok  |  schemas ${report.schemaTokens.toLocaleString()} tok`,
  );
  lines.push(
    `Est. cost (${report.cost.sessionTurns} turns x ${report.cost.monthlySessions}/mo): $${report.cost.monthlyUncachedUsd.toFixed(2)} uncached  |  $${report.cost.monthlyCachedUsd.toFixed(2)} cached`,
  );
  lines.push(
    `CLI wrapper est.: ${report.cliSavingsEstimate.estimatedTokensMin.toLocaleString()}-${report.cliSavingsEstimate.estimatedTokensMax.toLocaleString()} tok (${report.cliSavingsEstimate.percentSavedMin}-${report.cliSavingsEstimate.percentSavedMax}% saved, 10-25x)`,
  );

  if (report.overlap && report.overlap.overlapCount > 0) {
    lines.push(
      `Capability overlap: ${report.overlap.overlapCount} pair(s) across ${report.overlap.overlappingServerPairs.join(', ')} (~${report.overlap.estimatedReclaimableTokens.toLocaleString()} tok reclaimable)`,
    );
  }

  if (report.maxTokens !== undefined) {
    const status = report.totalTokens <= report.maxTokens ? 'PASS' : 'FAIL';
    lines.push(`Budget gate: ${status} (${report.totalTokens.toLocaleString()} / ${report.maxTokens.toLocaleString()} max tokens)`);
  }

  lines.push('');
  lines.push('Servers:');
  const maxServerTokens = Math.max(1, ...report.servers.map((s) => s.totalTokens));
  for (const s of report.servers) {
    lines.push(
      `  ${padRight(s.server, 18)} ${padLeft(String(s.toolCount), 3)} tools  ${padLeft(s.totalTokens.toLocaleString(), 7)} tok  [${asciiBar(s.totalTokens, maxServerTokens, 18)}]  ${s.grade}`,
    );
  }

  const topTools = report.servers
    .flatMap((s) => s.tools)
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 8);

  if (topTools.length > 0) {
    lines.push('');
    lines.push('Heaviest tools:');
    const maxToolTokens = Math.max(1, topTools[0]!.tokens);
    for (const t of topTools) {
      lines.push(
        `  ${padRight(`${t.server}/${t.name}`, 34)} ${padLeft(t.tokens.toLocaleString(), 6)} tok  [${asciiBar(t.tokens, maxToolTokens, 14)}]`,
      );
    }
  }

  if (report.findings.length > 0) {
    lines.push('');
    const errCount = report.findings.filter((f) => f.severity === 'error').length;
    const warnCount = report.findings.filter((f) => f.severity === 'warning').length;
    const infoCount = report.findings.filter((f) => f.severity === 'info').length;
    lines.push(`Findings (${errCount} error, ${warnCount} warning, ${infoCount} info):`);
    for (const f of report.findings.slice(0, 12)) {
      const target = f.tool ? `${f.server}/${f.tool}` : f.server;
      lines.push(`  [${f.severity.toUpperCase()}] ${f.rule} (${target}): ${f.message}`);
    }
    if (report.findings.length > 12) {
      lines.push(`  ... and ${report.findings.length - 12} more finding(s). Use --json for full output.`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function renderJsonReport(report: AuditReport): string {
  return JSON.stringify(report, null, 2);
}

export function renderSlimSummary(result: SlimResult, dryRun: boolean): string {
  const mode = dryRun ? ' (dry-run)' : '';
  const lines = [
    '',
    `mcp-diet slim${mode}`,
    '='.repeat(48),
    `Before:  ${result.beforeTokens.toLocaleString()} tokens`,
    `After:   ${result.afterTokens.toLocaleString()} tokens`,
    `Saved:   ${result.savedTokens.toLocaleString()} tokens (${result.percentSaved}%)`,
    `Changes: ${result.changes.length}`,
  ];
  if (result.changes.length > 0) {
    lines.push('');
    const top = [...result.changes].sort((a, b) => b.savedTokens - a.savedTokens).slice(0, 8);
    for (const c of top) {
      lines.push(`  - ${c.server}/${c.tool} (${c.field}): -${c.savedTokens} tok`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

export function renderDiscoveryReport(configs: DiscoveredConfig[]): string {
  if (configs.length === 0) {
    return 'No MCP configuration files discovered in standard IDE locations.\n';
  }
  const lines = ['', `Discovered ${configs.length} MCP config file(s) (secrets redacted):`, ''];
  for (const cfg of configs) {
    lines.push(`  ${cfg.ide}: ${cfg.path}`);
    for (const s of cfg.servers) {
      const transport = s.command ? `${s.command} ${(s.args ?? []).join(' ')}`.trim() : (s.url ?? 'unknown');
      lines.push(`    - ${s.name}: ${transport}`);
      if (s.env && Object.keys(s.env).length > 0) {
        const envPairs = Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join(', ');
        lines.push(`      env: ${envPairs}`);
      }
    }
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * Generates a self-contained offline flat-dark HTML report matching Tarik-ys
 * monochrome palette (#09090b / #111114 / #27272a / #f4f4f5).
 */
export function renderHtmlReport(report: AuditReport): string {
  const maxServerTokens = Math.max(1, ...report.servers.map((s) => s.totalTokens));
  const serverRows = report.servers
    .map((s) => {
      const pct = Math.round((s.totalTokens / maxServerTokens) * 100);
      return `<tr>
        <td>${escapeHtml(s.server)}</td>
        <td class="num">${s.toolCount}</td>
        <td class="num">${s.totalTokens.toLocaleString()}</td>
        <td><div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div></td>
        <td class="grade">${escapeHtml(s.grade)}</td>
      </tr>`;
    })
    .join('\n');

  const findingRows = report.findings
    .slice(0, 40)
    .map((f) => {
      const target = f.tool ? `${f.server}/${f.tool}` : f.server;
      return `<tr>
        <td><span class="badge badge-${escapeHtml(f.severity)}">${escapeHtml(f.severity.toUpperCase())}</span></td>
        <td class="mono">${escapeHtml(f.rule)}</td>
        <td class="mono">${escapeHtml(target)}</td>
        <td>${escapeHtml(f.message)}</td>
      </tr>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>mcp-diet Audit Report</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: #09090b; color: #f4f4f5; line-height: 1.5; }
  .wrap { max-width: 980px; margin: 0 auto; padding: 32px 20px 64px; }
  header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #27272a; padding-bottom: 16px; margin-bottom: 24px; }
  h1 { font-size: 20px; margin: 0; letter-spacing: -0.02em; }
  .meta { color: #a1a1aa; font-size: 13px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 28px; }
  .card { background: #111114; border: 1px solid #27272a; border-radius: 8px; padding: 14px 16px; }
  .label { color: #a1a1aa; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; }
  .val { font-size: 24px; font-weight: 600; margin-top: 4px; font-variant-numeric: tabular-nums; }
  h2 { font-size: 15px; margin: 28px 0 10px; color: #e4e4e7; }
  table { width: 100%; border-collapse: collapse; background: #111114; border: 1px solid #27272a; border-radius: 8px; overflow: hidden; font-size: 13px; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #27272a; }
  th { color: #a1a1aa; font-weight: 500; font-size: 12px; }
  tr:last-child td { border-bottom: none; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  .bar-track { width: 140px; height: 8px; background: #27272a; border-radius: 4px; overflow: hidden; }
  .bar-fill { height: 100%; background: #f4f4f5; }
  .grade { font-weight: 700; text-align: center; }
  .badge { display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 11px; font-weight: 600; border: 1px solid #27272a; }
  .badge-error { color: #f87171; border-color: #7f1d1d; background: #1c1012; }
  .badge-warning { color: #fbbf24; border-color: #78350f; background: #1c1710; }
  .badge-info { color: #a1a1aa; border-color: #27272a; background: #18181b; }
  footer { margin-top: 32px; color: #71717a; font-size: 12px; border-top: 1px solid #27272a; padding-top: 12px; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>mcp-diet Audit Report</h1>
    <div class="meta">${escapeHtml(report.cost.model.label)} &middot; ${escapeHtml(report.generatedAt)}</div>
  </header>
  <div class="grid">
    <div class="card"><div class="label">Diet Grade</div><div class="val">${escapeHtml(report.grade)}</div></div>
    <div class="card"><div class="label">Total Tokens / Turn</div><div class="val">${report.totalTokens.toLocaleString()}</div></div>
    <div class="card"><div class="label">Context Window Tax</div><div class="val">${report.contextPercent}%</div></div>
    <div class="card"><div class="label">Monthly Est. (Cached)</div><div class="val">$${report.cost.monthlyCachedUsd.toFixed(2)}</div></div>
  </div>
  <h2>Servers (${report.totalServers})</h2>
  <table>
    <thead><tr><th>Server</th><th class="num">Tools</th><th class="num">Tokens</th><th>Relative Weight</th><th>Grade</th></tr></thead>
    <tbody>${serverRows}</tbody>
  </table>
  <h2>Findings (${report.findings.length})</h2>
  <table>
    <thead><tr><th>Severity</th><th>Rule</th><th>Target</th><th>Message</th></tr></thead>
    <tbody>${findingRows || '<tr><td colspan="4">No anti-patterns detected.</td></tr>'}</tbody>
  </table>
  <footer>Generated offline by mcp-diet &middot; Zero runtime dependencies &middot; Zero telemetry</footer>
</div>
</body>
</html>
`;
}
