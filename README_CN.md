<div align="center">
  <img src="./plugin/assets/logo.svg" width="76" alt="Orbit for Antigravity" />
  <h1>Orbit for Antigravity（对话整理与项目工作台）</h1>
  <p><strong>让每一次 Antigravity 对话都有清晰归属。</strong></p>
  <p>
    一款克制、Fluent 风格的 Google Antigravity 原生 MCP App 插件：集 <strong>快速总结与打标、原位改名、置顶、归档、拖拽跨项目迁移、一键应用并重启</strong> 于一体。
  </p>
  <p>
    <img src="https://img.shields.io/badge/Antigravity-MCP%20App-2563EB?style=flat-square" alt="Antigravity MCP App" />
    <img src="https://img.shields.io/badge/License-MIT-16A34A?style=flat-square" alt="MIT License" />
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-64748B?style=flat-square" alt="Cross Platform" />
    <img src="https://img.shields.io/badge/Runtime-agy--node%20%2F%20Node%2022%2B-0F172A?style=flat-square" alt="Node 22+" />
  </p>
  <p>
    <a href="./README.md">English</a> · <strong>简体中文</strong>
  </p>
</div>

---

## 为什么做 Orbit？

重度使用 **Google Antigravity** 一段时间后，侧边栏很快就会被几十条未归类的英文标题对话淹没——想找回某个开发上下文或产品想法，只能靠记忆一条条翻。

**Orbit** 坚持做减法：不做臃肿的磁盘清理全家桶，也没有反人类的复古皮肤，只把**日常最高频的整理动作**打磨到极致顺手：

1. **一秒检索** —— 按标题、一句话摘要、标签、项目空间极速过滤。
2. **智能总结与打标** —— 把杂乱、英文的新对话一键总结提炼、规范命名并自动打标。
3. **跨项目无损搬家** —— 拖拽整理后支持**一键应用并重启 Antigravity**，彻底解决运行中改项目被内存覆盖的问题。

---

## 核心功能

| 模块 | 能力亮点 |
| :--- | :--- |
| **Powertools 同款 Fluent 审美** | `12px` 柔和圆角卡片与克制胶囊标签，自动继承 Antigravity 宿主主题（深/浅色、Warm Paper、Morandi 等）。 |
| **列表 + 看板双视图** | **列表视图**适合日常高频整理、搜索与改名；**看板视图**支持直接把对话卡片跨项目拖拽迁移。 |
| **✨ 智能总结与打标（零额外 API 费用）** | 内置**本地规则秒整理**（离线毫秒级出建议）+ **唤醒当前 Antigravity Agent 深度总结**（复用现有额度，无需额外配置 API Key）。 |
| **完整生命周期管理** | 双击原位改名（告别弹窗）、悬停快捷置顶/取消置顶、归档/恢复（含独立「已归档」视图）、标签面板、项目新建与改名。 |
| **通用可配置命名规范** | 内置 `【分类】标题`、`[Category] Title`、`无前缀纯标签` 三套预设，支持中英文一键切换及“跨项目自动改写前缀”规则（如从孵化池拖入开发项目自动将 `【创意】` 转为 `【开发】`）。 |
| **安全双模执行 + 一键重启** | 改名/置顶/归档支持即时生效；跨项目移动与项目增改先进入待办队列，支持 **「仅排队 · 下次退出应用」** 或 **「应用并重启」**（优雅关闭进程 → 自动 `.bak-*` 备份 → 原子写盘 → 自动重开 Antigravity），并支持一键撤销。 |

---

## 安装与使用

### 方式一：下载压缩包免构建安装（推荐，30 秒搞定）

1. 在 [Releases](../../releases) 下载 **`antigravity-orbit-bundle.zip`**。
2. 直接解压到 `~/.gemini/config/plugins/antigravity-orbit/`（直接使用 Antigravity 内置 `agy-node`，无需电脑单独装 Node）：

   **Windows (PowerShell)：**
   ```powershell
   $dest = "$env:USERPROFILE\.gemini\config\plugins\antigravity-orbit"
   New-Item -ItemType Directory -Force -Path $dest | Out-Null
   tar -xf "antigravity-orbit-bundle.zip" -C $dest
   ```

   **macOS / Linux：**
   ```bash
   mkdir -p ~/.gemini/config/plugins/antigravity-orbit
   unzip -o antigravity-orbit-bundle.zip -d ~/.gemini/config/plugins/antigravity-orbit
   ```

3. 重启 **Antigravity**，在左侧导航栏或侧边面板 `+` 菜单点击 **Orbit**（或在任意对话里说 `Open Orbit conversation workspace`）即可打开。

### 方式二：从源码构建

```bash
git clone https://github.com/2879966312/antigravity-orbit.git
cd antigravity-orbit
npm install
npm test
npm run deploy    # 自动编译并安装到 ~/.gemini/config/plugins/antigravity-orbit
npm run package   # 同时生成 dist/antigravity-orbit-bundle.zip
```

---

## 开源协议

基于 [MIT](./LICENSE) 协议开源，欢迎 Star、Issue 与 PR！
