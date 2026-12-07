# 专注页现代化重构 · 增量 PRD

| 项目信息 | 内容 |
| --- | --- |
| Project | `time_recoder`（仓库 `D:/Code/Project/TimeRecoder`） |
| Language | 中文（与用户反馈一致） |
| Programming Language | 现有栈：Vite + React 18 + TypeScript + 原生 CSS；本增量不新增应用依赖 |
| 变更类型 | 专注页视觉层增量重构（业务逻辑零改动） |
| 依据 | 当前源码 `src/pages/FocusPage.tsx`、`src/App.tsx`、`src/index.css`、`src/components/SoundscapeCard.tsx` + 用户截图 |
| 参考图 | `docs/ui-reference/focus-modern-reference.svg`（主稿，1440×900）<br>`docs/ui-reference/focus-modern-reference.html`（静态视觉稿，便于查看 CSS 层级） |

## 0. 结论摘要

1. **截图为旧构建**：当前 `FocusPage.tsx` 第 186 行已将「今日概览」从左栏外的右栏搬入左卡，两列高度差在代码层已修复；但整体视觉语言（圆环刻度、光晕、青蓝、HUD 网格、终端标签）在现版 CSS 中仍然存在，用户诉求成立。
2. **功能零删减**：以当前源码为准，共提取 19 项页面功能，全部保留；重构只改视觉表达与信息密度。
3. **视觉方向**：Linear / Raycast / Arc 一类现代工具的克制深色语言——中性灰底、单一低饱和强调色、大数字 + 线性进度、扁平分层、统一圆角与间距、无装饰性刻度与光晕。

---

## 1. 当前功能清单与信息层级（源码提取）

### 1.1 功能清单

| # | 区域 | 功能 | 源码依据 | 交互 / 状态 | 级别 |
| --- | --- | --- | --- | --- | --- |
| 1 | 页头 | 标题「专注模式」+ 说明语 | FocusPage 103–108 | 静态 | 保留 |
| 2 | 全局顶栏 | 日期 + 「把时间花在重要的事上」 | App 253–256 | 静态 | 保留 |
| 3 | 全局顶栏 | 当前时刻 `HH:MM` + 秒数（每秒刷新） | App 42–61 | 自动刷新 | 保留 |
| 4 | 全局顶栏 | 今日累计专注读数（从 entries 派生） | App 24–36 | 自动刷新 | 保留 |
| 5 | 全局顶栏 | 自动追踪 pill / 专注中 pill | App 261–271 | 点击跳设置 / 跳专注页 | 保留 |
| 6 | 左卡·计时 | 剩余时间倒计时 `fmtClock(remainSec)` | FocusPage 52–54, 147 | 每秒推进 | P0 |
| 7 | 左卡·计时 | 状态：准备开始 / 专注进行中 / 已暂停 | FocusPage 148 | 随 focus 状态切换 | P0 |
| 8 | 左卡·计时 | 进度 `elapsedSec / (plannedMin*60)` | FocusPage 54 | 连续更新 | P0 |
| 9 | 左卡 | 当前任务：标题、项目色点、项目名、未关联回显 | FocusPage 152–168 | 随关联任务变化 | P0 |
| 10 | 左卡 | 暂停次数回显「· 已暂停 N 次」 | FocusPage 167 | 条件显示 | P1 |
| 11 | 左卡 | 今日专注目标：百分比、进度、分钟/目标、达成文案 | FocusPage 46–50, 171–184 | 派生 | P0 |
| 12 | 左卡 | 今日概览四项：专注时长、完成专注、待办剩余、日期 | FocusPage 187–207 | 派生 | P0 |
| 13 | 左卡 | 专注守护提示：干扰次数 + 最近命中词 | FocusPage 61–64, 209–215 | 条件显示 + toast + 系统通知 | P0 |
| 14 | 左卡 | 开始 / 暂停 / 继续 / 结束 | FocusPage 217–228 | 互斥按钮组 | P0 |
| 15 | 左卡 | 氛围文案（专注中/未开始两态） | FocusPage 230–234 | 随状态切换 | P1 |
| 16 | 左卡 | 到点提示「目标时长已到，可以收尾了」 | FocusPage 277–282 | `elapsedSec >= plannedMin*60` | P1 |
| 17 | 右卡 | 预设时长 25/50/90（设置项 `focusPresets`） | FocusPage 22–32, 242–252 | focus 存在时禁用 | P0 |
| 18 | 右卡 | 关联任务分组选择 + 自由专注 + 完成自动标记提示 | FocusPage 40–44, 76–99, 254–266 | focus 存在时禁用 | P0 |
| 19 | 右卡 | 环境音：6 场景、播放/暂停、音量、状态回显与持久化 | SoundscapeCard 全文件 | 实时合成、离线 | P0 |
| 20 | 右卡 | 日程入口「看看今天的日程安排」 | FocusPage 271–273 | 跳转 schedule tab | P1 |
| 21 | 全局侧栏 | 导航、项目列表、新建/编辑/删除、设置、本地存储说明 | App 195–249 | 保留 | 保留 |

