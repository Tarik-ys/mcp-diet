import json
import py_compile
import subprocess
import sys
from pathlib import Path

from mcp_diet.cli_generator import generate_cli_wrapper
from mcp_diet.types import McpServerTools


def _sample_server() -> McpServerTools:
    return McpServerTools(
        server="github-ops",
        tools=[
            {
                "name": f"tool_{i}",
                "description": f"Perform operation number {i} on the GitHub API.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "owner": {"type": "string"},
                        "repo": {"type": "string"},
                    },
                    "required": ["owner", "repo"],
                },
            }
            for i in range(15)
        ],
    )


def test_generates_python_script_and_compact_skill() -> None:
    out = generate_cli_wrapper(_sample_server())
    assert out.script_filename == "github_ops_cli.py"
    assert out.skill_filename == "github_ops_SKILL.md"
    assert out.skill_tokens < 150
    assert out.reduction_factor > 1.0
    assert "python github_ops_cli.py" in out.skill_content


def test_generated_python_script_compiles_cleanly(tmp_path: Path) -> None:
    out = generate_cli_wrapper(_sample_server())
    script_path = tmp_path / out.script_filename
    script_path.write_text(out.script_content, encoding="utf-8")
    py_compile.compile(str(script_path), doraise=True)


def test_generated_python_script_help_runs(tmp_path: Path) -> None:
    out = generate_cli_wrapper(_sample_server())
    script_path = tmp_path / out.script_filename
    script_path.write_text(out.script_content, encoding="utf-8")
    proc = subprocess.run(
        [sys.executable, str(script_path), "--help"],
        capture_output=True,
        text=True,
        check=True,
    )
    assert "tool_0" in proc.stdout
    assert "required: owner, repo" in proc.stdout


def test_generated_python_script_dispatches_json_payload(tmp_path: Path) -> None:
    out = generate_cli_wrapper(_sample_server())
    script_path = tmp_path / out.script_filename
    script_path.write_text(out.script_content, encoding="utf-8")
    proc = subprocess.run(
        [sys.executable, str(script_path), "tool_1", "--json", '{"owner":"a","repo":"b"}'],
        capture_output=True,
        text=True,
        check=True,
    )
    payload = json.loads(proc.stdout)
    assert payload["tool"] == "tool_1"
    assert payload["params"] == {"owner": "a", "repo": "b"}
    assert payload["status"] == "stub"


def test_generated_python_script_unknown_command_exits_one(tmp_path: Path) -> None:
    out = generate_cli_wrapper(_sample_server())
    script_path = tmp_path / out.script_filename
    script_path.write_text(out.script_content, encoding="utf-8")
    proc = subprocess.run(
        [sys.executable, str(script_path), "missing_cmd"],
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 1
    assert "Unknown command: missing_cmd" in proc.stderr
