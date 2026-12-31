import json
from pathlib import Path

from mcp_diet.discovery import (
    REDACTED_VALUE,
    discover_mcp_configs,
    get_candidate_config_paths,
    parse_config_content,
    redact_env,
)


def test_redact_env_none() -> None:
    assert redact_env(None) is None


def test_redact_env_sensitive_keys() -> None:
    result = redact_env(
        {
            "GITHUB_TOKEN": "plain-value",
            "OPENAI_API_KEY": "plain-value",
            "DB_PASSWORD": "secret",
            "LOG_LEVEL": "info",
        }
    )
    assert result == {
        "GITHUB_TOKEN": REDACTED_VALUE,
        "OPENAI_API_KEY": REDACTED_VALUE,
        "DB_PASSWORD": REDACTED_VALUE,
        "LOG_LEVEL": "info",
    }


def test_redact_env_secret_shaped_values_regardless_of_key() -> None:
    result = redact_env(
        {
            "FOO": "ghp_1234567890abcdefghij",
            "BAR": "sk-1234567890abcdefghij",
            "BAZ": "xoxb-1234567890-abcdef",
            "AWS": "AKIA1234567890ABCDEF",
            "URL": "postgres://admin:supersecret@db.internal:5432/app",
            "SAFE": "production",
        }
    )
    assert result is not None
    assert result["FOO"] == REDACTED_VALUE
    assert result["BAR"] == REDACTED_VALUE
    assert result["BAZ"] == REDACTED_VALUE
    assert result["AWS"] == REDACTED_VALUE
    assert result["URL"] == REDACTED_VALUE
    assert result["SAFE"] == "production"


def test_candidate_config_paths_include_major_ides(tmp_path: Path) -> None:
    paths = get_candidate_config_paths(cwd=tmp_path / "proj", home=tmp_path / "home")
    ides = {ide for ide, _ in paths}
    assert "Project (.mcp.json)" in ides
    assert "Cursor (Global)" in ides
    assert "Claude Desktop" in ides
    assert "Gemini / Antigravity" in ides


def test_parse_config_content_mcp_servers_shape() -> None:
    raw = {
        "mcpServers": {
            "github": {
                "command": "npx",
                "args": ["-y", "@modelcontextprotocol/server-github"],
                "env": {"GITHUB_TOKEN": "ghp_1234567890abcdef"},
            }
        }
    }
    servers = parse_config_content(raw, "Test", "/tmp/.mcp.json")
    assert len(servers) == 1
    assert servers[0].name == "github"
    assert servers[0].env == {"GITHUB_TOKEN": REDACTED_VALUE}


def test_parse_config_content_vscode_servers_shape() -> None:
    raw = {
        "servers": {
            "docs": {"url": "https://example.com/mcp", "type": "http"},
        }
    }
    servers = parse_config_content(raw, "VS Code", "/tmp/mcp.json")
    assert len(servers) == 1
    assert servers[0].url == "https://example.com/mcp"
    assert servers[0].type == "http"


def test_parse_config_content_handles_invalid_input() -> None:
    assert parse_config_content(None, "Test", "/tmp/x") == []
    assert parse_config_content({"other": {}}, "Test", "/tmp/x") == []


def test_discover_mcp_configs_reads_and_redacts(tmp_path: Path) -> None:
    proj = tmp_path / "proj"
    home = tmp_path / "home"
    proj.mkdir()
    home.mkdir()
    cfg_file = proj / ".mcp.json"
    cfg_file.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "gh": {
                        "command": "python",
                        "args": ["-m", "gh_mcp"],
                        "env": {"API_SECRET": "topsecret"},
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    bad_file = proj / "mcp.json"
    bad_file.write_text("{not-valid-json", encoding="utf-8")

    discovered = discover_mcp_configs(cwd=proj, home=home)
    assert len(discovered) == 1
    assert discovered[0].servers[0].env == {"API_SECRET": REDACTED_VALUE}
