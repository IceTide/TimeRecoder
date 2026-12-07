# 专注页现代化重构 · 架构设计与任务分解

> 类型：视觉层增量重构设计（业务逻辑零改动） · 版本：v1.0
> 依据：`docs/focus-modern-prd.md` v1.0 + `docs/ui-reference/focus-modern-reference.svg` / `.html` / `.png`（1440×900）
> 当前实现：`src/pages/FocusPage.tsx`、`src/index.css`、`src/components/SoundscapeCard.tsx`、`src/App.tsx`
> 说明：**本文档只做设计，不改代码、不提交 Git**；Mermaid 图内嵌于本文，不改动 `docs/class-diagram.mermaid` / `docs/sequence-diagram.mermaid`（其属于上一轮改造）。

---

## 0. 现状核实（设计前置）

| 核实项 | 结论 | 证据 |
|---|---|---|
| 用户截图为旧构建 | ✅ 属实。当前 `FocusPage.tsx:186-207` 已将「今日概览」移入左卡；`.focus-wrap` 已有 `align-items:stretch` | `FocusPage.tsx:110,187`；`index.css:391` |
| 圆环、光晕、HUD 网格、bracket 仍在现版 CSS | ✅ 属实 | `index.css:112-145`（ring SVG）、`392-402`（radial-gradient）、`249-256`（36px 网格）、`298-306`（`.card::after` 角标） |
| 强调色为青蓝 oklch | ✅ 属实，且 `--cyan` 为其别名 | `index.css:25-32,75` |
| `.ring` 仅专注页使用 | ✅ 全局仅 `FocusPage.tsx` 出现；可安全从 DOM 移除 | Grep 结果：`index.css:403-414`、`FocusPage.tsx:112-149` |
| `SoundscapeCard` 仅专注页使用 | ✅ 可安全用 `.focus-page` 作用域覆盖其样式 | Grep 结果：仅 `FocusPage.tsx:8,269` 引用 |
| `.focus-mode` 仅在专注**进行中**挂到 App 根节点 | ✅ `App.tsx:193`：`focus ? 'focus-mode' : ''`，**不能**用它做专注页样式作用域 | `App.tsx:193` |
| PRD 功能项数量 | 摘要写「19 项」，1.1 表格实际列 **21 行** | 本文按 **21 项**逐条追溯（见 3.5） |

**作用域结论**：以 `FocusPage` 根节点新增 `className="page focus-page"` 作为唯一样式作用域锚点；`.focus-mode` 保持原语义不动。

---

## 1. 实现方案总览与关键取舍

### 1.1 总体思路

采用 **「局部 token 主题 + DOM 结构替换 + 覆盖层收口」** 的纯前端视觉重构：

1. **主题层**：在 `.focus-page` 上定义一套 `--focus-*` 局部 token；同时在该作用域内把 `--accent` 等别名**局部映射**到新token，使内部复用组件（`GroupedSelect` / `SoundscapeCard` 大量使用 `var(--accent)`）自动一致，而**全局 `:root` 与其他页面零改动**。
2. **结构层**：删除计时 SVG 圆环，换成「状态 chip + 大数字 + 4px 线性进度」；保留全部数据与事件绑定，仅换 DOM 与 class。
3. **覆盖层**：在 `src/index.css` **末尾**新增一个 `.focus-page` 作用域覆盖块，统一中和旧 `.ring` / `.goal-*` / `.card::after` / `.content` 网格 / mono uppercase；靠源序 + 作用域优先级取胜，不逐条改写旧规则。

### 1.2 关键取舍表

| # | 议题 | 取舍 | 理由 |
|---|---|---|---|
| 1 | 强调色 | 新增 `--focus-accent:#8B8AF0`；**不全局替换** `--accent`，仅在 `.focus-page` 内做局部映射 | 遵守范围红线；`GroupedSelect`/`SoundscapeCard` 无需改 JSX 即可跟随新色 |
| 2 | 计时图形 | 删 `ring` SVG 与 `R/C/arcTipX/arcTipY` 纯视觉变量 → 88px 数字 + 504×4px 线性进度 | 功能等价；`fmtClock(remainSec)` 与 `progress=elapsedSec/totalSec` 完全不变 |
| 3 | 高度对齐 | 不用固定 `height:660px` 硬撑；左卡自然高度，右栏 `justify-content:space-between` + 日程按钮 `margin-top:auto` | 内容驱动，字体/数据变化时仍底边对齐，不会出现空块 |
| 4 | 顶栏 | P1 低风险收敛：移除装饰性 `SYS · ONLINE`，pill 化状态标签；**ClockTag 双字段结构与取值不变** | 数字语义红线；改动仅样式 + 一行 JSX 文案 |
| 5 | 秒数文案 | `SEC 36` → `:36` 列为 **P1 可选**，不改 `ClockTag` 组件结构与数值 | 纯展示格式变更；若团队判定超范围，保留原文案仅换字体亦满足 P1-1 |
| 6 | 环境音波形 | 移除 `.sound-wave.on i` 的 height 动画，改静态条 | 参考图为静态波形；符合 P2-1「克制动效」方向且降低持续重绘 |
| 7 | 依赖 / 数据 / 逻辑 | **零新增依赖、零 store 改动、零 schema 改动、零设置 key 改动** | PRD 第 5 节红线；实现失败可整文件回退 |
| 8 | 覆盖层位置 | 放在 `index.css` 最末尾，并在覆盖层**内部自带** 1024/640 断点 | 旧媒体查询在文件中段；若覆盖层在前会被反向覆盖，故置末尾并自带响应式 |

