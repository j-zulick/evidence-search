# Choosing models (`MODEL_MODE`)

Evidence Search uses a language model for three jobs: planning search queries, answering focused questions about a
page, and writing the cited report. Search, reading, quote matching, hashing and WARC capture never need a model.

| `MODEL_MODE` | Where the model runs | Cost | Set |
|---|---|---|---|
| `local` (default) | Your own OpenAI-compatible server (llama.cpp, Ollama, vLLM) | $0 | `LOCAL_LLM_URL`, `LOCAL_LLM_MODEL` |
| `free-tier` | A provider's free API tier | $0 within its limits | `FREE_TIER_BASE_URL`, `FREE_TIER_MODEL`, `FREE_TIER_API_KEY` |
| `paid` | One OpenAI-compatible provider | Metered | `PAGE_ANALYSIS_BASE_URL`, `PAGE_ANALYSIS_MODEL`, `PAGE_ANALYSIS_API_KEY` |
| `openrouter` (v1.3) | Any model on [OpenRouter](https://openrouter.ai), one key | Metered | `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` |

An invalid or incomplete setting stops the gateway at startup instead of silently falling back to a paid provider.
`research_status.model_mode` shows the mode, model ids, endpoint host and cost class, and never a key.

## OpenRouter
One key, many vendors, so you can compare models or switch without code changes.

| Variable | Required | Meaning |
|---|---|---|
| `OPENROUTER_API_KEY` | yes | Your OpenRouter key (sent only as a Bearer token to `https://openrouter.ai/api/v1`) |
| `OPENROUTER_MODEL` | yes | Default model id, e.g. `vendor/model-name`. Used for page analysis and, unless overridden, the other roles |
| `OPENROUTER_SYNTHESIS_MODEL` | no | Model for writing the cited report (often a stronger reasoning model) |
| `OPENROUTER_PLANNER_MODEL` | no | Model the planner falls back to when the local planner is unavailable (a small, cheap model is enough) |
| `OPENROUTER_FALLBACK_MODELS` | no | Up to 3 comma-separated model ids, tried in order if the primary is unavailable |
| `OPENROUTER_APP_URL`, `OPENROUTER_APP_TITLE` | no | Optional app attribution headers (`HTTP-Referer`, `X-Title`) |
| `MODEL_CONTEXT_TOKENS` | no | Context window of the chosen model (default 128000); report input is sized to fit |

Notes:
- Requests go through OpenRouter, which forwards them to the model's vendor. Check both privacy policies before
  sending sensitive material, and use `MODEL_MODE=local` when nothing may leave your server.
- If `RESEARCH_PLANNER_URL` points at a local model, the local planner is still tried first.
- Model ids change often; pick them from OpenRouter's model list rather than from this page.
