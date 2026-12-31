import { estimateToolTokens } from './tokenizer.js';
import type { McpManifest, McpTool, OverlapPair, OverlapReport } from './types.js';

export const DEFAULT_OVERLAP_THRESHOLD = 0.4;

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'to', 'of', 'in', 'on', 'at', 'by', 'with',
  'from', 'into', 'this', 'that', 'these', 'those', 'is', 'are', 'be', 'been', 'being',
  'as', 'it', 'its', 'you', 'your', 'user', 'agent', 'tool', 'allows', 'allow', 'use',
  'using', 'used', 'can', 'will', 'would', 'should', 'must', 'may', 'might', 'when',
  'where', 'which', 'who', 'what', 'how', 'all', 'any', 'both', 'each', 'more', 'most',
  'other', 'some', 'such', 'no', 'nor', 'not', 'only', 'own', 'same', 'so', 'than',
  'too', 'very', 'also', 'please', 'make', 'sure', 'note', 'example', 'documentation',
  'api', 'mcp', 'server', 'json', 'object', 'string', 'number', 'boolean', 'optional',
  'required', 'return', 'returns', 'returned', 'new', 'given', 'specified', 'specific',
]);

/**
 * Normalizes a tool's name and description into a set of meaningful
 * verb/noun capability tokens (lowercase, split on punctuation/camelCase,
 * stop-words removed, lightweight singularization).
 */
export function extractCapabilityTokens(tool: McpTool): Set<string> {
  const splitCamel = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  const raw = `${splitCamel(tool.name)} ${tool.description ? splitCamel(tool.description) : ''}`;

  const cleaned = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

  const tokens = new Set<string>();
  for (const part of cleaned.split(/\s+/)) {
    if (part.length < 3) continue;
    if (STOP_WORDS.has(part)) continue;
    // Lightweight stemming for common English verb/noun suffixes
    let norm = part;
    if (norm.length > 4 && norm.endsWith('ies')) {
      norm = norm.slice(0, -3) + 'y';
    } else if (norm.length > 4 && norm.endsWith('ing')) {
      norm = norm.slice(0, -3);
    } else if (norm.length > 4 && /(ches|shes|xes|zes|sses)$/.test(norm)) {
      norm = norm.slice(0, -2);
    } else if (norm.length > 3 && norm.endsWith('s') && !norm.endsWith('ss')) {
      norm = norm.slice(0, -1);
    }
    if (norm.length < 3 || STOP_WORDS.has(norm)) continue;
    tokens.add(norm);
  }
  return tokens;
}

/**
 * Computes Jaccard similarity (|A ∩ B| / |A ∪ B|) and shared tokens.
 */
export function computeJaccardSimilarity(
  a: Set<string>,
  b: Set<string>,
): { score: number; shared: string[] } {
  if (a.size === 0 || b.size === 0) {
    return { score: 0, shared: [] };
  }
  const shared: string[] = [];
  for (const tok of a) {
    if (b.has(tok)) shared.push(tok);
  }
  shared.sort();
  const unionSize = a.size + b.size - shared.length;
  const score = unionSize > 0 ? Number((shared.length / unionSize).toFixed(3)) : 0;
  return { score, shared };
}

/**
 * Detects overlapping tool capabilities across distinct MCP servers.
 */
export function detectOverlap(
  manifest: McpManifest,
  options?: { threshold?: number },
): OverlapReport {
  const threshold = options?.threshold ?? DEFAULT_OVERLAP_THRESHOLD;
  if (Number.isNaN(threshold) || threshold < 0 || threshold > 1) {
    throw new Error('--threshold must be a number between 0 and 1.');
  }

  interface IndexedTool {
    server: string;
    name: string;
    tokens: number;
    capabilities: Set<string>;
  }

  const indexed: IndexedTool[] = [];
  for (const serverEntry of manifest.servers) {
    for (const tool of serverEntry.tools) {
      indexed.push({
        server: serverEntry.server,
        name: tool.name,
        tokens: estimateToolTokens(tool).total,
        capabilities: extractCapabilityTokens(tool),
      });
    }
  }

  const pairs: OverlapPair[] = [];
  const redundantToolCost = new Map<string, number>();

  for (let i = 0; i < indexed.length; i++) {
    const left = indexed[i]!;
    for (let j = i + 1; j < indexed.length; j++) {
      const right = indexed[j]!;
      // Only compare tools across distinct MCP servers
      if (left.server === right.server) continue;

      const { score, shared } = computeJaccardSimilarity(left.capabilities, right.capabilities);
      if (score >= threshold && shared.length > 0) {
        const reclaimable = Math.min(left.tokens, right.tokens);
        pairs.push({
          similarity: score,
          sharedTokens: shared,
          reclaimableTokens: reclaimable,
          a: { server: left.server, tool: left.name, tokens: left.tokens },
          b: { server: right.server, tool: right.name, tokens: right.tokens },
        });

        // Track the smaller duplicate tool once per key to avoid double-counting reclaimable savings
        const victim = left.tokens <= right.tokens ? left : right;
        const victimKey = `${victim.server}/${victim.name}`;
        if (!redundantToolCost.has(victimKey)) {
          redundantToolCost.set(victimKey, victim.tokens);
        }
      }
    }
  }

  pairs.sort((x, y) => y.similarity - x.similarity || y.reclaimableTokens - x.reclaimableTokens);

  let estimatedReclaimableTokens = 0;
  for (const tok of redundantToolCost.values()) {
    estimatedReclaimableTokens += tok;
  }

  const serverPairs = new Set<string>();
  for (const p of pairs) {
    const key = [p.a.server, p.b.server].sort().join(' <-> ');
    serverPairs.add(key);
  }

  return {
    threshold,
    totalServers: manifest.servers.length,
    totalToolsCompared: indexed.length,
    overlapCount: pairs.length,
    estimatedReclaimableTokens,
    overlappingServerPairs: [...serverPairs].sort(),
    pairs,
  };
}

export function renderOverlapTerminal(report: OverlapReport): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(`mcp-diet overlap  |  Threshold: ${report.threshold.toFixed(2)}`);
  lines.push('='.repeat(72));
  lines.push(
    `Servers: ${report.totalServers}  |  Tools: ${report.totalToolsCompared}  |  Overlapping pairs: ${report.overlapCount}  |  Est. reclaimable: ${report.estimatedReclaimableTokens.toLocaleString()} tok/turn`,
  );

  if (report.pairs.length === 0) {
    lines.push('');
    lines.push(`No cross-server capability overlaps detected at threshold >= ${report.threshold.toFixed(2)}.`);
    lines.push('');
    return lines.join('\n');
  }

  lines.push('');
  lines.push('Overlapping pairs:');
  for (const p of report.pairs) {
    const pct = Math.round(p.similarity * 100);
    lines.push(
      `  [${pct}%] ${p.a.server}/${p.a.tool} (${p.a.tokens} tok) <-> ${p.b.server}/${p.b.tool} (${p.b.tokens} tok)  [save ~${p.reclaimableTokens} tok]`,
    );
    lines.push(`        shared: ${p.sharedTokens.slice(0, 10).join(', ')}`);
  }

  lines.push('');
  return lines.join('\n');
}
