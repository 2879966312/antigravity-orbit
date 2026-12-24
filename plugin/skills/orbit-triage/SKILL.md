---
name: orbit-triage
description: >-
  Organize, summarize, tag, rename, and configure Google Antigravity
  conversations using the Orbit MCP tools. Trigger whenever the user asks to
  summarize or clean up untriaged/unorganized Antigravity conversations, apply
  naming presets (such as 【分类】标题 or [Category] Title), configure Orbit
  settings from chat, or pastes an Orbit summarization prompt.
---

# Orbit Conversation Triage & Settings

Use Orbit's MCP tools directly inside any Antigravity conversation so the user
never needs external API keys or extra model configuration.

## Available Orbit Tools

- `orbit_get_settings` / `orbit_update_settings`: Inspect or update Orbit
  language (`zh` / `en`), naming preset (`zh_bracket` = `【分类】标题`,
  `en_bracket` = `[Category] Title`, `none` = clean title with tags only), and
  cross-project move prefix rewriting (`autoRewriteOnMove`).
- `orbit_triage_untriaged`: List untriaged conversations alongside bounded
  transcript excerpts (and the active naming preset & language).
- `orbit_apply_triage`: Persist generated `title`, 1-line `summary`, `tags`,
  and optional `archived` flag back to Orbit (live via `ConversationService`,
  or queued automatically if offline).
- `open_orbit`: Open the interactive Orbit UI workspace in the side pane.

## Workflow

1. **If the user asks to change Orbit settings** (e.g. "把标题格式改成【分类】标题",
   "切换 Orbit 为英文", "开启跨项目自动改前缀"):
   - Call `orbit_update_settings` directly and confirm the saved settings.
2. **If the user pastes an Orbit prompt or asks to summarize/organize
   conversations**:
   - If the user prompt already provides `id=...` and `excerpt:` lines, use
     those directly without redundant lookups.
   - Otherwise, loop `orbit_triage_untriaged` (e.g. `limit: 20`) -> summarize ->
     call `orbit_apply_triage` until `orbit_triage_untriaged` reports 0 remaining
     untriaged conversations (no artificial batch cap unless the user asked for
     a specific count).
   - First check `orbit_get_settings` if the active `namingPreset` or `lang` is
     not stated in the prompt.
3. **Generate concise, accurate metadata** for each conversation:
   - `title`: Follow the active `namingPreset`:
     - `zh_bracket`: `【分类】简洁中文任务名` (e.g. `【开发】`、`【创意】`、`【工具】`、`【排障】`、`【文档】`、`【生活】`、`【定时】`)
     - `en_bracket`: `[Category] Concise Title` (e.g. `[Dev]`, `[Idea]`, `[Tools]`, `[Debug]`, `[Docs]`, `[Life]`, `[Cron]`)
     - `none`: Clean concise title with no bracket prefix.
   - `summary`: 1 concise sentence (<= 45 chars/words) capturing both the core
     task and outcome/status.
   - `tags`: 2–3 short, specific tags.
   - **Never archive conversations**: Do NOT pass `archived: true` in
     `orbit_apply_triage`; archiving is strictly a manual user action in the
     Orbit UI.
4. **Persist immediately**:
   - Call `orbit_apply_triage` with the full `items` array.
   - Reply with a compact summary table of what was updated (`live` vs `queued`).
