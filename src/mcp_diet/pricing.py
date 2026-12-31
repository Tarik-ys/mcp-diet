"""LLM pricing models and session/monthly cost calculation."""

from __future__ import annotations

from mcp_diet.types import CostBreakdown, ModelPricing

DEFAULT_MODEL_ID = "claude-sonnet-4"
DEFAULT_SESSION_TURNS = 50
DEFAULT_MONTHLY_SESSIONS = 100

MODELS: dict[str, ModelPricing] = {
    "claude-sonnet-4": ModelPricing(
        id="claude-sonnet-4",
        label="Claude Sonnet 4",
        provider="Anthropic",
        context_window=200_000,
        input_per_1m=3.0,
        cached_input_per_1m=0.3,
    ),
    "claude-opus-4": ModelPricing(
        id="claude-opus-4",
        label="Claude Opus 4",
        provider="Anthropic",
        context_window=200_000,
        input_per_1m=15.0,
        cached_input_per_1m=1.5,
    ),
    "gpt-4o": ModelPricing(
        id="gpt-4o",
        label="GPT-4o",
        provider="OpenAI",
        context_window=128_000,
        input_per_1m=2.5,
        cached_input_per_1m=1.25,
    ),
    "o3": ModelPricing(
        id="o3",
        label="OpenAI o3",
        provider="OpenAI",
        context_window=200_000,
        input_per_1m=2.0,
        cached_input_per_1m=0.5,
    ),
    "gemini-2.5-pro": ModelPricing(
        id="gemini-2.5-pro",
        label="Gemini 2.5 Pro",
        provider="Google",
        context_window=1_000_000,
        input_per_1m=1.25,
        cached_input_per_1m=0.31,
    ),
    "gemini-2.5-flash": ModelPricing(
        id="gemini-2.5-flash",
        label="Gemini 2.5 Flash",
        provider="Google",
        context_window=1_000_000,
        input_per_1m=0.3,
        cached_input_per_1m=0.075,
    ),
}


def resolve_model(model_id: str | None = None) -> ModelPricing:
    """Resolve a model ID or friendly alias to its pricing metadata."""
    if not model_id:
        return MODELS[DEFAULT_MODEL_ID]
    normalized = model_id.strip().lower()
    if normalized in MODELS:
        return MODELS[normalized]

    if "opus" in normalized:
        return MODELS["claude-opus-4"]
    if "sonnet" in normalized:
        return MODELS["claude-sonnet-4"]
    if "4o" in normalized:
        return MODELS["gpt-4o"]
    if normalized == "o3":
        return MODELS["o3"]
    if "flash" in normalized:
        return MODELS["gemini-2.5-flash"]
    if "gemini" in normalized:
        return MODELS["gemini-2.5-pro"]

    available = ", ".join(MODELS.keys())
    raise ValueError(f'Unknown model "{model_id}". Available models: {available}')


def list_models() -> list[ModelPricing]:
    """Return all supported pricing models."""
    return list(MODELS.values())


def calculate_cost(
    per_turn_tokens: int,
    model_id: str = DEFAULT_MODEL_ID,
    *,
    session_turns: int | None = None,
    monthly_sessions: int | None = None,
) -> CostBreakdown:
    """Compute context percentage, session cost, and monthly cost breakdown."""
    model = resolve_model(model_id)
    turns = max(1, session_turns if session_turns is not None else DEFAULT_SESSION_TURNS)
    sessions = max(
        1, monthly_sessions if monthly_sessions is not None else DEFAULT_MONTHLY_SESSIONS
    )

    context_percent = round((per_turn_tokens / model.context_window) * 100, 2)
    uncached_session_tokens = per_turn_tokens * turns
    uncached_session_usd = (uncached_session_tokens / 1_000_000) * model.input_per_1m
    cached_session_usd = (per_turn_tokens / 1_000_000) * model.input_per_1m + (
        (per_turn_tokens * (turns - 1)) / 1_000_000
    ) * model.cached_input_per_1m

    return CostBreakdown(
        model=model,
        per_turn_tokens=per_turn_tokens,
        context_percent=context_percent,
        session_turns=turns,
        uncached_session_tokens=uncached_session_tokens,
        uncached_session_usd=round(uncached_session_usd, 4),
        cached_session_usd=round(cached_session_usd, 4),
        monthly_sessions=sessions,
        monthly_uncached_usd=round(uncached_session_usd * sessions, 2),
        monthly_cached_usd=round(cached_session_usd * sessions, 2),
    )