### 1.3 架构模式与红线

- 仍为 **React 18 + TypeScript + 原生 CSS + Zustand 单向数据流**；本次不引入 CSS-in-JS、Tailwind、UI 库。
- **不改**：`startFocus/pauseFocus/resumeFocus/finishFocus/tickFocus`、`segmentStartAt===null` 语义、`finishFocus('completed'|'aborted')`、整段完成自动标记、全局每秒 tick 与到点自动完成、`focusPresets`/`dailyFocusGoalMin`(clamp 10–1440, 默认 120)/`ambientScene`/`ambientVolume` 的 key 与持久化、`useTodayStart`、entries/sessions 过滤口径、`fmtClock/fmtDuration/fmtDate`、`useFocusGuard` 回调与通知、`ambientEngine`、Dexie schema、系统托盘/快捷键/自动追踪/Obsidian。
- **不做**：云同步、新增依赖、其他页面改造、全局 `--accent` 替换、Git 提交。

---

## 2. 文件列表（相对路径 + 改什么）

> 标记：**必改** = P0 必须动；**可选** = P1 条件动；**只读** = 核对/回归，不改。

| 文件 | 标记 | 改什么 | 归属任务 |
|---|---|---|---|
| `src/pages/FocusPage.tsx` | **必改** | 根节点加 `focus-page`；删除 `<div className="ring">` 整块及 `R/C/arcTipX/arcTipY`；新增计时块/chip/状态文案；当前任务、今日目标、今日概览、守护提示换 class 与文案；按钮组按五态重排；到点提示 class 化 | T01/T02/T03/T04/T05 |
| `src/index.css` | **必改** | 文件末尾新增「专注页现代覆盖层」：局部 token、`--accent` 局部映射、计时块/进度/目标/概览/按钮/右栏/环境音样式、旧样式中和、响应式断点 | T01/T02/T03/T04/T05 |
| `src/components/SoundscapeCard.tsx` | **必改** | 状态文案 `PLAYING/STANDBY` → `播放中/待机`；波形改静态；音量区补百分比文本；class 微调（不碰 `ambientEngine` 调用与设置读写） | T04 |
| `src/App.tsx` | **可选** | ① `.content` 加 `content-focus`（当 `tab==='focus'`）——**P0 必需**用于去网格；② P1：移除 `sys-tag`、状态标签 pill 化、时钟去 mono | T01 / T05 |
| `docs/ui-reference/focus-modern-reference.html/.svg/.png` | 只读 | 设计依据，不改 | — |
| `src/store/useStore.ts`、`src/utils/ambientSound.ts`、`src/hooks/useFocusGuard.ts`、`src/db/database.ts`、`src/utils/time.ts`、`src/components/GroupedSelect.tsx` | 只读 | 业务逻辑红线，禁止改动 | — |

**新增文件**：无（设计文档本身除外）。

---

## 3. 组件 / 结构设计

### 3.1 DOM 层级总览

