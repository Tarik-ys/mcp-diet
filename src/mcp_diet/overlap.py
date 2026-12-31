"""Cross-server capability overlap detection via normalized Jaccard similarity."""

from __future__ import annotations

import re
from dataclasses import dataclass

from mcp_diet.tokenizer import estimate_tool_tokens
from mcp_diet.types import McpManifest, McpTool, OverlapPair, OverlapReport, OverlapToolRef

DEFAULT_OVERLAP_THRESHOLD = 0.4

_STOP_WORDS: frozenset[str] = frozenset(
    {
        "a", "an", "the", "and", "or", "for", "to", "of", "in", "on", "at", "by", "with",
        "from", "into", "this", "that", "these", "those", "is", "are", "be", "been", "being",
        "as", "it", "its", "you", "your", "user", "agent", "tool", "allows", "allow", "use",
        "using", "used", "can", "will", "would", "should", "must", "may", "might", "when",
        "where", "which", "who", "what", "how", "all", "any", "both", "each", "more", "most",
        "other", "some", "such", "no", "nor", "not", "only", "own", "same", "so", "than",
        "too", "very", "also", "please", "make", "sure", "note", "example", "documentation",
        "api", "mcp", "server", "json", "object", "string", "number", "boolean", "optional",
        "required", "return", "returns", "returned", "new", "given", "specified", "specific",
    }
)

_CAMEL_RE = re.compile(r"([a-z0-9])([A-Z])")
_CODE_FENCE_RE = re.compile(r"```[\s\S]*?```")
_URL_RE = re.compile(r"https?://\S+")
_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")
_SIBILANT_ES_RE = re.compile(r"(ches|shes|xes|zes|sses)$")


def extract_capability_tokens(tool: McpTool) -> set[str]:
    """Normalize a tool name and description into capability tokens."""
    name = str(tool.get("name", ""))
    desc = tool.get("description") if isinstance(tool.get("description"), str) else ""
    split_name = _CAMEL_RE.sub(r"\1 \2", name)
    split_desc = _CAMEL_RE.sub(r"\1 \2", desc)
    raw = f"{split_name} {split_desc}"

    cleaned = _CODE_FENCE_RE.sub(" ", raw)
    cleaned = _URL_RE.sub(" ", cleaned).lower()
    cleaned = _NON_ALNUM_RE.sub(" ", cleaned).strip()

    tokens: set[str] = set()
    for part in cleaned.split():
        if len(part) < 3 or part in _STOP_WORDS:
            continue
        norm = part
        if len(norm) > 4 and norm.endswith("ies"):
            norm = norm[:-3] + "y"
        elif len(norm) > 4 and norm.endswith("ing"):
            norm = norm[:-3]
        elif len(norm) > 4 and _SIBILANT_ES_RE.search(norm):
            norm = norm[:-2]
        elif len(norm) > 3 and norm.endswith("s") and not norm.endswith("ss"):
            norm = norm[:-1]
        if len(norm) < 3 or norm in _STOP_WORDS:
            continue
        tokens.add(norm)
    return tokens


def compute_jaccard_similarity(a: set[str], b: set[str]) -> tuple[float, list[str]]:
    """Compute Jaccard similarity (|A ∩ B| / |A ∪ B|) and sorted shared tokens."""
    if not a or not b:
        return 0.0, []
    shared = sorted(a & b)
    union_size = len(a) + len(b) - len(shared)
    score = round(len(shared) / union_size, 3) if union_size > 0 else 0.0
    return score, shared


@dataclass(frozen=True)
class _IndexedTool:
    server: str
    name: str
    tokens: int
    capabilities: set[str]


def detect_overlap(
    manifest: McpManifest,
    *,
    threshold: float = DEFAULT_OVERLAP_THRESHOLD,
) -> OverlapReport:
    """Detect overlapping tool capabilities across distinct MCP servers."""
    if threshold < 0 or threshold > 1:
        raise ValueError("threshold must be a number between 0 and 1.")

    indexed: list[_IndexedTool] = []
    for server_entry in manifest.servers:
        for tool in server_entry.tools:
            indexed.append(
                _IndexedTool(
                    server=server_entry.server,
                    name=str(tool.get("name", "")),
                    tokens=estimate_tool_tokens(tool)["total"],
                    capabilities=extract_capability_tokens(tool),
                )
            )

    pairs: list[OverlapPair] = []
    redundant_tool_cost: dict[str, int] = {}

    for i, left in enumerate(indexed):
        for right in indexed[i + 1 :]:
            if left.server == right.server:
                continue
            score, shared = compute_jaccard_similarity(left.capabilities, right.capabilities)
            if score >= threshold and shared:
                reclaimable = min(left.tokens, right.tokens)
                pairs.append(
                    OverlapPair(
                        similarity=score,
                        shared_tokens=tuple(shared),
                        reclaimable_tokens=reclaimable,
                        a=OverlapToolRef(server=left.server, tool=left.name, tokens=left.tokens),
                        b=OverlapToolRef(server=right.server, tool=right.name, tokens=right.tokens),
                    )
                )
                victim = left if left.tokens <= right.tokens else right
                victim_key = f"{victim.server}/{victim.name}"
                redundant_tool_cost.setdefault(victim_key, victim.tokens)

    pairs.sort(key=lambda p: (-p.similarity, -p.reclaimable_tokens))
    estimated_reclaimable = sum(redundant_tool_cost.values())
    server_pairs = sorted({" <-> ".join(sorted((p.a.server, p.b.server))) for p in pairs})

    return OverlapReport(
        threshold=threshold,
        total_servers=len(manifest.servers),
        total_tools_compared=len(indexed),
        overlap_count=len(pairs),
        estimated_reclaimable_tokens=estimated_reclaimable,
        overlapping_server_pairs=tuple(server_pairs),
        pairs=tuple(pairs),
    )


def render_overlap_terminal(report: OverlapReport) -> str:
    """Render an OverlapReport as human-readable terminal text."""
    lines = [
        "",
        f"mcp-diet overlap  |  Threshold: {report.threshold:.2f}",
        "=" * 72,
        (
            f"Servers: {report.total_servers}  |  Tools: {report.total_tools_compared}  |  "
            f"Overlapping pairs: {report.overlap_count}  |  "
            f"Est. reclaimable: {report.estimated_reclaimable_tokens:,} tok/turn"
        ),
    ]

    if not report.pairs:
        lines.extend(
            [
                "",
                f"No cross-server capability overlaps detected at threshold >= {report.threshold:.2f}.",
                "",
            ]
        )
        return "\n".join(lines)

    lines.append("")
    lines.append("Overlapping pairs:")
    for p in report.pairs:
        pct = round(p.similarity * 100)
        lines.append(
            f"  [{pct}%] {p.a.server}/{p.a.tool} ({p.a.tokens} tok) <-> "
            f"{p.b.server}/{p.b.tool} ({p.b.tokens} tok)  [save ~{p.reclaimable_tokens} tok]"
        )
        lines.append(f"        shared: {', '.join(p.shared_tokens[:10])}")

    lines.append("")
    return "\n".join(lines)
