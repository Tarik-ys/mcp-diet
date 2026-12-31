from mcp_diet.analyzer import analyze_manifest, compute_diet_grade
from mcp_diet.types import McpManifest, McpServerTools


def _single_tool_manifest(tool: dict, server: str = "srv") -> McpManifest:
    return McpManifest(servers=[McpServerTools(server=server, tools=[tool])])


def test_detects_oversized_description() -> None:
    tool = {
        "name": "verbose_tool",
        "description": "This tool performs a comprehensive analysis. " * 25,
        "inputSchema": {"type": "object", "properties": {"id": {"type": "string"}}},
    }
    report = analyze_manifest(_single_tool_manifest(tool))
    assert any(f.rule == "OVERSIZED_DESCRIPTION" for f in report.findings)


def test_detects_verbose_param_docs() -> None:
    tool = {
        "name": "param_tool",
        "description": "Run query.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "filter": {
                    "type": "string",
                    "description": (
                        "Provide a detailed filter expression using SQL syntax with optional "
                        "wildcards, logical operators, date ranges, sorting directives, "
                        "timezone overrides, case sensitivity flags, and escaping rules."
                    )
                    * 2,
                }
            },
        },
    }
    report = analyze_manifest(_single_tool_manifest(tool))
    assert any(f.rule == "VERBOSE_PARAM_DOCS" for f in report.findings)


def test_detects_deep_nested_schema() -> None:
    tool = {
        "name": "nested_tool",
        "inputSchema": {
            "type": "object",
            "properties": {
                "a": {
                    "type": "object",
                    "properties": {
                        "b": {
                            "type": "object",
                            "properties": {
                                "c": {"type": "object", "properties": {"d": {"type": "string"}}}
                            },
                        }
                    },
                }
            },
        },
    }
    report = analyze_manifest(_single_tool_manifest(tool))
    assert any(f.rule == "DEEP_NESTED_SCHEMA" for f in report.findings)


def test_detects_huge_enum_list() -> None:
    tool = {
        "name": "enum_tool",
        "inputSchema": {
            "type": "object",
            "properties": {
                "region": {"type": "string", "enum": [f"region-{i}" for i in range(20)]}
            },
        },
    }
    report = analyze_manifest(_single_tool_manifest(tool))
    assert any(f.rule == "HUGE_ENUM_LIST" for f in report.findings)


def test_detects_unconstrained_schema() -> None:
    tool = {"name": "freeform_tool", "inputSchema": {"type": "object"}}
    report = analyze_manifest(_single_tool_manifest(tool))
    assert any(f.rule == "UNCONSTRAINED_SCHEMA" for f in report.findings)


def test_detects_server_budget_exceeded() -> None:
    tools = [
        {
            "name": f"big_tool_{i}",
            "description": "Long verbose description sentence here. " * 20,
            "inputSchema": {"type": "object", "properties": {"x": {"type": "string"}}},
        }
        for i in range(15)
    ]
    report = analyze_manifest(McpManifest(servers=[McpServerTools(server="heavy", tools=tools)]))
    assert any(f.rule == "SERVER_BUDGET_EXCEEDED" for f in report.findings)


def test_detects_duplicate_tool_names() -> None:
    manifest = McpManifest(
        servers=[
            McpServerTools(server="s1", tools=[{"name": "search"}]),
            McpServerTools(server="s2", tools=[{"name": "search"}]),
        ]
    )
    report = analyze_manifest(manifest)
    assert any(f.rule == "DUPLICATE_TOOL_NAMES" and f.severity == "error" for f in report.findings)


def test_detects_cli_candidate() -> None:
    tools = [{"name": f"tool_{i}"} for i in range(8)]
    report = analyze_manifest(McpManifest(servers=[McpServerTools(server="many", tools=tools)]))
    assert any(f.rule == "CLI_CANDIDATE" for f in report.findings)


def test_compute_diet_grade_boundaries() -> None:
    assert compute_diet_grade(100, 0, 0) == "A+"
    assert compute_diet_grade(1500, 0, 1) == "A"
    assert compute_diet_grade(2500, 1, 0) == "B"
    assert compute_diet_grade(2500, 1, 1) == "C"
    assert compute_diet_grade(5000, 2, 2) == "D"
    assert compute_diet_grade(12000, 5, 5) == "F"


def test_analyze_includes_overlap_for_multi_server_manifest() -> None:
    manifest = McpManifest(
        servers=[
            McpServerTools(
                server="github",
                tools=[{"name": "list_issues", "description": "List repository issues."}],
            ),
            McpServerTools(
                server="gitlab",
                tools=[{"name": "list_issues", "description": "List repository issues."}],
            ),
        ]
    )
    report = analyze_manifest(manifest)
    assert report.overlap is not None
    assert report.overlap.overlap_count >= 1


def test_analyze_omits_overlap_for_single_server() -> None:
    report = analyze_manifest(_single_tool_manifest({"name": "solo"}))
    assert report.overlap is None