```text
div.focus-page                          ← 唯一作用域锚点（原 className="page" 追加）
├─ div.page-head                        ← 保留；::after HUD 刻度线由覆盖层隐藏
│  ├─ div.page-title  「专注模式」
│  └─ div.page-desc
├─ div.focus-wrap                       ← grid 1.05fr .95fr → 560fr 528fr, gap 24, align-items:stretch
│  ├─ section.card.focus-hero           ← 左卡；删除 ::before 径向光晕 / ::after bracket
│  │  ├─ div.status-row                 ← 【新】状态行
│  │  │  ├─ span.status-chip            ← 准备开始 / 专注进行中 / 已暂停 / 目标已到
│  │  │  └─ span.timer-estimate         ← 预计 N 分钟
│  │  ├─ div.timer-block                ← 【新】替代 .ring
│  │  │  ├─ div.timer-label             ← 剩余时间
│  │  │  ├─ div.timer-value             ← fmtClock(remainSec)，88px
│  │  │  ├─ div.timer-track             ← 4px，> div.timer-fill（width=progress*100%）
│  │  │  │                                └ i.timer-marker（进度头 6px 圆点）
│  │  │  └─ div.timer-pct               ← 右对齐百分比
│  │  ├─ div.focus-current              ← 56px 内嵌块（原 .focus-current-task）
│  │  │  ├─ span.current-target         ← 【新】CSS 小圆环，禁用 .ring 名
│  │  │  └─ div.current-text
│  │  │     ├─ span.current-label       ← 当前任务
│  │  │     ├─ span.current-title       ← 标题 / 自由专注·未关联任务
│  │  │     └─ span.current-project     ← 色点 + 项目名（条件）
│  │  │  └─ span.current-pause          ← · 已暂停 N 次（条件）
│  │  ├─ div.focus-goal                 ← 今日专注目标（原 .goal-block）
│  │  │  ├─ div.goal-head: span.goal-label + b.goal-pct
│  │  │  ├─ div.goal-bar > i.goal-fill  ← 6px 纯色（删除 .goal-tip）
│  │  │  └─ div.goal-read: span.goal-now + span.goal-state（已达成·保持 / 继续专注）
│  │  ├─ div.focus-divider
│  │  ├─ div.focus-overview             ← 今日概览（全页唯一，左卡内）
│  │  │  ├─ div.overview-title          ← 图标 + 今日概览
│  │  │  └─ div.overview-stats          ← 4 列：专注时长/完成专注/待办剩余/日期
│  │  ├─ div.guard-alert                ← 条件：守护命中（原 .focus-guard-alert）
│  │  ├─ div.focus-controls             ← 五态按钮组（见 §5）
│  │  └─ div.focus-ambient-note         ← margin-top:auto；氛围文案
│  └─ div.focus-side                    ← flex column, gap 16, space-between
│     ├─ section.card.settings-card     ← 时长设置
│     │  ├─ div.card-title / div.card-sub
│     │  ├─ div.setting-section > div.section-label + div.preset-list
│     │  │  └─ button.preset.active（focus 存在时 disabled）
│     │  └─ div.setting-section > div.section-label + GroupedSelect + div.setting-hint
│     ├─ SoundscapeCard → section.card.soundscape-card
│     │  ├─ div.soundscape-head: div.card-title + span.sound-state（待机/播放中）
│     │  ├─ div.scene-grid > button.scene-btn ×6（2 行 ×3）
│     │  ├─ div.soundscape-controls
│     │  │  ├─ button.sound-play
│     │  │  ├─ div.sound-wave > i ×5（静态）
│     │  │  └─ div.sound-volume: input[type=range] + span.sound-volume-pct
│     │  └─ div.soundscape-now
│     └─ button.ghost.focus-schedule-btn ← margin-top:auto；日程入口
└─ div.focus-done-hint                  ← 条件：到点提示（原内联 style）
```

### 3.2 左卡 · 计时展示块（核心改造）

- **状态行**：`status-row` 左右分布；`status-chip` 为 26px 高胶囊，灰底常规中文，不用 mono/uppercase；右侧 `timer-estimate` 为 11px 弱化文字，值取 `focus ? focus.plannedMin : preset`。
- **计时块**：`timer-label` 11px「剩余时间」；`timer-value` 88px / 500 字重 / `tabular-nums` / `letter-spacing:-3px`；下方 `timer-track` 4px 高、宽度撑满左卡内容区（1440 下约 504px），`timer-fill` 用单一 `--focus-accent` 纯色，`timer-marker` 为进度头 6px 圆点；`timer-pct` 11px 右对齐（显示 `Math.round(progress*100)%`）。
- **数据不变**：`totalSec/remainSec/progress` 三行公式原样保留；仅删除 `R/C/arcTipX/arcTipY` 四个纯绘图变量。
- **当前任务块**：56px 内嵌条，`current-target` 用 `border:1.5px solid var(--focus-accent)` + `::after` 实心点实现，**不要复用 `.ring` 类名**（避免继承旧圆环样式）。

### 3.3 左卡 · 今日目标 / 今日概览 / 守护提示

