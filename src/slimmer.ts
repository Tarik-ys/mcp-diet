import { estimateTextTokens, estimateToolTokens } from './tokenizer.js';
import type { JsonSchema, McpManifest, McpTool, SlimChange, SlimResult } from './types.js';

const BOILERPLATE_PREFIXES = [
  /^this tool allows (you|the user|the agent) to\s+/i,
  /^use this tool to\s+/i,
  /^this endpoint\s+/i,
  /^call this (tool|function) when you (want|need) to\s+/i,
  /^helper (tool|function) (that|to)\s+/i,
  /^please note that\s+/i,
  /^note:\s+/i,
];

const EXAMPLE_SECTION_RE =
  /(?:\n+|\s+)(?:examples?|sample usage|for example|e\.g\.|usage notes?|remarks?|see also|documentation|more info|important notes?)\s*:[\s\S]*$/i;

const CODE_FENCE_RE = /```[\s\S]*?```/g;
const MARKDOWN_LINK_RE = /\[([^\]]+)\]\(https?:\/\/[^)]+\)/g;
const BARE_URL_RE = /\s*https?:\/\/\S+/g;
const REDUNDANT_PHRASES_RE =
  /\b(please\s+|simply\s+|easily\s+|currently\s+|in order to\s+|make sure to\s+|be sure to\s+|if applicable,?\s*)/gi;

/**
 * Deterministically and idempotently compacts a prose description while keeping
 * its core technical meaning intact.
 */
export function slimDescription(input: string, maxChars = 160): string {
  if (!input) return '';

  let text = input
    // Strip code blocks
    .replace(CODE_FENCE_RE, ' ')
    // Remove trailing "Example: ..." / "Note: ..." / "See also: ..." sections
    .replace(EXAMPLE_SECTION_RE, '')
    // Convert markdown links `[label](url)` -> `label`
    .replace(MARKDOWN_LINK_RE, '$1')
    // Strip bare URLs
    .replace(BARE_URL_RE, '')
    // Normalize whitespace & newlines
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Strip common verbose opener phrases
  for (const prefix of BOILERPLATE_PREFIXES) {
    text = text.replace(prefix, '');
  }

  // Strip filler adverbs/phrases
  text = text
    .replace(REDUNDANT_PHRASES_RE, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();

  // Clean trailing dangling punctuation left after stripping
  text = text.replace(/[:;,\-]+$/, '').trim();

  if (text.length > maxChars) {
    // Prefer cutting at a sentence boundary
    const firstSentenceMatch = text.match(/^([^.!?]+[.!?])/);
    if (firstSentenceMatch && firstSentenceMatch[1] && firstSentenceMatch[1].length >= 24 && firstSentenceMatch[1].length <= maxChars) {
      text = firstSentenceMatch[1].trim();
    } else {
      const cut = text.slice(0, maxChars - 1);
      const lastSpace = cut.lastIndexOf(' ');
      text = (lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[.,;:!\-]+$/, '').trim() + '.';
    }
  }

  // Capitalize start-of-string and sentence starts consistently for readability & idempotency
  if (text.length > 0) {
    text = text
      .replace(/^[a-z]/, (c) => c.toUpperCase())
      .replace(/([.!?]\s+)([a-z])/g, (_, sep: string, c: string) => `${sep}${c.toUpperCase()}`);
  }

  return text;
}

function slimSchemaNode(
  schema: JsonSchema,
  ctx: { server: string; tool: string; path: string; changes: SlimChange[] },
): JsonSchema {
  const cloned: JsonSchema = {};

  for (const [key, value] of Object.entries(schema)) {
    // Drop non-semantic documentation bloat fields
    if (key === 'examples' || key === '$comment') {
      const before = estimateTextTokens(JSON.stringify(value));
      if (before > 0) {
        ctx.changes.push({
          server: ctx.server,
          tool: ctx.tool,
          field: `${ctx.path}.${key}`,
          beforeTokens: before,
          afterTokens: 0,
          savedTokens: before,
        });
      }
      continue;
    }

    if (key === 'title' && typeof value === 'string' && ctx.path !== 'inputSchema') {
      // Property-level titles almost always duplicate the property key name
      const before = estimateTextTokens(value);
      if (before > 0) {
        ctx.changes.push({
          server: ctx.server,
          tool: ctx.tool,
          field: `${ctx.path}.title`,
          beforeTokens: before,
          afterTokens: 0,
          savedTokens: before,
        });
      }
      continue;
    }

    if (key === 'description' && typeof value === 'string') {
      const before = estimateTextTokens(value);
      const slimmed = slimDescription(value, 110);
      const after = estimateTextTokens(slimmed);
      if (slimmed !== value && after < before) {
        ctx.changes.push({
          server: ctx.server,
          tool: ctx.tool,
          field: `${ctx.path}.description`,
          beforeTokens: before,
          afterTokens: after,
          savedTokens: before - after,
        });
        cloned[key] = slimmed;
      } else {
        cloned[key] = value;
      }
      continue;
    }

    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      const nextProps: Record<string, JsonSchema> = {};
      for (const [propName, propSchema] of Object.entries(value as Record<string, unknown>)) {
        if (propSchema && typeof propSchema === 'object' && !Array.isArray(propSchema)) {
          nextProps[propName] = slimSchemaNode(propSchema as JsonSchema, {
            ...ctx,
            path: `${ctx.path}.${propName}`,
          });
        } else {
          nextProps[propName] = propSchema as JsonSchema;
        }
      }
      cloned.properties = nextProps;
      continue;
    }

    if (key === 'items' && value && typeof value === 'object') {
      if (Array.isArray(value)) {
        cloned.items = value.map((item, idx) =>
          item && typeof item === 'object'
            ? slimSchemaNode(item as JsonSchema, { ...ctx, path: `${ctx.path}[${idx}]` })
            : (item as JsonSchema),
        );
      } else {
        cloned.items = slimSchemaNode(value as JsonSchema, {
          ...ctx,
          path: `${ctx.path}[]`,
        });
      }
      continue;
    }

    if ((key === 'oneOf' || key === 'anyOf' || key === 'allOf') && Array.isArray(value)) {
      cloned[key] = value.map((branch, idx) =>
        branch && typeof branch === 'object'
          ? slimSchemaNode(branch as JsonSchema, { ...ctx, path: `${ctx.path}.${key}[${idx}]` })
          : (branch as JsonSchema),
      );
      continue;
    }

    cloned[key] = value;
  }

  return cloned;
}