### 1.2 信息层级

```text
专注页
├─ 全局框架
│  ├─ 侧栏：品牌 / 七项导航 / 项目列表 / 设置
│  └─ 顶栏：日期标语 / 时钟 / 今日专注累计 / 自动追踪|专注中
├─ 页头：专注模式 + 一句话说明
└─ 双列工作区（grid, align-items: stretch）
   ├─ 主列 · 计时与状态（最高优先级）
   │  ├─ 剩余时间 + 状态 + 进度
   │  ├─ 当前任务
   │  ├─ 今日专注目标
   │  ├─ 今日概览（4 项，唯一位置）
   │  ├─ 守护提示（条件）
   │  ├─ 开始 / 暂停 / 继续 / 结束
   │  └─ 氛围文案
   └─ 副列 · 开始前配置与辅助
      ├─ 时长设置：预设 + 关联任务
      ├─ 环境音：场景 + 播放 + 音量
      └─ 日程入口
```

**状态机**：`idle（未开始）` → `running（segmentStartAt ≠ null）` ↔ `paused（segmentStartAt === null，累计 pauseCount）` → `completed（elapsedSec ≥ plannedMin*60）` / `aborted（手动结束）`；守护命中为与上述状态并行的条件提示，不拦截操作。

**关键派生公式（保持不变）**：

- `totalSec = (focus ? focus.plannedMin : preset) * 60`；`remainSec = max(0, totalSec - elapsedSec)`；`progress = min(1, elapsedSec / totalSec)`
- `todayFocusSec = entries.filter(startAt ≥ todayStart && category === 'focus').sum(durationSec)`
- `todaySessions = sessions.filter(startAt ≥ todayStart && status === 'completed').length`
- `goalProgress = min(1, todayFocusSec / (dailyGoalMin*60))`，`dailyGoalMin` clamp 到 `[10, 1440]`，默认 120

---

## 2. 用户对旧视觉的具体不满（源码对照）

| # | 不满点 | 当前源码证据 | 用户诉求 | 参考图处理 |
| --- | --- | --- | --- | --- |
| 1 | 左右列高度不齐、留白 | 用户截图右列底部明显空白；源码第 186 行注释表明已搬移今日概览，需复核当前构建 | 不要无意义空块 | 两列严格等高（参考图均 660px / 底边 y=838），右列三段内容自然填满 |
| 2 | 大圆环计时器 | `ring` SVG：双层刻度盘、四方位主刻度、十字准星、主轨道、光弧、弧端点光点（112–145 行） | 图形老土 | 88px 大数字 + 504×4px 线性进度，无圆环、无刻度 |
| 3 | 终端 / 仪器感 | `strokeDasharray` 刻度、`page-head::after` 刻度线、`--grid` HUD 网格、`SYS · ONLINE`、`SEC 36`、大量 uppercase mono 小字 | 老土 | 全部移除；标签改常规中文大小写，正文统一 sans |
| 4 | 渐变光晕与辉光 | `focus-hero::before` radial-gradient、`drop-shadow` 光弧、`text-shadow` 计时器光晕、`--accent-glow/-halo/-wash` | 廉价感 | 零 glow；仅 1px 描边 + 底色分层建立层次 |
| 5 | 过重边框与装饰角 | `.card::after` bracket 双角、多层 border、12/14px 混合圆角 | 老土 | 统一 16px 圆角、1px 细描边、无角标 |
| 6 | 青蓝高饱和点缀 | `--accent: oklch(83% 0.082 205)` 青蓝 + cyan 别名 + 多层亮度变体 | 配色老土 | 单一低饱和靛紫 `#8B8AF0`；语义色只用于达成/守护 |
| 7 | 等宽字体滥用 | `font-mono` 用于普通标签、提示、导航副标 | 老土 | 仅数字用 `tabular-nums`，文字统一系统无衬线 |

