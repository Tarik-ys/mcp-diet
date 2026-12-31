"""Frozen dataclass models for mcp-diet."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

JsonSchema = dict[str, Any]
McpTool = dict[str, Any]
Severity = Literal["error", "warning", "info"]
DietGrade = Literal["A+", "A", "B", "C", "D", "F"]
RuleId = Literal[
    "OVERSIZED_DESCRIPTION",
    "VERBOSE_PARAM_DOCS",
    "DEEP_NESTED_SCHEMA",
    "HUGE_ENUM_LIST",
    "UNCONSTRAINED_SCHEMA",
    "SERVER_BUDGET_EXCEEDED",
    "DUPLICATE_TOOL_NAMES",
    "CLI_CANDIDATE",
]


@dataclass(frozen=True)
class McpServerTools:
    server: str
    tools: list[McpTool]
    source: str | None = None


@dataclass(frozen=True)
class McpManifest:
    servers: list[McpServerTools]


@dataclass(frozen=True)
class McpServerConfig:
    name: str
    source_path: str
    ide: str
    command: str | None = None
    args: tuple[str, ...] | None = None
    url: str | None = None
    env: dict[str, str] | None = None
    type: str | None = None


@dataclass(frozen=True)
class DiscoveredConfig:
    ide: str
    path: str
    servers: tuple[McpServerConfig, ...]


@dataclass(frozen=True)
class Finding:
    rule: RuleId
    severity: Severity
    server: str
    message: str
    tokens: int
    suggestion: str
    tool: str | None = None


@dataclass(frozen=True)
class ToolAudit:
    server: str
    name: str
    tokens: int
    name_tokens: int
    description_tokens: int
    schema_tokens: int
    max_depth: int
    param_count: int
    enum_values_count: int
    cli_candidate: bool
    findings: tuple[Finding, ...] = ()


@dataclass(frozen=True)
class ServerAudit:
    server: str
    tool_count: int
    total_tokens: int
    description_tokens: int
    schema_tokens: int
    grade: DietGrade
    findings: tuple[Finding, ...] = ()
    tools: tuple[ToolAudit, ...] = ()


@dataclass(frozen=True)
class ModelPricing:
    id: str
    label: str
    provider: Literal["Anthropic", "OpenAI", "Google"]
    context_window: int
    input_per_1m: float
    cached_input_per_1m: float


@dataclass(frozen=True)
class CostBreakdown:
    model: ModelPricing
    per_turn_tokens: int
    context_percent: float
    session_turns: int
    uncached_session_tokens: int
    uncached_session_usd: float
    cached_session_usd: float
    monthly_sessions: int
    monthly_uncached_usd: float
    monthly_cached_usd: float


@dataclass(frozen=True)
class CliSavingsEstimate:
    factor_min: int
    factor_max: int
    estimated_tokens_min: int
    estimated_tokens_max: int
    percent_saved_min: float
    percent_saved_max: float


@dataclass(frozen=True)
class OverlapToolRef:
    server: str
    tool: str
    tokens: int


@dataclass(frozen=True)
class OverlapPair:
    similarity: float
    shared_tokens: tuple[str, ...]
    reclaimable_tokens: int
    a: OverlapToolRef
    b: OverlapToolRef


@dataclass(frozen=True)
class OverlapReport:
    threshold: float
    total_servers: int
    total_tools_compared: int
    overlap_count: int
    estimated_reclaimable_tokens: int
    overlapping_server_pairs: tuple[str, ...]
    pairs: tuple[OverlapPair, ...]


@dataclass(frozen=True)
class AuditReport:
    generated_at: str
    model: str
    total_servers: int
    total_tools: int
    total_tokens: int
    description_tokens: int
    schema_tokens: int
    grade: DietGrade
    context_percent: float
    cli_savings_estimate: CliSavingsEstimate
    cost: CostBreakdown
    findings: tuple[Finding, ...]
    servers: tuple[ServerAudit, ...]
    max_tokens: int | None = None
    overlap: OverlapReport | None = None


@dataclass(frozen=True)
class ToolDiffEntry:
    server: str
    tool: str
    status: Literal["added", "removed", "changed"]
    before_tokens: int
    after_tokens: int
    delta_tokens: int


@dataclass(frozen=True)
class DiffSummary:
    servers: int
    tools: int
    tokens: int
    grade: DietGrade
    monthly_uncached_usd: float
    monthly_cached_usd: float


@dataclass(frozen=True)
class DiffReport:
    model: str
    model_label: str
    before: DiffSummary
    after: DiffSummary
    delta_tokens: int
    delta_percent: float
    monthly_uncached_delta: float
    monthly_cached_delta: float
    added: tuple[ToolDiffEntry, ...]
    removed: tuple[ToolDiffEntry, ...]
    changed: tuple[ToolDiffEntry, ...]
    unchanged_count: int
    new_findings: tuple[Finding, ...]
    resolved_findings: tuple[Finding, ...]
    regression_failed: bool
    fail_on_regression: int | None = None


@dataclass(frozen=True)
class BenchLatencyStats:
    avg: float
    min: float
    max: float


@dataclass(frozen=True)
class BenchMonthlyCost:
    before_uncached_usd: float
    before_cached_usd: float
    after_slim_uncached_usd: float
    after_slim_cached_usd: float
    after_cli_uncached_usd: float
    after_cli_cached_usd: float
    slim_monthly_savings_cached_usd: float
    cli_monthly_savings_cached_usd: float


@dataclass(frozen=True)
class BenchLatency:
    audit: BenchLatencyStats
    slim: BenchLatencyStats
    to_cli: BenchLatencyStats


@dataclass(frozen=True)
class BenchReport:
    generated_at: str
    source: str
    iterations: int
    model: str
    model_label: str
    total_servers: int
    total_tools: int
    before_tokens: int
    after_slim_tokens: int
    slim_saved_tokens: int
    slim_percent_saved: float
    cli_wrapper_tokens: int
    cli_saved_tokens: int
    cli_percent_saved: float
    cli_reduction_factor: float
    monthly_cost: BenchMonthlyCost
    latency_ms: BenchLatency


@dataclass(frozen=True)
class SlimChange:
    server: str
    tool: str
    field: str
    before_tokens: int
    after_tokens: int
    saved_tokens: int


@dataclass(frozen=True)
class SlimResult:
    manifest: McpManifest
    before_tokens: int
    after_tokens: int
    saved_tokens: int
    percent_saved: float
    changes: tuple[SlimChange, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class GeneratedCliOutput:
    server: str
    script_filename: str
    skill_filename: str
    script_content: str
    skill_content: str
    original_tokens: int
    skill_tokens: int
    reduction_factor: float