- **今日目标**：`goal-head` 13px「今日专注目标」+ 强调色百分比；`goal-bar` 6px 纯色填充（**删除 `.goal-tip` 元素与渐变/发光**）；`goal-read` 左侧 `<b>131</b> / 120 分钟`、右侧达成文案（绿色 `已达成 · 保持` 或弱化 `继续专注`）。
- **今日概览**：去掉旧的外框背景（`background:var(--bg-deep)` + border），改为「分隔线 + 标题 + 4 列网格」；每列左侧 1px 分隔线（首列无），`span` 11px / `strong` 16px `tabular-nums`，专注时长值用强调色。四项取值与 `fmtDuration(todayFocusSec)` / `todaySessions` / 待办数 / `fmtDate(Date.now(),'M月d日')` 完全一致。
- **守护提示**：36px 琥珀 pill，文案 `本次专注已检测到 N 次干扰 · 最近：<词>`；条件仍为 `guard.distractionCount > 0`；toast 与 `window.electronAPI.notify` 调用不改。

### 3.4 右栏 · 配置 / 环境音 / 日程

- **时长设置卡**：1440 下高约 316px；`preset-list` 3 列，按钮 52px 高、18px 数字 + 10px「分钟」；激活态 = 14% 强调底色 + 1px 强调描边，**无 box-shadow 光环**；focus 存在时 `disabled` 保持。
- **关联任务**：`GroupedSelect` 触发器覆盖为 44px 高、内嵌底色、10px 圆角、14px 常规字体；占位/自由专注回显与 `formatSelectedValue` 逻辑不动；提示文案保留「完成整段专注将自动标记任务为完成」，可补第二行「预设时长可在「设置」中自定义」（P1 文案）。
- **环境音卡**：1440 下高约 264px；场景 2×3 网格、每格 52px；状态胶囊中文「待机 / 播放中」；播放钮 34px 实心圆；波形 5 根静态条；音量区 `input[type=range]` 保留原生可访问性（`aria-label="音量"` 不变），右侧补 `span.sound-volume-pct` 显示 `Math.round(volume*100)%`；`soundscape-now` 文案「已选择 · 雨声 / 正在播放 · 雨声」保留。
- **日程入口**：48px 高 ghost 按钮，`margin-top:auto` 贴右栏底部，文案与 `onGoSchedule` 不变。

### 3.5 21 项功能追溯表（防遗漏）

| # | 功能 | 新归属 DOM | 保留要点 |
|---|---|---|---|
| 1 | 页头标题+说明 | `.page-head` | 文案不变，`::after` 隐藏 |
| 2 | 顶栏日期+标语 | App `.today-label` | 不动 |
| 3 | 顶栏时钟 | `ClockTag`（P1 仅样式） | 双字段与取值不变 |
| 4 | 顶栏今日专注读数 | `FocusTotalTag`（P1 pill 化） | 派生公式不变 |
| 5 | 自动追踪/专注中 pill | App topbar | 点击行为不变 |
| 6 | 剩余倒计时 | `.timer-value` | `fmtClock(remainSec)` |
| 7 | 状态三态 | `.status-chip` | 三态文案 |
| 8 | 进度 | `.timer-fill/.timer-marker/.timer-pct` | `elapsedSec/totalSec` |
| 9 | 当前任务+项目色点+回显 | `.focus-current` | 三分支回显不变 |
| 10 | 暂停次数 | `.current-pause` | 条件显示 |
| 11 | 今日目标 | `.focus-goal` | 百分比/进度/分钟/达成文案 |
| 12 | 今日概览 4 项 | `.focus-overview` | 唯一位置，左卡 |
| 13 | 守护提示 | `.guard-alert` | 次数+最近词+toast+通知 |
| 14 | 开始/暂停/继续/结束 | `.focus-controls` | handler 不变，见 §5 |
| 15 | 氛围文案两态 | `.focus-ambient-note` | 文案不变 |
| 16 | 到点提示 | `.focus-done-hint` | 条件与文案不变 |
| 17 | 预设 25/50/90 | `.preset-list` | focus 时禁用 |
| 18 | 关联任务+自由专注+自动标记提示 | `.setting-section` + GroupedSelect | 语义不变 |
| 19 | 环境音 6 场景/播放/音量/持久化 | `.soundscape-card` | 引擎与设置 key 不变 |
| 20 | 日程入口 | `.focus-schedule-btn` | 跳转不变 |
| 21 | 侧栏导航/项目 CRUD/设置/存储说明 | App `.sidebar` | 不动 |

---

## 4. 样式 token 方案

### 4.1 局部 token 定义（置于 `index.css` 末尾覆盖层）

