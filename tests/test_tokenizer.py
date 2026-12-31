from mcp_diet.tokenizer import (
    estimate_json_tokens,
    estimate_text_tokens,
    estimate_tool_tokens,
)


def test_empty_text_returns_zero() -> None:
    assert estimate_text_tokens("") == 0


def test_short_word_returns_at_least_one() -> None:
    assert estimate_text_tokens("hi") >= 1


def test_prose_scales_with_length() -> None:
    short = estimate_text_tokens("List issues.")
    long = estimate_text_tokens(
        "List all open issues in the given repository filtered by label, assignee, "
        "milestone, sort order, direction, and pagination cursor."
    )
    assert long > short * 3


def test_url_costs_more_than_short_word() -> None:
    url_tok = estimate_text_tokens("https://docs.github.com/en/rest/issues/issues?state=open")
    word_tok = estimate_text_tokens("documentation")
    assert url_tok > word_tok * 3


def test_camel_and_snake_identifiers() -> None:
    assert estimate_text_tokens("createPullRequestForRepository") >= 4
    assert estimate_text_tokens("create_pull_request_for_repository") >= 4


def test_code_fence_adds_overhead() -> None:
    plain = estimate_text_tokens('{"owner":"octocat"}')
    fenced = estimate_text_tokens('```json\n{"owner":"octocat"}\n```')
    assert fenced > plain


def test_estimate_json_tokens_primitives() -> None:
    assert estimate_json_tokens(None) == 0
    assert estimate_json_tokens(42) == 1
    assert estimate_json_tokens(True) == 1
    assert estimate_json_tokens("hello world") >= 2


def test_estimate_json_tokens_nested_schema() -> None:
    schema = {
        "type": "object",
        "properties": {
            "owner": {"type": "string", "description": "Repository owner"},
            "repo": {"type": "string", "description": "Repository name"},
        },
        "required": ["owner", "repo"],
    }
    tok = estimate_json_tokens(schema)
    assert 15 <= tok <= 80


def test_estimate_tool_tokens_breakdown() -> None:
    breakdown = estimate_tool_tokens(
        {
            "name": "list_issues",
            "description": "List issues in a repository.",
            "inputSchema": {"type": "object", "properties": {"repo": {"type": "string"}}},
        }
    )
    assert breakdown["total"] == (
        breakdown["name_tokens"]
        + breakdown["description_tokens"]
        + breakdown["schema_tokens"]
        + 6
    )
    assert breakdown["name_tokens"] > 0
    assert breakdown["description_tokens"] > 0
    assert breakdown["schema_tokens"] > 0