---

## 3. 现代参考图与设计原则

**路径**

- 主稿：`docs/ui-reference/focus-modern-reference.svg`（1440×900，空闲态，可直接用浏览器打开）
- 辅助稿：`docs/ui-reference/focus-modern-reference.html`（静态视觉稿，含可核查的 CSS token 与间距）

**工具选择说明**：优先保证中文逐字准确与像素级布局可依据。AI 生成图会随机改写中文标签与控件位置，无法作为工程重构依据；ImageGen 还需额度告知与确认，团队内不便取得。故采用任务允许的降级方案：手写 SVG + HTML，并已用无头浏览器渲染核对等-height、文字无重叠、无裁切。

**设计原则**

1. **中性底**：页面 `#15171A`，栏/卡 `#1A1C20` / `#1E2126`，层次靠明度而非色相。
2. **单一强调色**：仅 `#8B8AF0` 一个强调色；绿色仅「已达成」，琥珀仅守护提示。
3. **功能决定图形**：计时用大数字 + 细线性进度；目标用纯色进度条。不为「酷」保留圆环刻度。
4. **扁平但分层**：1px 低对比描边 + 内嵌底色（inset）表示从属关系，不用阴影堆叠。
5. **等高铁律**：主列与副列底边对齐；短列内容用间距自然分配，不留空块。
6. **字阶清晰**：26 页标题 / 16 卡标题 / 14 正文 / 11–12 辅助；数字等宽对齐，文字不用 mono。
7. **控件统一**：10px 控件圆角、16px 卡片圆角、44px 主按钮高度；同一状态的按钮只有一种视觉。
8. **状态可读**：idle / running / paused / 到点 / 守护命中五态均有明确文案与按钮组合，不依赖颜色单独表意。

---

## 4. 需求池与验收标准

### P0 · Must have

| ID | 需求 | 验收标准（可测量） |
| --- | --- | --- |
| P0-1 | 功能零删减 | 第 1.1 节 P0 项逐项可见/可操作；对照表逐条勾验通过 |
| P0-2 | 计时可视化改造 | 专注页 DOM 中无 `ring` 刻度 SVG（无 `strokeDasharray` 刻度、准星、端点光点）；大数字 + 线性进度；进度与 `elapsedSec/plannedMin` 偏差 < 1s |
| P0-3 | 两列等高 | 1440×900 下左右列底边差 ≤ 8px；任一列底部无 > 24px 的空白区；「今日概览」在左卡且全页仅出现一次 |
| P0-4 | 色彩收敛 | 专注页相关 CSS 中无 `drop-shadow` / `text-shadow` 辉光、无 `radial-gradient` 氛围底；强调色仅 1 个色值；语义色仅用于守护与达成 |
| P0-5 | 去除装饰 | 专注页无 HUD 网格背景、无 bracket 角标、无 uppercase mono 装饰标签（`DAILY GOAL`、`SYS · ONLINE`、`SEC xx` 等） |
| P0-6 | 五态完整 | idle/running/paused/到点/守护命中五态文案与按钮组合正确；暂停次数与最近干扰词正确回显 |
| P0-7 | 设置行为不变 | focus 存在时预设与关联任务禁用；自由专注回显不空白；整段完成自动标记任务语义不变 |
| P0-8 | 环境音可用 | 6 场景可切换、播放/暂停生效、音量可调且刷新后保留、状态文案正确 |

### P1 · Should have

| ID | 需求 | 验收标准 |
| --- | --- | --- |
| P1-1 | 顶栏视觉收敛 | 终端式状态标签移除；时钟为无衬线等宽数字；今日专注读数保留 |
| P1-2 | 按钮层级 | 主操作唯一实心强调按钮；暂停为 ghost；结束为低饱和 danger；同一时刻不出现两个实心主按钮 |
| P1-3 | 响应式 | ≥1440px 无横向滚动；1024px 及以下双列折叠为单列；≤640px 今日概览改 2 列 |
| P1-4 | 可访问性 | 正文/次级文字对比度 ≥ 4.5:1；所有可交互控件有 `aria-label` 或可见文本；键盘 focus-visible 清晰 |