```css
.focus-page {
  --focus-bg:        #15171A;   /* 页面/内容区 */
  --focus-chrome:    #1A1C20;   /* 顶栏（P1） */
  --focus-surface:   #1E2126;   /* 卡片 */
  --focus-inset:     #191B1F;   /* 内嵌块/下拉 */
  --focus-tile:      #23262B;   /* 预设/场景瓦片 */
  --focus-chip:      #262A31;   /* chip/状态胶囊 */
  --focus-border:      #2A2D33;
  --focus-border-card: #2A2E34;
  --focus-line:        #26292E; /* 分隔线 */
  --focus-track:       #30343A; /* 进度槽 */
  --focus-text:        #EDEEF0;
  --focus-text-2:      #A6ABB3;
  --focus-text-3:      #747A83;
  --focus-text-strong: #F2F3F5;
  --focus-accent:      #8B8AF0; /* 唯一强调色 */
  --focus-accent-soft: rgba(139,138,240,.14);
  --focus-accent-line: rgba(139,138,240,.55);
  --focus-green:  #6FB98F;      /* 仅「已达成」/自动追踪正常态 */
  --focus-amber:  #D6A15C;      /* 仅守护提示 */
  --focus-amber-soft: rgba(214,161,92,.08);
  --focus-amber-line: rgba(214,161,92,.22);
  --focus-r-card: 16px;
  --focus-r-ctl:  10px;
  --focus-r-pill: 999px;
  --focus-font: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;

  /* 局部别名映射：让 GroupedSelect / SoundscapeCard 自动跟随，全局 :root 不变 */
  --accent:      var(--focus-accent);
  --accent-soft: var(--focus-accent-soft);
  --accent-line: var(--focus-accent-line);
  --accent-dim:  var(--focus-accent);
  --accent-deep: var(--focus-accent);
  --accent-wash: var(--focus-accent-soft);
  --font-sans:   var(--focus-font);
  --font-mono:   var(--focus-font); /* 仅本作用域内消除 mono 滥用 */
}
```

> 说明：`--font-mono` 在作用域内映射到 sans 是消除终端感的**低成本兜底**；数字仍统一用 `font-variant-numeric: tabular-nums` 对齐。不引入 Inter 字体文件（避免新增资源依赖），用系统无衬线栈。

### 4.2 尺寸 / 字阶 / 间距清单（1440×900 基准）

| 类别 | Token / 选择器 | 值 |
|---|---|---|
| 颜色 | 页面 / 卡片 / 瓦片 / 内嵌 | `#15171A` / `#1E2126` / `#23262B` / `#191B1F` |
| 颜色 | 强调 / 强调软 / 强调描边 | `#8B8AF0` / `rgba(139,138,240,.14)` / `rgba(139,138,240,.55)` |
| 颜色 | 语义 | 绿 `#6FB98F`（仅达成）/ 琥珀 `#D6A15C`（仅守护） |
| 字号 | 页标题 / 卡标题 / 正文 / 次级 / 辅助 | `26/600` / `16/600` / `14` / `13/12` / `11/10` |
| 字号 | 计时大数字 / 概览数值 / 预设数字 | `88/500` / `16/500` / `18/500` |
| 圆角 | 卡片 / 控件 / 胶囊 | `16px` / `10px` / `999px` |
| 间距 | 内容区内边距 / 双列 gap / 右栏 gap | `32px 48px` / `24px` / `16px` |
| 间距 | 卡片内边距 / 区块间距 | 左卡 `28px 28px 24px`；右卡 `28px`；块间 `20–22px` |
| 进度 | 计时轨道 / 目标条 | `4px` 高 `2px` 圆角 / `6px` 高 `3px` 圆角；宽度撑满（左卡内约 `504px`） |
| 按钮 | 主按钮 / 预设 / 场景 / 播放钮 / chip / pill | `44px` 高 / `52px` / `52px` / `34px` 圆 / `26px` 高 / `28px` 高 |
| 特殊 | 左卡 / 右栏 / 当前任务条 / 守护条 / 日程条 | `660px`（自然高目标）/ `660px`（flex 分配）/ `56px` / `36px` / `48px` |

> 尺寸策略：除「按钮/块高」外不写死整列 `height:660px`；用 `min-height` + `align-items:stretch` + `space-between` 达成参考图比例，避免内容变化时被裁切。

### 4.3 旧样式局部覆盖清单（核心）