function slimTool(tool: McpTool, server: string, changes: SlimChange[]): McpTool {
  const next: McpTool = { ...tool };

  if (typeof tool.description === 'string') {
    const before = estimateTextTokens(tool.description);
    const slimmed = slimDescription(tool.description, 160);
    const after = estimateTextTokens(slimmed);
    if (slimmed !== tool.description && after < before) {
      changes.push({
        server,
        tool: tool.name,
        field: 'description',
        beforeTokens: before,
        afterTokens: after,
        savedTokens: before - after,
      });
      next.description = slimmed;
    }
  }

  if (tool.inputSchema && typeof tool.inputSchema === 'object') {
    next.inputSchema = slimSchemaNode(tool.inputSchema, {
      server,
      tool: tool.name,
      path: 'inputSchema',
      changes,
    });
  }

  return next;
}

/**
 * Slims an entire MCP manifest deterministically and idempotently while preserving
 * tool names, parameter keys, types, required arrays, and enum semantics verbatim.
 */
export function slimManifest(manifest: McpManifest): SlimResult {
  const changes: SlimChange[] = [];
  let beforeTokens = 0;
  let afterTokens = 0;

  const slimmedServers = manifest.servers.map((serverEntry) => {
    const slimmedTools = serverEntry.tools.map((tool) => {
      beforeTokens += estimateToolTokens(tool).total;
      const out = slimTool(tool, serverEntry.server, changes);
      afterTokens += estimateToolTokens(out).total;
      return out;
    });
    return {
      ...serverEntry,
      tools: slimmedTools,
    };
  });

  const savedTokens = Math.max(0, beforeTokens - afterTokens);
  const percentSaved = beforeTokens > 0 ? Number(((savedTokens / beforeTokens) * 100).toFixed(1)) : 0;

  return {
    manifest: { servers: slimmedServers },
    beforeTokens,
    afterTokens,
    savedTokens,
    percentSaved,
    changes,
  };
}
