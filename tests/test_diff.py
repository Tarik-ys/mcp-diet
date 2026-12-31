from mcp_diet.diff import diff_manifests, render_diff_markdown, render_diff_terminal
from mcp_diet.types import McpManifest, McpServerTools


def _manifest(tools_by_server: dict[str, list[dict]]) -> McpManifest:
    return McpManifest(
        servers=[McpServerTools(server=s, tools=t) for s, t in tools_by_server.items()]
    )


def test_diff_identical_manifests_zero_delta() -> None:
    m = _manifest({"gh": [{"name": "list_issues", "description": "List issues."}]})
    report = diff_manifests(m, m)
    assert report.delta_tokens == 0
    assert report.delta_percent == 0.0
    assert report.unchanged_count == 1
    assert not report.added
    assert not report.removed
    assert not report.changed
    assert not report.regression_failed


def test_diff_detects_added_tool() -> None:
    before = _manifest({"gh": [{"name": "a"}]})
    after = _manifest({"gh": [{"name": "a"}, {"name": "b", "description": "Added tool."}]})
    report = diff_manifests(before, after)
    assert len(report.added) == 1
    assert report.added[0].tool == "b"
    assert report.delta_tokens > 0


def test_diff_detects_removed_tool() -> None:
    before = _manifest({"gh": [{"name": "a"}, {"name": "b", "description": "Removed."}]})
    after = _manifest({"gh": [{"name": "a"}]})
    report = diff_manifests(before, after)
    assert len(report.removed) == 1
    assert report.removed[0].tool == "b"
    assert report.delta_tokens < 0


def test_diff_detects_changed_tool() -> None:
    before = _manifest({"gh": [{"name": "a", "description": "Short."}]})
    after = _manifest({"gh": [{"name": "a", "description": "Much longer description text."}]})
    report = diff_manifests(before, after)
    assert len(report.changed) == 1
    assert report.changed[0].delta_tokens > 0


def test_diff_tracks_new_and_resolved_findings() -> None:
    before = _manifest({"gh": [{"name": "a", "inputSchema": {"type": "object"}}]})
    after = _manifest(
        {
            "gh": [
                {
                    "name": "a",
                    "description": "Long verbose description. " * 30,
                    "inputSchema": {"type": "object", "properties": {"x": {"type": "string"}}},
                }
            ]
        }
    )
    report = diff_manifests(before, after)
    assert any(f.rule == "OVERSIZED_DESCRIPTION" for f in report.new_findings)
    assert any(f.rule == "UNCONSTRAINED_SCHEMA" for f in report.resolved_findings)


def test_diff_regression_gate_fails_when_exceeded() -> None:
    before = _manifest({"gh": [{"name": "a"}]})
    after = _manifest({"gh": [{"name": "a"}, {"name": "b", "description": "New heavy tool. " * 20}]})
    report = diff_manifests(before, after, fail_on_regression=10)
    assert report.regression_failed is True


def test_diff_regression_gate_passes_within_budget() -> None:
    before = _manifest({"gh": [{"name": "a"}]})
    after = _manifest({"gh": [{"name": "a"}, {"name": "b", "description": "Tiny."}]})
    report = diff_manifests(before, after, fail_on_regression=500)
    assert report.regression_failed is False


def test_diff_handles_empty_before_manifest() -> None:
    before = _manifest({})
    after = _manifest({"gh": [{"name": "a"}]})
    report = diff_manifests(before, after)
    assert report.delta_percent == 100.0


def test_diff_handles_both_empty_manifests() -> None:
    empty = _manifest({})
    report = diff_manifests(empty, empty)
    assert report.delta_percent == 0.0
    assert report.delta_tokens == 0


def test_diff_computes_monthly_cost_deltas() -> None:
    before = _manifest({"gh": [{"name": "a", "description": "Verbose text. " * 50}]})
    after = _manifest({"gh": [{"name": "a", "description": "Short."}]})
    report = diff_manifests(before, after, model="claude-opus-4")
    assert report.monthly_uncached_delta < 0
    assert report.monthly_cached_delta < 0


def test_render_diff_terminal_contains_summary() -> None:
    before = _manifest({"gh": [{"name": "a"}]})
    after = _manifest({"gh": [{"name": "a"}, {"name": "b"}]})
    text = render_diff_terminal(diff_manifests(before, after, fail_on_regression=1))
    assert "mcp-diet diff" in text
    assert "Regression gate: FAIL" in text
    assert "[+] gh/b" in text


def test_render_diff_markdown_contains_table() -> None:
    before = _manifest({"gh": [{"name": "a"}]})
    after = _manifest({"gh": [{"name": "a"}, {"name": "b"}]})
    md = render_diff_markdown(diff_manifests(before, after, fail_on_regression=500))
    assert "## mcp-diet Manifest Diff" in md
    assert "| Metric | Before | After | Delta |" in md
    assert "### Tool Changes" in md
    assert "**PASS**" in md