| 旧样式 | 症状 | 覆盖方式（均在 `.focus-page` 作用域、文件末尾覆盖层） |
|---|---|---|
| `.ring` / `.ring-center` / `.ring-time` / `.ring-status` | 双层刻度圆环、光弧端点、文字辉光、uppercase mono | JSX 删除整块；覆盖层加 `.focus-page .ring{display:none}` 兜底；新计时块用 `.timer-*` 全新类名 |
| `.focus-hero::before` / `.focus-mode .focus-hero::before` | 径向氛围光晕 | `.focus-page .focus-hero::before{background:none}`；因 `.focus-mode` 规则在文件中段，覆盖层须置于其后 |
| `.card::after`（`.card:not(.stat-card)::after`） | bracket 双角 | `.focus-page .card::after{content:none;display:none}`（同特异度靠源序取胜） |
| `.content` HUD 网格 | 36px 网格背景 | App 给 `.content` 加 `content-focus`；`.content.content-focus{background-image:none;background-color:var(--focus-bg)}` |
| `.page-head::after` | HUD 刻度短线 | `.focus-page .page-head::after{display:none}` |
| `.goal-fill` / `.goal-tip` | 渐变填充 + `box-shadow` 发光 + 发光圆点 | 删 `.goal-tip` 元素；`.focus-page .goal-fill{background:var(--focus-accent);box-shadow:none}` |
| `.goal-label` / `.setting-section-title` / `.focus-current-label` 等 | `DAILY GOAL`、`uppercase mono`、字距 | 统一 `{font-family:var(--focus-font);text-transform:none;letter-spacing:0;font-size:12px}`；文案改中文 |
| `.preset.active` / `.scene-btn.active` | `box-shadow:0 0 0 3px ...` 激活光环 | 覆盖为 `box-shadow:none` + `background:var(--focus-accent-soft)` + `border-color:var(--focus-accent)` |
| `.sound-play` / `.sound-wave.on i` / `.soundscape-led` | 发光圆钮、动态声波、LED 呼吸 | 静态化；`.sound-wave.on i{animation:none}`，播放钮仅保留背景色切换 |
| `.focus-guard-alert` | 用全局 `color-mix` amber | 覆盖背景/描边为 `--focus-amber-soft` / `--focus-amber-line` |
| `.btn-lg` / `.btn.ghost` / `.btn.danger` | 圆角/高度不统一 | 覆盖层统一为 `44px` 高、`10px` 圆角；主按钮实心强调，ghost 透明，danger 低饱和 |

**优先级保障**：覆盖层放 `index.css` 末尾（现有媒体查询之后），并在覆盖层内自带 `@media (max-width:1024px)` / `(max-width:640px)` 规则；作用域选择器 `.focus-page .xxx`（0,2,0+）高于旧单类（0,1,0），特殊同级处靠源序。

### 4.4 响应式的局部覆盖

- `@media (max-width:1024px)`：`.focus-wrap{grid-template-columns:1fr}`；`.focus-side{justify-content:flex-start}`（标签页内可滚动）。
- `@media (max-width:640px)`：`.overview-stats{grid-template-columns:repeat(2,minmax(0,1fr));row-gap:10px}`；`.timer-value{font-size:56px}`；`.timer-track` 宽度 100%；叙事文字不换行溢出。
- 侧栏 1100px 折叠沿用现有规则，不动。

---

## 5. 状态设计（五态）

### 5.1 五态呈现表

| 状态 | 触发条件 | chip 文案 | 大数字/进度 | 提示 | 按钮组合 |
|---|---|---|---|---|---|
| **idle** | `!focus` | 准备开始 | `fmtClock(preset*60)`；进度 0% | 氛围文案 idle 版；到点提示不显示 | `[▶ 开始专注]`（实心强调，44px） |
| **running** | `focus && focus.segmentStartAt !== null` | 专注进行中 | 倒计时推进；进度实时 | 氛围文案 running 版；守护命中时叠加琥珀条 | `[‖ 暂停]`（ghost） + `[■ 结束]`（低饱和 danger） |
| **paused** | `focus && focus.segmentStartAt === null` | 已暂停 | 数字/进度冻结；当前任务行显示「· 已暂停 N 次」 | 守护条按计数保留 | `[▶ 继续]`（实心强调） + `[■ 结束]`（danger） |
| **到点** | `focus && focus.elapsedSec >= focus.plannedMin*60` | 目标已到 | 显示 `00:00`，进度 100% | 绿色 `.focus-done-hint`「目标时长已到，可以收尾了」；App 自动完成逻辑不变 | 保持 running/paused 的按钮组（该态短暂，随后由 App 自动 `finishFocus('completed')`） |
| **守护命中** | `guard.distractionCount > 0`（与上述状态**并行**） | 不改 chip | 不影响 | `.guard-alert` 琥珀条「本次专注已检测到 N 次干扰 · 最近：<词>」；toast + 系统通知不变 | 不拦截任何按钮 |

### 5.2 按钮层级（P1-2）

- 任一时刻**只有一个实心强调按钮**：idle → 开始；paused → 继续；running → 无实心主按钮（暂停为 ghost）。
- 结束按钮始终为低饱和 danger（描边 + 透明底），不抢主操作。
- 进度条与 chip 不依赖颜色单独表意（均有文字）。
- 所有按钮保留 `aria-label` 或可见文本；focus-visible 用 `outline:2px solid var(--focus-accent-line)`。