### P2 · Nice to have

| ID | 需求 | 验收标准 |
| --- | --- | --- |
| P2-1 | 克制动效 | 仅 transform/opacity，时长 ≤ 200ms；无发光/扫光动画 |
| P2-2 | 空状态文案 | 无任务、无记录、未达成目标时文案友好且不留空块 |

---

## 5. 明确不改的业务逻辑 / 数据语义

- **Store 与计时**：`startFocus / pauseFocus / resumeFocus / finishFocus / tickFocus` 行为、`segmentStartAt === null` 表示暂停、`plannedMin*60` 与 `elapsedSec` 语义、全局每秒 tick 与到点自动完成逻辑（App 95–111 行）全部不变。
- **完成语义**：`finishFocus('completed')` / `('aborted')` 区分、整段完成自动标记关联任务完成、重复通知锁不变。
- **设置项**：`focusPresets`、`dailyFocusGoalMin`（clamp 10–1440，默认 120）、`ambientScene`、`ambientVolume` 的 key、默认值与持久化不变。
- **统计派生**：`useTodayStart`、entries 的 `category === 'focus'` 过滤、sessions 的 `status === 'completed'` 过滤、待办 `status !== 'done'` 计数、`fmtClock / fmtDuration / fmtDate` 输出格式不变。
- **专注守护**：`useFocusGuard` 命中后的 toast 与 `window.electronAPI.notify` 调用、非拦截式提醒机制不变。
- **环境音**：`ambientEngine` 的 Web Audio 实时合成、离线可用、场景无缝切换、音量持久化不变。
- **全局能力**：系统托盘 / 全局快捷键、自动追踪、Obsidian 日志、Electron 通知、Dexie schema 与本地存储范围不变。
- **边界**：不做云同步、不新增应用依赖、不改其他页面功能、不提交 Git；本 PRD 与参考图仅写入 `docs/`。

---

## 6. 参考图 vs 当前实现差异表

| 维度 | 当前实现 | 参考图 | 变更原因 |
| --- | --- | --- | --- |
| 计时图形 | 260 视口双层刻度圆环 + 光弧 + 端点光点 | 88px 大数字 + 504×4px 线性进度 + 0% | 功能等价，去除老土仪器图形 |
| 状态表达 | mono uppercase 小字 + 字距 | 常规 12px 中文 chip「准备开始」 | 可读性、去终端感 |
| 今日目标 | 渐变填充 + 发光 tip 圆点 | 纯色填充、无 tip 光点 | 去光晕、视觉克制 |
| 今日概览 | 源码已移入左卡（截图为旧版右栏） | 左卡固定 4 列，与右侧内容底边齐平 | 消除高度差与空白 |
| 卡片边框 | bracket 角标 + 多层 border + 混合圆角 | 无角标、1px 细描边、统一 16px 圆角 | 现代扁平分层 |
| 内容区背景 | 36px HUD 网格 + 径向氛围光 | 纯色 `#15171A` | 去装饰、减轻视觉噪声 |
| 强调色 | 青蓝 cyan + 多亮度/透明度变体 | 单一低饱和靛紫 `#8B8AF0` | 现代工具配色语言 |
| 预设按钮 | 12px 圆角 + 外发光激活态 | 10px 圆角 + 细描边 + 14% 底色 | 收敛激活态表达 |
| 环境音 | 发光播放圆钮 + 动态声波条 | 实心圆钮 + 静态波形 | 去发光、降低持续动效 |
| 顶栏 | `SYS · ONLINE` / `SEC 36` / mono 标签 | 常规 pill「今日专注 2h11m」「自动追踪中」 | 去终端仪表感 |

---

## 7. Open Questions

1. 强调色是否全局推广到其他页面？建议先在专注页验证，再决定是否统一替换全应用 `--accent`（会影响视觉一致性，需单独排期）。
2. 用户截图为旧构建；建议任务 #4 回归时补一张当前构建的 1440×900 截图，确认高度差现象是否已消失。
3. 是否需要补一张「运行中 / 暂停 / 守护命中」状态参考图？建议列为 P1，当前主稿以空闲态覆盖全部控件布局。
