<div align="center">
  <img src="./plugin/assets/logo.svg" width="76" alt="Orbit for Antigravity" />
  <h1>Orbit for Antigravity</h1>
  <p><strong>Give every Antigravity conversation a clear home.</strong></p>
  <p>
    A calm, Fluent-styled MCP App workspace for summarizing, tagging, renaming, pinning, archiving, and organizing Google Antigravity conversations across projects.
  </p>
  <p>
    <img src="https://img.shields.io/badge/Antigravity-MCP%20App-2563EB?style=flat-square" alt="Antigravity MCP App" />
    <img src="https://img.shields.io/badge/License-MIT-16A34A?style=flat-square" alt="MIT License" />
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-64748B?style=flat-square" alt="Cross Platform" />
    <img src="https://img.shields.io/badge/Runtime-agy--node%20%2F%20Node%2022%2B-0F172A?style=flat-square" alt="Node 22+" />
  </p>
  <p>
    <strong>English</strong> · <a href="./README_CN.md">简体中文</a>
  </p>
</div>

---

## Why Orbit?

When you use **Google Antigravity** every day, conversations pile up fast under *Outside of Project* with auto-generated English titles, missing tags, and buried context.

**Orbit** stays intentionally minimal—no bloated disk cleaners, no retro gimmicks, and no forced external API keys. It focuses on the daily workflow that actually matters:

1. **Find any past thread in seconds** — Fast search across titles, summaries, tags, and projects.
2. **Batch-summarize & auto-tag new chats** — Turn messy chats into clean titles, 1-line summaries, and tags in one click.
3. **Organize across projects safely** — Drag and drop conversations between projects, create/rename projects, and apply changes reliably without memory overwrites.

---

## Core Features

| Capability | Details |
| :--- | :--- |
| **Fluent / Powertools-Aligned UI** | Calm `12px` card surfaces that automatically inherit your Antigravity theme (`Dark`, `Light`, `Warm Paper`, `Morandi`, etc.). |
| **List + Kanban Dual Views** | **List View** for fast daily scanning and inline edits; **Board View** for visual drag-and-drop across project columns. |
| **Smart Summarize & Auto-Tag** | **Dual-engine, zero extra API keys**: instant offline rule analyzer + one-click handoff to your active Antigravity Agent via MCP Apps. |
| **Complete Lifecycle Controls** | Double-click inline title rename, hover Pin/Unpin, Archive/Restore (with dedicated **Archived** view), and quick Tag Picker. |
| **Universal Naming Presets** | Switch between `[Category] Title`, `【分类】标题`, or `No Prefix · Tags Only`, plus customizable cross-project prefix rewrite rules (`Idea` → `Dev`). |
| **1-Click Apply & Restart** | Live updates via `ConversationService` when available; cross-project moves and project edits stage safely in a queue with **Apply & Restart** (or passive apply-on-exit). |

---

## How Dual-Mode Execution Works

Antigravity's official local `ConversationService` supports live edits to titles, tags, pins, and archive flags, while project reassignment (`project_id`) requires offline persistence so the running GUI doesn't overwrite changes on exit:

```text
  [Live Edits] Rename / Summarize / Tag / Pin / Archive
       └─▶ Applied immediately via ConversationService (or queued if offline)

  [Project Changes] Move Conversation / Create Project / Rename Project
       └─▶ Staged in Queue ─▶ Click "Apply & Restart" (or "Apply on Exit")
                                 ├─ Gracefully closes Antigravity & language_server
                                 ├─ Creates rotated .bak-* backups
                                 ├─ Atomically patches SQLite + Protobuf + .pbtxt
                                 └─ Relaunches Antigravity with everything organized
```

All offline writes automatically keep the newest **3 `.bak-*` backups** and record an **undo history** so you can revert your last batch at any time.

---

## Installation

### Option 1: Install Prebuilt Bundle (Recommended, 30 Seconds)

1. Download **`antigravity-orbit-bundle.zip`** from the [Releases](../../releases) page.
2. Extract directly into `~/.gemini/config/plugins/antigravity-orbit/` (no `npm install` needed; runs on Antigravity's built-in `agy-node`):

   **Windows (PowerShell):**
   ```powershell
   $dest = "$env:USERPROFILE\.gemini\config\plugins\antigravity-orbit"
   New-Item -ItemType Directory -Force -Path $dest | Out-Null
   tar -xf "antigravity-orbit-bundle.zip" -C $dest
   ```

   **macOS / Linux:**
   ```bash
   mkdir -p ~/.gemini/config/plugins/antigravity-orbit
   unzip -o antigravity-orbit-bundle.zip -d ~/.gemini/config/plugins/antigravity-orbit
   ```

3. Restart **Antigravity**. Open **Orbit** from the left sidebar, the side pane `+` menu, or ask your agent:
   > *"Open Orbit conversation workspace"*

### Option 2: Build From Source

Requires **Node.js 22.5+** (for built-in `node:sqlite`) to run tests and bundle:

```bash
git clone https://github.com/2879966312/antigravity-orbit.git
cd antigravity-orbit
npm install
npm test
npm run deploy    # Builds single-file UI + server and deploys to ~/.gemini/config/plugins/antigravity-orbit
npm run package   # Also outputs dist/antigravity-orbit-bundle.zip
```

---

## Architecture

```text
antigravity-orbit/
├── plugin/                 # Antigravity plugin manifest, mcp_config.json (agy-node), SVG logo
├── src/
│   ├── shared/             # Universal naming presets, prefix rules, offline triage analyzer
│   ├── server/             # MCP App server, SQLite/Protobuf patcher, queue & relaunch worker
│   └── app/                # React 19 + @modelcontextprotocol/ext-apps Fluent workspace UI
├── scripts/                # Single-file UI/server esbuild bundler & plugin deployer
└── tests/                  # Vitest unit + SQLite/Protobuf integration tests
```

---

## License

[MIT](./LICENSE) — free for personal and commercial use. Contributions and PRs are welcome!