### 5.3 状态转换图

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> running: startFocus(preset, taskId)
    running --> paused: pauseFocus()
    paused --> running: resumeFocus()
    running --> completed: elapsedSec >= plannedMin*60 (App 自动 finishFocus('completed'))
    running --> aborted: finishFocus('aborted')
    paused --> aborted: finishFocus('aborted')
    completed --> [*]
    aborted --> [*]
    note right of running
      守护命中为并行条件提示
      不拦截以上任何转换
    end note
```

---

## 6. 有序任务列表（供工程师直接执行）

> 共 5 个任务，按模块/层次分组；T02–T04 仅依赖 T01，可并行推进；T05 负责集成与回归。

### T01 · 样式基座与作用域（P0）

- **依赖**：无
- **文件**：`src/index.css`（末尾新增覆盖层 + token）、`src/pages/FocusPage.tsx`（根节点加 `focus-page`）、`src/App.tsx`（`.content` 加 `content-focus`）
- **动作**：落 §4.1 token 与局部别名映射；加 `.content.content-focus` 去网格；加 `.focus-page .card::after{content:none}` 与 `.focus-page .page-head::after{display:none}`；在覆盖层内预置 1024/640 断点。
- **验收**：DevTools computed 检查 `.focus-page` 上 `--accent ≈ rgb(139,138,240)`，其他页面仍为原 oklch；专注页内容区 `background-image:none`；卡片无 bracket 角标；`:root` 未改。

### T02 · 计时块 + chip + 五态按钮（P0）

- **依赖**：T01
- **文件**：`src/pages/FocusPage.tsx`（计时区与控制区）、`src/index.css`
- **动作**：删 ring SVG 与 `R/C/arcTip*`；新增 `status-row/timer-*`；按钮按 §5 重排；到点提示改 `.focus-done-hint` class（文案不变）。
- **验收**：DOM 中无 `strokeDasharray` / 计时 `<circle>` / `drop-shadow`；大数字 88px；进度宽度与 `elapsedSec/totalSec` 偏差 <1s；五态文案与按钮组合逐项通过；`startFocus/pauseFocus/resumeFocus/finishFocus` 调用签名未改。

### T03 · 左卡信息区（P0）

- **依赖**：T01
- **文件**：`src/pages/FocusPage.tsx`、`src/index.css`
- **动作**：当前任务行改 `.focus-current` + `.current-target`；今日目标去 `.goal-tip`/渐变/发光并改中文标签；今日概览改 `divider + 4 列`；守护提示改 `.guard-alert`。
- **验收**：「今日概览」全页仅 1 次且在左卡；4 项数值与派生一致；目标百分比/达成文案正确；无 `DAILY GOAL`、`SEC xx` 等 uppercase mono；守护次数与最近词正确回显。

### T04 · 右栏配置 + 环境音（P0）

- **依赖**：T01
- **文件**：`src/pages/FocusPage.tsx`、`src/components/SoundscapeCard.tsx`、`src/index.css`
- **动作**：预设/关联任务样式收敛（禁用态保持）；环境音状态中文化、波形静态化、音量百分比；`GroupedSelect` 触发器在 `.focus-page` 内覆盖为 44px/10px。
- **验收**：focus 存在时预设与关联任务禁用；自由专注回显不空白；完成自动标记提示保留；6 场景可切换、播放/暂停生效、音量刷新后保留；状态文案正确。

### T05 · 顶栏 P1 + 响应式 + 回归（P0 验收 / P1 改动）

- **依赖**：T01、T02、T03、T04
- **文件**：`src/App.tsx`、`src/index.css`、`src/pages/FocusPage.tsx`
- **动作**：移除 `SYS · ONLINE`；`clock-tag`/`focus-total-tag`/`running-pill`/`auto-pill` 去 mono/发光、pill 化；`SEC 36 → :36`（P1 可选）；补 1024/640 断点细节；按 21 项追溯表逐条勾验。
- **验收**：1440×900 两列底边差 ≤8px、底部无 >24px 空块；1024px 折叠单列；640px 概览 2 列；ClockTag 数值语义不变；P0-1～P0-8 全通过。

### 6.1 任务依赖图

```mermaid
graph LR
  T01[T01 样式基座与作用域] --> T02[T02 计时块/chip/五态按钮]
  T01 --> T03[T03 左卡信息区]
  T01 --> T04[T04 右栏与环境音]
  T02 --> T05[T05 顶栏P1+响应式+回归]
  T03 --> T05
  T04 --> T05
