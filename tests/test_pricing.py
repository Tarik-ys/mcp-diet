import pytest

from mcp_diet.pricing import (
    DEFAULT_MODEL_ID,
    MODELS,
    calculate_cost,
    list_models,
    resolve_model,
)


def test_default_model_resolves() -> None:
    assert resolve_model().id == DEFAULT_MODEL_ID


def test_all_registered_models_resolve() -> None:
    for model_id in MODELS:
        assert resolve_model(model_id).id == model_id


def test_friendly_aliases_resolve() -> None:
    assert resolve_model("Sonnet 4").id == "claude-sonnet-4"
    assert resolve_model("claude opus").id == "claude-opus-4"
    assert resolve_model("GPT-4o-mini").id == "gpt-4o"
    assert resolve_model("O3").id == "o3"
    assert resolve_model("gemini flash").id == "gemini-2.5-flash"
    assert resolve_model("gemini pro").id == "gemini-2.5-pro"


def test_unknown_model_raises() -> None:
    with pytest.raises(ValueError, match="Unknown model"):
        resolve_model("nonexistent-model-999")


def test_list_models_returns_all_six() -> None:
    assert len(list_models()) == 6


def test_calculate_cost_basic() -> None:
    cost = calculate_cost(10_000, "claude-sonnet-4", session_turns=50, monthly_sessions=100)
    assert cost.context_percent == 5.0
    assert cost.uncached_session_tokens == 500_000
    assert cost.uncached_session_usd == 1.5
    assert cost.cached_session_usd < cost.uncached_session_usd
    assert cost.monthly_uncached_usd == 150.0


def test_calculate_cost_opus_more_expensive_than_sonnet() -> None:
    sonnet = calculate_cost(5_000, "claude-sonnet-4")
    opus = calculate_cost(5_000, "claude-opus-4")
    assert opus.monthly_uncached_usd > sonnet.monthly_uncached_usd


def test_calculate_cost_clamps_turns_and_sessions() -> None:
    cost = calculate_cost(1_000, "gpt-4o", session_turns=0, monthly_sessions=0)
    assert cost.session_turns == 1
    assert cost.monthly_sessions == 1
