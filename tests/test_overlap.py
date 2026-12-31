import pytest

from mcp_diet.overlap import (
    compute_jaccard_similarity,
    detect_overlap,
    extract_capability_tokens,
    render_overlap_terminal,
)
from mcp_diet.types import McpManifest, McpServerTools


def test_extract_capability_tokens_splits_camel_and_snake() -> None:
    toks = extract_capability_tokens(
        {"name": "listPullRequests", "description": "List open pull_requests in repositories."}
    )
    assert "list" in toks
    assert "pull" in toks
    assert "request" in toks
    assert "repository" in toks


def test_extract_capability_tokens_strips_stopwords_and_urls() -> None:
    toks = extract_capability_tokens(
        {"name": "get_profile", "description": "Use this tool to return the profile. https://x.dev/a"}
    )
    assert "profile" in toks
    assert "get" in toks
    assert "tool" not in toks
    assert "https" not in toks


def test_compute_jaccard_similarity_empty_sets() -> None:
    assert compute_jaccard_similarity(set(), {"a"}) == (0.0, [])
    assert compute_jaccard_similarity(set(), set()) == (0.0, [])


def test_compute_jaccard_similarity_exact_value() -> None:
    score, shared = compute_jaccard_similarity({"a", "b", "c"}, {"b", "c", "d"})
    assert score == 0.5
    assert shared == ["b", "c"]


def test_detect_overlap_ignores_same_server_pairs() -> None:
    manifest = McpManifest(
        servers=[
            McpServerTools(
                server="github",
                tools=[
                    {"name": "list_issues", "description": "List repository issues."},
                    {"name": "list_issues_alt", "description": "List repository issues."},
                ],
            )
        ]
    )
    report = detect_overlap(manifest, threshold=0.4)
    assert report.overlap_count == 0


def test_detect_overlap_finds_cross_server_duplicates() -> None:
    manifest = McpManifest(
        servers=[
            McpServerTools(
                server="github",
                tools=[{"name": "list_repository_issues", "description": "List open issues."}],
            ),
            McpServerTools(
                server="gitlab",
                tools=[{"name": "list_repository_issues", "description": "List open issues."}],
            ),
        ]
    )
    report = detect_overlap(manifest, threshold=0.4)
    assert report.overlap_count == 1
    assert report.estimated_reclaimable_tokens > 0
    assert report.overlapping_server_pairs == ("github <-> gitlab",)


def test_detect_overlap_respects_high_threshold() -> None:
    manifest = McpManifest(
        servers=[
            McpServerTools(
                server="a", tools=[{"name": "read_file", "description": "Read text file."}]
            ),
            McpServerTools(
                server="b", tools=[{"name": "read_image", "description": "Read binary image."}]
            ),
        ]
    )
    assert detect_overlap(manifest, threshold=0.9).overlap_count == 0


def test_detect_overlap_invalid_threshold_raises() -> None:
    manifest = McpManifest(servers=[])
    with pytest.raises(ValueError, match="between 0 and 1"):
        detect_overlap(manifest, threshold=1.5)
    with pytest.raises(ValueError, match="between 0 and 1"):
        detect_overlap(manifest, threshold=-0.1)


def test_render_overlap_terminal_with_pairs() -> None:
    manifest = McpManifest(
        servers=[
            McpServerTools(
                server="postgres", tools=[{"name": "query_sql", "description": "Execute SQL."}]
            ),
            McpServerTools(
                server="sqlite", tools=[{"name": "query_sql", "description": "Execute SQL."}]
            ),
        ]
    )
    text = render_overlap_terminal(detect_overlap(manifest))
    assert "postgres/query_sql" in text
    assert "sqlite/query_sql" in text
    assert "Overlapping pairs: 1" in text


def test_render_overlap_terminal_empty() -> None:
    text = render_overlap_terminal(detect_overlap(McpManifest(servers=[])))
    assert "No cross-server capability overlaps detected" in text