```

---

## 7. 风险与回退

| 风险 | 等级 | 缓解措施 |
|---|---|---|
| **功能遗漏** | 高 | §3.5 的 21 项追溯表逐条勾验；T02–T04 禁止改事件 handler 与派生公式；T05 做功能回归（开始/暂停/继续/结束/预设/关联/环境音/日程） |
| **旧 CSS 反向覆盖** | 高 | 覆盖层置于 `index.css` 末尾且在覆盖层内自带断点；用 `.focus-page` 作用域提高特异度；DevTools computed 逐项核对 `box-shadow`/`background-image`/`font-family` |
| **两列高度不齐 / 空块** | 中 | 不用固定 `height:660px`，改用 `stretch + space-between + margin-top:auto`；1440/1280/1024 三档量测底边差 |
| **响应式溢出** | 中 | 大数字在 ≤640px 降到 56px；网格列用 `minmax(0,1fr)`；长标题 `text-overflow:ellipsis`；`content` 保持 `overflow-y:auto` |
| **参考图还原度** | 中 | 以 `.html` 的 token 数值为准逐项对齐；注意参考图数据（131/120 分钟、2h11m）仅为示例，**不得硬编码**，一律用实时派生值 |
| **副作用外溢到其他页** | 中 | 所有新样式限定 `.focus-page`；`--accent` 局部映射仅在该作用域；`App.tsx` 只对 `.content` 加条件 class，不改 `:root` |
| **`.focus-mode` 处于激活态时样式冲突** | 中 | `.focus-mode` 会覆写 `--bg/--grid` 等；`.focus-page` 的局部 token 位于元素自身，优先级高于祖先继承；`.focus-mode .focus-hero::before` 由覆盖层显式 `background:none` 中和 |
| **环境音/守护误改** | 低 | `SoundscapeCard` 仅改展示文案与静态样式；`useFocusGuard`/`ambientEngine`/设置 key 列入只读清单 |

**回退方案**：本轮只触及 4 个文件、无新增依赖、无 schema/数据迁移。任一验收失败时，按文件粒度使用版本控制恢复到改动前版本（**设计阶段不提交 Git**；由工程师在实现阶段自行管理本地变更）。若仅需临时回退视觉：`--accent` 局部映射与覆盖层均集中在 `.focus-page` 末尾块，移除该块即可恢复旧样式（同时需恢复 JSX 的 ring 块）。

---

## 8. P0 / P1 / P2 边界

### P0 · 必做（本轮必须交付）

1. **功能零删减**：§3.5 表 21 项全保留，逐条勾验。
2. **计时可视化改造**：删 `ring` 刻度 SVG，大数字 + 线性进度；进度与 `elapsedSec/plannedMin` 偏差 <1s。
3. **两列等高**：1440×900 底边差 ≤8px，无 >24px 空块；今日概览唯一且在左卡。
4. **色彩收敛**：专注页无 `drop-shadow`/`text-shadow`/`radial-gradient`；强调色仅 `#8B8AF0`；语义色仅守护/达成。
5. **去装饰**：无 HUD 网格、无 bracket、无 uppercase mono 装饰标签。
6. **五态完整**：idle/running/paused/到点/守护命中文案与按钮组合正确。
7. **设置行为不变**：focus 存在时禁用预设/关联任务；自由专注回显不空白；自动标记语义不变。
8. **环境音可用**：6 场景、播放/暂停、音量持久化、状态文案正确。
9. **作用域安全**：不改全局 `--accent`、不改 store/timer/schema/设置 key、不新增依赖。

### P1 · 条件做（低风险、时间允许则做）

- 顶栏视觉收敛：移除 `SYS · ONLINE`、去 mono/发光、pill 化；`SEC 36 → :36`（若团队判定为数值语义变更则保留原文案）。
- 按钮层级：唯一实心主按钮、ghost 暂停、低饱和 danger 结束。
- 响应式：1024 单列、640 概览 2 列与字号下调。
- 可访问性：对比度 ≥4.5:1、控件可聚焦、focus-visible 清晰。
- 文案补充：关联任务第二行提示「预设时长可在「设置」中自定义」；氛围文案两态沿用原文。
- 静态波形：移除环境音波形动画。

### P2 · 不做（本轮明确排除）

- 全局替换 `--accent` / 统一其他页面配色（需单独排期）。
- 新增「运行中 / 暂停 / 守护命中」状态参考图。
- 额外的动效增强或空状态文案精修（PRD P2-1/P2-2 本轮不安排）。
- 云同步、新依赖、其他页面改造、Dexie schema 变更、业务逻辑调整、Git 提交。
