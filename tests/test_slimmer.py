from mcp_diet.slimmer import slim_description, slim_manifest
from mcp_diet.types import McpManifest, McpServerTools


def test_slim_description_empty() -> None:
    assert slim_description("") == ""


def test_slim_description_strips_boilerplate_prefix() -> None:
    raw = "This tool allows you to list open pull requests in a repository."
    out = slim_description(raw)
    assert out == "List open pull requests in a repository."


def test_slim_description_strips_example_section_and_urls() -> None:
    raw = (
        "Use this tool to fetch user profile data. "
        "Documentation: https://example.com/docs "
        'Example: {"user":"octocat"}'
    )
    out = slim_description(raw)
    assert "https://" not in out
    assert "Example:" not in out
    assert out.startswith("Fetch user profile data")


def test_slim_description_converts_markdown_links() -> None:
    out = slim_description("See [issue filters](https://docs.github.com/issues) for details.")
    assert out == "See issue filters for details."


def test_slim_description_preserves_sentence_capitalization() -> None:
    out = slim_description("this tool allows you to run queries. please check limits first.")
    assert out[0].isupper()
    assert ". Check limits first." in out


def test_slim_description_is_idempotent() -> None:
    raw = (
        "Use this tool to create a pull request. Please note that branches must exist. "
        "```json\n{\"owner\":\"a\"}\n```\n"
        "See also: https://docs.github.com"
    )
    once = slim_description(raw)
    twice = slim_description(once)
    assert once == twice


def test_slim_manifest_reduces_tokens_and_preserves_semantics() -> None:
    manifest = McpManifest(
        servers=[
            McpServerTools(
                server="github",
                tools=[
                    {
                        "name": "create_issue",
                        "description": (
                            "This tool allows you to create a brand new issue in a GitHub "
                            "repository. Example: {\"owner\":\"octocat\",\"repo\":\"demo\"}"
                        ),
                        "inputSchema": {
                            "type": "object",
                            "title": "CreateIssueInput",
                            "$comment": "Internal metadata comment that wastes prompt tokens.",
                            "properties": {
                                "owner": {
                                    "type": "string",
                                    "title": "Owner",
                                    "examples": ["octocat", "torvalds"],
                                    "description": "This tool allows you to specify the owner.",
                                },
                                "state": {"type": "string", "enum": ["open", "closed"]},
                            },
                            "required": ["owner"],
                        },
                    }
                ],
            )
        ]
    )
    res = slim_manifest(manifest)
    assert res.after_tokens < res.before_tokens
    assert res.saved_tokens > 0
    assert res.percent_saved > 0
    tool = res.manifest.servers[0].tools[0]
    assert tool["name"] == "create_issue"
    assert tool["inputSchema"]["required"] == ["owner"]
    assert tool["inputSchema"]["properties"]["state"]["enum"] == ["open", "closed"]
    assert "$comment" not in tool["inputSchema"]
    assert "examples" not in tool["inputSchema"]["properties"]["owner"]
    assert "title" not in tool["inputSchema"]["properties"]["owner"]


def test_slim_manifest_is_idempotent() -> None:
    manifest = McpManifest(
        servers=[
            McpServerTools(
                server="srv",
                tools=[
                    {
                        "name": "run",
                        "description": "Use this tool to run a job. Documentation: https://x.dev",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "id": {
                                    "type": "string",
                                    "description": "Please simply pass the job ID.",
                                }
                            },
                        },
                    }
                ],
            )
        ]
    )
    first = slim_manifest(manifest)
    second = slim_manifest(first.manifest)
    assert second.saved_tokens == 0
    assert second.manifest == first.manifest


def test_slim_description_truncates_long_text_cleanly() -> None:
    long_text = " ".join(["word"] * 80)
    out = slim_description(long_text, max_chars=80)
    assert len(out) <= 81
    assert out.endswith(".")
    assert out[0].isupper()
