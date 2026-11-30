# UI/UX 改造架构设计与任务分解

> 类型：增量改造系统设计 · 版本：v1.0 · 依据：`docs/ui-ux-refresh-prd.md` v1.2
> 适用范围：TimeRecoder 桌面端（Electron + React 18 + TypeScript + 原生 CSS + Zustand + Dexie）
> 说明：本文档只做设计，不含代码改动；Mermaid 源另存于 `docs/class-diagram.mermaid`、`docs/sequence-diagram.mermaid`。

---

## 0. 代码现状核实（对照团队理解）

| 团队理解 | 核实结果 | 证据位置 |
|---|---|---|
| `electron/main.ts` 无 `Menu.setApplicationMenu(null)` | ✅ 属实。`Menu` 已 import（用于托盘），`whenReady()` 只调用 `createWindow/createTray/registerShortcuts`；DevTools 仅 `isDev` 分支打开 | `electron/main.ts:1, 32-42, 85-100, 110-117` |
| `ClockTag` 用 17px + 11px 小尾巴 | ✅ 属实，`.clock-tag { gap:1px }`，挂载于 `.topbar-right` | `src/App.tsx:39-54, 232-235`；`src/index.css:704-711, 227` |
| 专注页大表盘 + 当前任务行仅 focus 时显示 | ✅ 属实；`.focus-hero` 固定 `min-height:460px`、`justify-content:center`，ring 260×260 | `src/pages/FocusPage.tsx:77-152, 119-125`；`src/index.css:332-356` |
| 今日进度条在右栏「今日概览」 | ✅ 属实，`.goal-block` 位于右栏卡片内 | `src/pages/FocusPage.tsx:185-210`（goal 189-203） |
| 关联任务原生 `<select>`，仅列未完成、无分组 | ✅ 属实；`value={taskId ?? ''}` | `src/pages/FocusPage.tsx:168-174` |
| `finishFocus` 已按 `task.projectId` 写 `TimeEntry`，并自动 done | ✅ 属实；`projectId: task?.projectId`、`completeTask(task.id)` | `src/store/useStore.ts:343-363` |
| `.focus-wrap` 为 `1.3fr .9fr` | ✅ 属实 | `src/index.css:332` |
| `.select-wrap/.select-chevron` 可作基础 | ✅ 属实（`appearance:none` + 绝对定位箭头）；现有媒体查询仅在 900/860px，侧栏无折叠规则 | `src/index.css:954-959, 841-847, 889-892, 1015-1019` |
| 侧栏 216px、顶栏 56px、`.app{height:100vh}` | ✅ 属实 | `src/index.css:107, 110-115, 210-215` |
| 项目编辑/删除入口只在左侧栏 | ✅ 属实，其他页面未发现复用入口 | `src/App.tsx:205-216`；`src/pages/*` 无相同 handler |

**结论**：团队理解与代码完全一致；设计基于此推进，不改变任何计时/记账算法与 Dexie schema。

---

## 一、实现方案总览与关键取舍

### 1.1 总体思路

采用**「入口壳层收口 + 纯前端派生视图模型 + 一个可复用交互原语」**的增量架构：

1. **壳层**：在主进程启动时一次性移除默认应用菜单；渲染层只改 `App.tsx` 与 `FocusPage.tsx` 的展示结构。
2. **视图模型**：分组下拉所需数据由纯函数从 `tasks/projects` 派生（`useMemo`），**不进 store、不改 schema、不加字段**。
3. **交互原语**：新增一个无依赖的 `GroupedSelect`（button + listbox + ARIA），承载 R3/R4，并为 R10 后续复用留出通用接口。
4. **样式**：全部复用现有 oklch token 与 `.goal-*` / `.select-*` 类名体系，只做局部重写与断点新增。

### 1.2 关键取舍表

| # | 议题 | 取舍 | 理由 |
|---|---|---|---|
| 1 | 菜单栏 | `Menu.setApplicationMenu(null)`，不做自绘菜单（R9 保持本轮不做） | 已确认决策；托盘 + 全局快捷键仍是功能入口，改动仅 1 行 |
| 2 | 顶栏时钟 | **采用方案 A**：`HH:MM │ SEC SS`，主时间与秒数为**两个固定宽度字段**，等宽 + `tabular-nums`，明确分隔与 ≥8px 间距；不复用表盘样式 | 遵守「不得只缩小字号」；信息不丢失，仪器感更强，宽度恒定不抖动 |
| 3 | 自定义下拉 | 自研轻量 `GroupedSelect`，不引入 headless-ui / Radix / 任何新依赖 | PRD 明确禁止新增依赖；功能边界收敛（分组、键盘、外部点击），不做搜索/多选 |
| 4 | 任务分组口径 | 纯函数 `buildTaskOptionGroups(tasks, projects)` 派生视图模型；第一项「自由专注」置顶，其后按 `projectId` 分组，无项目归「未分类」 | 与现有 `TimeEntry.projectId` 口径一致；无需数据层改动，回归风险最低 |
| 5 | 信息上移 | 「当前任务行 + 今日进度条」移入 `.focus-hero`；右栏概览**只留统计数字** | 消除重复进度条；表盘从装饰变为 HUD 载体 |
| 6 | 响应式 | 纯 CSS 媒体查询实现侧栏 72px 图标折叠态；无抽屉、无 JS resize 监听 | 已确认决策；窗口 `minWidth:960`，折叠实际作用于 960–1100px 区间 |
| 7 | 页面高度 | 保留 `.app{height:100vh}` 应用壳；内容区改为「可滚动 flex 容器 + `.page` 自动外边距居中」，内层一律用 `min-height` 而非 `height:100%` | 大屏不贴顶、短页不被拉伸；滚动时不裁切内容 |
| 8 | R10 复用 | 组件按通用接口设计，但本轮只在专注页接入；其他页替换 ≥2 处列为后续 | R10 为 P2，避免本轮范围膨胀 |

### 1.3 架构模式

- 主进程 / 渲染进程职责不变；本轮唯一 IPC 相关改动是主进程菜单调用。
- 渲染层继续使用 **Zustand 单向数据流**：`useStore()` → 页面组件 → 纯派生视图模型 → 展示组件。
- `GroupedSelect` 为**受控组件**（value/onChange 由 FocusPage 持有），不读写 store，保证可复用与可测试。

---

## 二、文件列表（相对路径 + 改动摘要）

> 标记：**必改** = 本轮必须修改/新增；**可选** = 仅在验收暴露问题时调整；**只读** = 核对/回归，不改。

| 文件 | 标记 | 改动摘要 | 归属任务 |
|---|---|---|---|
| `electron/main.ts` | 必改 | `app.whenReady()` 内新增 `Menu.setApplicationMenu(null)`；保留托盘菜单、全局快捷键、DevTools 的 `isDev` 条件 | T01 |
| `src/App.tsx` | 必改 | ① `ClockTag` 改为方案 A 双字段结构；② 导航项文案包 `<span className="nav-label">` 并加 `title`；③ 项目名包 `<span className="project-label">`，折叠态保留编辑/删除入口（hover popover 复用现有 Modal handler） | T01 / T04 |
| `src/index.css` | 必改 | ① 顶栏时钟样式重写 + `.topbar-right` 间距；② 新增 1100px 侧栏折叠规则；③ 页面高度策略；④ `.focus-wrap` 比例 + 表盘上限 + 右栏间距；⑤ hero 当前任务行/进度块；⑥ `.gselect-*` 下拉浮层样式 | T01 / T02 / T03 / T04（按行段分工，互不覆盖） |
| `src/components/GroupedSelect.tsx` | **新增·必改** | 通用分组下拉：触发器 + 浮层面板 + 键盘导航 + 点击外部关闭 + ARIA | T02 |
| `src/utils/taskGroups.ts` | **新增·必改** | `buildTaskOptionGroups(tasks, projects)` 与视图模型类型定义（纯函数，可单测） | T02 |
| `src/pages/FocusPage.tsx` | 必改 | ① hero 内新增当前任务行 + 今日进度块；② 原生 `<select>` 替换为 `GroupedSelect` 并补「完成整段自动标记任务」提示；③ 右栏去重复进度条、卡片间距与分区；④ 右栏容器改为语义类名 `.focus-side` | T03 / T04 |
| `src/components/SoundscapeCard.tsx` | 可选 | 仅当右栏间距需组件级微调时增加轻量 wrapper class；默认**不改** | T03 |
| `src/types/index.ts` | 可选 | 视图模型类型建议就近定义在 `taskGroups.ts`/`GroupedSelect.tsx`；如团队要求集中管理再导出，默认**不改** | — |
| `package.json` | 只读 | 核对零新增依赖（现有 `lucide-react@^0.468.0` 已含 `ChevronDown/Check` 等图标可复用） | T01 |
| `src/pages/{Todo,Stats,Reports,ClientReport,Settings}Page.tsx` | 只读 | 回归验证侧栏折叠与内容高度策略不影响既有布局 | T05 |
| `docs/ui-ux-refresh-design.md` | 必改 | 本文档（设计产物） | — |

---

## 三、新增公共组件设计（接口草案，非实现代码）

### 3.1 `GroupedSelect` — 自定义分组下拉

**定位**：受控、无依赖、可复用的分组单选控件。本轮替代 `FocusPage` 的原生 `<select>`；后续可供 R10 复用。

**结构**：
- 触发器 `<button type="button" role="combobox" aria-haspopup="listbox" aria-expanded aria-controls aria-activedescendant>`，显示选中项摘要 + 项目色点（若有）+ `ChevronDown`。
- 浮层 `<div role="listbox">`，内部按 `<div role="group" aria-label={group.label}>` 渲染 `<div role="option" aria-selected>`；分组标题为小字 + 色点，任务项显示标题 + 标签 chip，选中/激活项左侧高亮竖线。

**Props 接口草案**：

```ts
type SelectValue = string | number                 // 本轮：number = taskId，'' = 自由专注

interface GroupedSelectProps {
  groups: SelectGroup[]                            // 已排好序的分组视图模型
  value: SelectValue | undefined                   // 受控值；undefined/'' 均视为「自由专注」
  onChange: (value: SelectValue | undefined) => void // 必须归一：空值回传 undefined
  disabled?: boolean                               // focus 进行中：禁用交互 + 视觉弱化
  placeholder?: string                             // 未选中时的占位文案
  ariaLabel?: string                               // 默认 '选择关联任务'
  className?: string
  formatValue?: (opt: SelectOption | undefined, group: SelectGroup | undefined) => React.ReactNode
  maxPanelHeight?: number                          // 默认 280px，超出内部滚动
}
```

**State / Refs 草案**：

```ts
interface GroupedSelectState {
  open: boolean                                    // 面板展开态
  activeIndex: number                              // 扁平化后的激活序号（跨分组，跳过 disabled）
}
// refs: containerRef（外部点击判定）、triggerRef（焦点回归）、panelRef（滚动激活项入视）
```

**键盘与指针行为契约**：

| 交互 | 行为 |
|---|---|
| 点击触发器 | 切换 `open`；打开时 `activeIndex` 定位到当前 value，调用 `scrollIntoView({block:'nearest'})` |
| `ArrowDown` / `ArrowUp` | 在扁平选项序列中移动 `activeIndex`，跳过 `disabled`，循环到头尾；面板未开则先打开 |
| `Home` / `End` | 跳到首个 / 最后一个可选项 |
| `Enter` / `Space` | 提交 `activeIndex` 对应项 → `onChange` → 关闭 → 焦点回触发器 |
| `Esc` | 关闭面板，**不改动已选值**，焦点回触发器 |
| `Tab` / `Shift+Tab` | 关闭面板并让焦点自然离开（不拦截） |
| 点击外部 | `document` 上监听 `mousedown`，命中 `containerRef` 之外则关闭（避免 blur 竞态） |
| `disabled=true` | 触发器 `disabled`，不注册键盘/文档监听，面板不可展开 |

**可访问性**：触发器 `aria-activedescendant` 指向激活 option id；分组用 `role="group"`；选中态用 `aria-selected`；选项 id 采用 `gselect-opt-{index}` 稳定生成。

### 3.2 分组选项数据结构与派生函数

```ts
interface SelectOption {
  value: SelectValue                  // taskId；'' 表示自由专注
  label: string                       // 任务标题
  tags?: string[]                     // 展示为 chip；自由专注无 tags
  disabled?: boolean                  // 预留（本轮恒 false）
}

interface SelectGroup {
  key: string                         // 'free' | `project:${id}` | 'unassigned'
  label: string                       // '自由专注（不关联任务）' | 项目名 | '未分类'
  color?: string                      // 项目色点（project.color）
  options: SelectOption[]
}

function buildTaskOptionGroups(tasks: Task[], projects: Project[]): SelectGroup[]
```

**派生规则**（纯函数，输入不变则输出稳定）：
1. 首组恒为 `free`，含唯一 option `{ value: '', label: '自由专注（不关联任务）' }`。
2. 其余仅纳入 `status !== 'done'` 的任务；按 `projects` 顺序生成 `project:*` 组，任务带 `projectId` 且能匹配到项目时入对应组。
3. `projectId` 缺失或项目已被删除 → 归入末尾 `unassigned` 组（标签「未分类」）。
4. 组内任务顺序沿用 store 中的原顺序（不额外排序，避免用户认知突变）。
5. 空项目组不渲染。
6. **回显兜底**：若当前选中任务因专注完成变为 `done` 而不在分组中，触发器摘要仍从 `tasks` 全量按 `taskId` 查询显示，避免空白。

### 3.3 `ClockDisplayModel` — 顶栏时钟显示模型

```ts
interface ClockDisplayModel {
  hh: string                          // 两位，本地时区 24h
  mm: string                          // 两位
  ss: string                          // 两位；独立次级字段
  primary: string                     // `${hh}:${mm}`，固定 5 字符宽
  secondary: string                   // `SEC ${ss}`，固定宽度（用 ch 单位）
  ariaLabel: string                   // `当前时刻 ${hh}:${mm}:${ss}`
}
```

- 数据仍由 `ClockTag` 自身 `setInterval(1000)` 驱动，**只重渲染该组件**，不触发 App 刷新。
- 视觉：`primary` 用 `--font-mono` + `tabular-nums` + 统一字重/颜色/字号；`secondary` 用固定宽度 + `--text-mute`，二者之间用 `│` 分隔并留 ≥8px 间距；两字段均 `flex: 0 0 <固定宽>`，秒数变化**不推动主时间位移**。
- 与专注页倒计时区分：不复用 `.ring-time`（52px / `letter-spacing:-2px` / 辉光），不加倒计时进度语义，`title` 明确「当前时间」。

### 3.4 `FocusHeroInfoBlock` — 专注页 hero 信息块

```ts
interface RingInfo {
  remainSec: number
  remainText: string                  // fmtClock(remainSec)，倒计时语义
  statusText: string                  // 准备开始 / 专注进行中 / 已暂停
  progress: number                    // 0..1，驱动弧与端点
}

interface CurrentTaskInfo {
  title: string                       // 任务标题；无任务为 '自由专注 · 未关联任务'
  projectName: string                 // '未分类' 兜底
  projectColor?: string               // 项目色点
  isFree: boolean                     // 控制样式弱化
}

interface GoalInfo {
  focusedMin: number                  // 今日累计分钟（entries 派生）
  goalMin: number                     // 每日目标（设置项）
  pct: number                         // 0..100
  reached: boolean                    // 文案「已达成 · 保持」/「继续专注」
}

interface FocusHeroInfoBlock {
  ring: RingInfo
  currentTask: CurrentTaskInfo
  goal: GoalInfo
  guard?: { distractionCount: number; lastHit?: string }
}
```

- DOM 顺序固定：`ring` → `currentTask` → `goal` → `guard（若有）` → `controls` → `ambient`。
- `.goal-*` 样式类**整块复用**（从右栏 DOM 移到 hero），不新造第二套进度条，杜绝重复渲染。
- hero 内容垂直占比目标 ≥70%；`min-height` 由 460px 调整为 440px 并由内容自然撑开，消除 >25% 纯留白。

---

## 四、数据结构与接口（Mermaid classDiagram）

```mermaid
classDiagram
    class Task {
        +number id
        +string title
        +number projectId
        +TaskStatus status
        +string[] tags
        +number createdAt
    }
    class Project {
        +number id
        +string name
        +string color
        +number createdAt
    }
    class TimeEntry {
        +number id
        +number taskId
        +number projectId
        +string category
        +number startAt
        +number endAt
        +number durationSec
        +string source
    }
    class FocusSession {
        +number id
        +number taskId
        +number plannedMin
        +string status
    }
    class FocusState {
        +number taskId
        +number plannedMin
        +number elapsedSec
        +number segmentStartAt
        +number pauseCount
    }
    class SelectOption {
        +any value
        +string label
        +string[] tags
        +boolean disabled
    }
    class SelectGroup {
        +string key
        +string label
        +string color
        +SelectOption[] options
    }
    class TaskGroupBuilder {
        <<module>>
        +buildTaskOptionGroups(tasks, projects) SelectGroup[]
    }
    class GroupedSelect {
        +SelectGroup[] groups
        +any value
        +onChange(value)
        +boolean disabled
        -boolean open
        -number activeIndex
        +toggle()
        +moveActive(delta)
        +commitActive()
        +close()
        +onKeyDown(e)
        +onDocumentMouseDown(e)
    }
    class ClockDisplayModel {
        +string hh
        +string mm
        +string ss
        +string primary
        +string secondary
        +string ariaLabel
    }
    class ClockTag {
        <<component>>
        -number now
        +render() ClockDisplayModel
    }
    class RingInfo {
        +number remainSec
        +string remainText
        +string statusText
        +number progress
    }
    class CurrentTaskInfo {
        +string title
        +string projectName
        +string color
        +boolean isFree
    }
    class GoalInfo {
        +number focusedMin
        +number goalMin
        +number pct
        +boolean reached
    }
    class FocusHeroInfoBlock {
        +RingInfo ring
        +CurrentTaskInfo currentTask
        +GoalInfo goal
    }
    class FocusPage {
        <<component>>
        -number taskId
        -number preset
        +handleStart()
        +handleFinish()
        +render()
    }
    class Store {
        <<zustand>>
        +startFocus(plannedMin, taskId)
        +finishFocus(status)
        +tickFocus()
    }
    class Repo {
        <<module db/database>>
        +addSession(input) number
        +updateSession(id, changes)
        +addEntry(entry) number
        +getEntries() TimeEntry[]
        +getSessions() FocusSession[]
    }
    class StatsConsumer {
        <<page>>
        +groupByProject(entries)
        +drillDown(taskId)
    }

    Project "1" o-- "0..*" Task : projectId (可选)
    SelectGroup "1" *-- "0..*" SelectOption : contains
    TaskGroupBuilder ..> Task : reads
    TaskGroupBuilder ..> Project : reads
    TaskGroupBuilder ..> SelectGroup : produces
    FocusPage --> GroupedSelect : uses (taskId)
    FocusPage --> TaskGroupBuilder : useMemo
    FocusPage --> FocusHeroInfoBlock : renders
    FocusPage --> Store : startFocus/finishFocus
    FocusHeroInfoBlock *-- RingInfo
    FocusHeroInfoBlock *-- CurrentTaskInfo
    FocusHeroInfoBlock *-- GoalInfo
    ClockTag ..> ClockDisplayModel : derives
    Store --> Repo : persists
    Repo ..> TimeEntry : writes
    Repo ..> FocusSession : writes
    StatsConsumer ..> TimeEntry : reads (本地聚合)
    StatsConsumer ..> Task : tags 下钻
    StatsConsumer ..> Project : 分组标题
```

---

## 五、程序调用流程

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant GS as GroupedSelect
    participant FP as FocusPage
    participant TG as taskGroups 派生
    participant ST as useStore (Zustand)
    participant DB as repo/database (Dexie)
    participant STT as Stats / Reports 页

    U->>GS: 点击触发器
    GS->>GS: open=true, activeIndex 定位当前值
    GS-->>U: 展开分组面板（自由专注置顶 / 项目组 / 未分类）
    U->>GS: ↑↓ 移动 或 点击任务项
    GS->>GS: 跳过 disabled，更新 activeIndex
    U->>GS: Enter / 点击确认
    GS->>FP: onChange(taskId | undefined)
    FP->>FP: setTaskId → hero 立即显示任务名与项目
    U->>FP: 点击「开始专注」
    FP->>ST: startFocus(preset, taskId)
    ST->>DB: addSession({taskId, plannedMin, startAt, status:running})
    DB-->>ST: sessionId
    ST->>ST: savePersistedFocus + set({focus})
    ST-->>FP: 表盘与按钮切换为进行中；下拉 disabled
    loop 每秒 tick（App.tsx 全局定时器）
        ST->>ST: tickFocus() 更新 elapsedSec
    end
    alt 到点自动完成
        ST->>ST: finishFocus('completed')
    else 用户点「结束」
        FP->>ST: finishFocus('aborted')
    end
    ST->>DB: updateSession(endAt, status, pauseCount)
    ST->>ST: task = tasks.find(f.taskId)
    ST->>DB: addEntry({taskId, projectId: task?.projectId, category:'focus', source:'focus', durationSec})
    opt completed 且任务未完成（现有语义，不改）
        ST->>DB: completeTask → updateTask(status:'done', completedAt)
    end
    ST->>DB: getSessions() + getEntries()
    DB-->>ST: 最新 sessions / entries
    ST-->>FP: set({sessions, entries}) → 今日进度与统计刷新
    FP->>TG: buildTaskOptionGroups(tasks, projects) (useMemo)
    TG-->>FP: SelectGroup[]（已完成任务不再出现）
    U->>STT: 切换到统计 / 周报
    STT->>ST: 读取 entries（本地聚合）
    STT->>STT: 按 projectId 求和 durationSec → 任务 → tags 三级下钻
```

**口径补充（均为现有行为，本轮只回归不改算法）**：
- 自由专注 `taskId` 为空 → `TimeEntry.taskId/projectId` 为空，统计归入「未关联」，时长不丢。
- `TimeEntry` 无 `tags` 字段；标签维度在查询层通过 `taskId` 关联 `Task.tags` 展开。
- 专注记录固定 `category:'focus'`、`source:'focus'`。
- `finishFocus` 的 completed 收敛逻辑、并发锁、重复任务实例生成均保持原样。

---

## 六、有序任务列表（供工程师直接执行）

### Required Packages（零新增）

- 复用现有依赖：`react@^18.3.1`、`react-dom@^18.3.1`、`zustand@^5.0.2`、`dexie@^4.0.11`、`date-fns@^4.1.0`、`lucide-react@^0.468.0`（`ChevronDown` / `Check` / `Target` 等图标已存在）。
- **不引入** UI 组件库、Tailwind、新图表库或任何新包；`package.json` 不改动。

### 任务清单

| ID | 任务名 | 源文件 | 依赖 | 优先级 |
|---|---|---|---|---|
| T01 | 应用壳层与全局样式基础设施 | `electron/main.ts`、`src/App.tsx`、`src/index.css`（全局段）、`package.json`（只读核对） | — | P0 |
| T02 | 通用分组下拉与任务视图模型 | `src/components/GroupedSelect.tsx`（新增）、`src/utils/taskGroups.ts`（新增）、`src/index.css`（`.gselect-*` 段）、`src/types/index.ts`（只读核对） | T01 | P0 |
| T03 | 专注页信息架构与右栏重排 | `src/pages/FocusPage.tsx`、`src/index.css`（专注页段）、`src/components/SoundscapeCard.tsx`（可选）、`src/components/GroupedSelect.tsx`（消费契约核对） | T01, T02 | P0 |
| T04 | 响应式断点与布局整合 | `src/index.css`（断点/栅格段）、`src/App.tsx`（侧栏折叠细节）、`src/pages/FocusPage.tsx`（布局微调） | T01（类名契约见第九节） | P1 |
| T05 | 全量回归与验收收口 | 只读验证：`electron/main.ts`、`src/App.tsx`、`src/pages/FocusPage.tsx`、`src/index.css`（+ 其他页面冒烟） | T01–T04 | P0 |

### 任务详情与验收点

**T01 — 应用壳层与全局样式基础设施（P0）**
- 主进程 `app.whenReady()` 内加 `Menu.setApplicationMenu(null)`，保留 `createTray`/`registerShortcuts`/`isDev` DevTools 逻辑。
- `ClockTag` 改为 `ClockDisplayModel` 双字段结构；删除 `.clock-hm/.clock-s` 旧「小尾巴」写法，改为固定宽度 `primary` + `│` + `SEC ss`。
- `App.tsx` 导航文案加 `.nav-label` 包裹与 `title`；项目名加 `.project-label`；折叠态项目编辑/删除入口用 hover popover 复用 `setEditingProject`/`setDeletingProject`。
- `index.css` 全局段：时钟、`.topbar-right` 间距、`.app/.content/.page` 高度策略、侧栏 1100px 折叠骨架。
- **验收**：启动后无 File/Edit/View/Window/Help；托盘与 Ctrl/Cmd+Shift+F/D 正常；打包版无 DevTools；顶栏 56px 内时钟与 `FOCUS`/`SYS · ONLINE` 无碰撞；连续观察 60s 主时间不横移；窗口拖到 1000px 时侧栏为 72px 图标态且项目操作可达。

**T02 — 通用分组下拉与任务视图模型（P0）**
- 新增 `GroupedSelect.tsx` 与 `taskGroups.ts`；实现 3.1/3.2 节全部行为契约；新增 `.gselect-*` 样式。
- **验收**：自由专注置顶；项目分组有色点、任务带标签 chip、无项目归「未分类」；键盘 ↑↓/Home/End/Enter/Esc 与点击外部均符合契约；禁用态视觉明确；选中项高亮；面板不溢出卡片/不被顶栏遮挡；空值统一回传 `undefined`。

**T03 — 专注页信息架构与右栏重排（P0）**
- hero 内加入当前任务行与 `.goal-block`（从右栏搬移，非复制）；右栏概览删 `.goal-block` 只留统计数字；时长设置卡内预设/关联任务分区并加「完成整段番茄钟将自动标记任务为完成」提示；右栏容器改 `.focus-side`。
- **验收**：未开始时 hero 显示「自由专注 · 未关联任务」；进度条全页仅一处；时长设置与环境音间距 ≥16px 且无截断；选择任务后开始→结束（completed/aborted 各一次）→ `TimeEntry` 的 `taskId/projectId` 与所选一致；任务完成语义与重任务实例行为未变；`npm run typecheck` 通过。

**T04 — 响应式断点与布局整合（P1）**
- `.focus-wrap` 调为 `1.05fr .95fr`；表盘 `max-width` 上限；新增 ≤1100px 侧栏折叠细节、≤1024px 专注页单列堆叠；大屏高度居中策略收口。
- **验收**：1280/1600px 下表盘不超过主内容区宽度 45%、右栏不拥挤；960–1100px 侧栏图标态、无横向滚动；短页内容不被拉满、顶部不贴边；专注/日程/TODO/统计/设置五页切换无跳动或滚动异常。

**T05 — 全量回归与验收收口（P0）**
- 按 PRD 需求池 R1–R8/R11 逐条截图与操作核对；只在发现回归时修复，不扩大范围。
- **验收**：P0 全部通过；P1 无阻塞；`npm run typecheck` 与 `npm run build` 通过；打包版（`npm run dist:dir`）启动后菜单消失且托盘可用。

---

## 七、样式策略与响应式断点

### 7.1 token 与复用原则

- 颜色、圆角、字号一律沿用 `:root` 中现有 oklch token（`--accent*` / `--border*` / `--text*` / `--fs-*` / `--radius*`），不新增色值；项目色点直接读 `project.color`。
- 字体沿用 `--font-mono` + `font-variant-numeric: tabular-nums`；所有数字型 HUD 读数保持等宽。
- `.goal-*` / `.select` / `.card` / `.stat-mini` 复用既有类，仅重写必要属性。

### 7.2 表盘尺寸上限与 hero 密度

- `.ring` 固定 `width:260px; height:260px; max-width:100%; aspect-ratio:1`；`svg` 用 `width:100%; height:auto`，**不随列宽放大**。
- ≥1600px 时表盘视觉宽度 ≤ 主内容区 45%（260px 在常见 1600px 窗口下约占主区 22%，天然满足）。
- `.focus-hero` 用 `min-height:440px` + 内容自然撑开；`justify-content:center` 保留但收紧 `margin-top`（任务行 22px→约 14px，按钮 30px→约 20px），保证任务行+进度条+按钮占 hero ≥70%，无 >25% 连续留白。

### 7.3 右栏间距与卡片分区

- 右栏容器 `.focus-side { display:flex; flex-direction:column; gap:20px }`（≥16px 要求）。
- 卡片顺序固定：时长设置 → 环境音 → 今日概览（纯统计）→ 日程按钮置底。
- 时长设置卡内用 `.setting-section` + 细分隔线把「预设时长」与「关联任务」上下分区；下拉下方固定一行弱化提示文案（完成整段自动 done）。
- 下拉面板 `max-height:280px; overflow-y:auto; z-index:30`，避免遮挡与重叠滚动。

### 7.4 窄屏侧栏 72px 图标折叠态

- `@media (max-width:1100px)`：`.sidebar { width:72px; padding-inline:8px }`；隐藏 `.brand-name/.brand-sub/.side-title/.nav-label/.project-label/.side-add` 文案与 `.sidebar-footer .mini`。
- 导航项保留图标 + `title`，点击照常切页（专注态一键回 TODO/专注入口）。
- 项目区保留色点竖排；`.side-add` 变为「+」图标按钮（仍打开原新建项目 Modal）；hover 色点弹出 mini popover 承载编辑/删除，复用原 handler。
- 窗口 `minWidth:960` 不变，故折叠区间为 960–1100px，无横向滚动。

### 7.5 顶栏时钟不抖动

- `.clock-hm` 语义改为 `primary`：`font-size:17px; font-weight:500; color:var(--accent)`，`flex:0 0 5ch; text-align:right`。
- 分隔 `│`：固定间距 `margin:0 8px; color:var(--text-mute)`。
- `.clock-sec` 语义改为 `secondary`：`flex:0 0 5ch; font-size:11px; color:var(--text-mute); font-variant-numeric:tabular-nums`，文案 `SEC 23`。
- 两位补零 + 固定 `ch` 宽度 → 秒数 09→10 变化不产生位移；不加滚动/闪烁动画；`.topbar-right { gap:12px }` 保持与相邻徽章呼吸间距。

### 7.6 页面高度自适应

- `.app { height:100vh }` 保留（应用壳需要固定侧栏/顶栏）；`.content { flex:1; min-height:0; overflow-y:auto; display:flex; flex-direction:column }`。
- `.page { width:100%; margin:auto }`：有富余空间时垂直居中，内容超高时 auto 外边距归零、正常滚动不裁切。
- 所有内部容器禁用 `height:100%` 式拉伸，统一 `min-height` 兜底；≥900px 高窗口下 `.content` 增加适度 `padding-top`，避免贴顶。

### 7.7 断点总表

| 断点 | 规则 |
|---|---|
| `≥1600px` | 表盘保持 260px 上限；`.focus-wrap` 更均衡；内容整体居中 |
| `≤1100px` | 侧栏 216px → 72px 图标折叠态 |
| `≤1024px` | `.focus-wrap` 堆叠为单列（表盘在上、设置在下） |
| 既有 `≤900/860px` | 图表/报告/客户页规则保持不动，不冲突 |

---

## 八、风险与回退方案

| 风险 | 缓解 | 回退 |
|---|---|---|
| macOS 下 `setApplicationMenu(null)` 仍可能保留系统 Apple 菜单项（平台差异，非缺陷） | 验收按「窗口内无 File/Edit/View/Window/Help」判定；托盘/快捷键为功能入口 | 如需严格一致，改为按 `process.platform` 条件调用；不影响其他改造 |
| 自定义下拉的键盘/外部点击边界处理不全，出现焦点丢失或面板不关 | 严格按 3.1 契约实现，用 `mousedown` 而非 `click` 判定外部；`Esc` 焦点回触发器 | `FocusPage` 保留原生 `<select>` 片段（本设计文档记录原代码），逐行替换即可恢复 |
| 侧栏折叠后项目编辑/删除入口不可达 | 折叠态 hover 色点 popover 复用原 handler，`title` 保证可发现 | 将折叠断点下调到 960px（等于本窗口尺寸下不折叠） |
| 顶栏时钟仍抖动（字体回退、数字宽度不一） | `tabular-nums` + 固定 `ch` 宽 + 补零；`--font-mono` 有等宽 fallback | 切换方案 B：隐藏秒数，仅 hover/专注态显示 |
| 进度条重复渲染（右栏未删干净） | hero 内只搬移一次 `.goal-block`；验收全页搜索 `.goal-block` 仅 1 处 | 删除右栏残留块即可 |
| 下拉浮层被顶栏（z-index:5）或卡片裁剪遮挡 | 浮层 `z-index:30`；`.focus-hero { overflow:hidden }` 不影响右栏浮层；面板 `max-height:280px` 内滚 | 临时把面板 `position:fixed` 并计算坐标 |
| `.page { margin:auto }` 在极矮窗口裁切顶部 | `min-height:0` + auto 外边距归零机制；≤900px 高时降级为普通块流 | `.content { display:block }` 恢复 |
| 打包版行为与 dev 不一致（DevTools/菜单） | `isDev` 逻辑不动；T05 用 `dist:dir` 打包冒烟 | 单独回滚 `electron/main.ts` 一行改动 |

---

## 九、共享知识（跨任务约定）

- **算法红线**：不得修改 `finishFocus`、`startFocus`、`tickFocus`、`completeTask` 与 Dexie schema；本轮只改 UI 与纯派生视图模型。
- **值语义**：`GroupedSelect` 空值统一为 `undefined` 传给 `startFocus`；组件内部可用 `''` 表示自由专注，但 `onChange` 必须归一。
- **类名契约**（供并行任务对齐）：`.gselect` / `.gselect-trigger` / `.gselect-panel` / `.gselect-group` / `.gselect-group-title` / `.gselect-dot` / `.gselect-option` / `.gselect-option.active` / `.gselect-option.selected` / `.gselect-chip` / `.focus-current-task` / `.focus-goal` / `.focus-side` / `.nav-label` / `.project-label` / `.clock-sep` / `.clock-sec` / `.setting-section`。
- **`index.css` 分段编辑**：T01 管全局/顶栏/侧栏段，T02 管 `.gselect-*` 段，T03 管专注页段，T04 管媒体查询/栅格段；按注释块分工，避免互相覆盖。
- **时钟语义隔离**：顶栏 = 全局当前时刻（当前时区、24h）；表盘 = 剩余倒计时（`fmtClock`）。二者不共享样式类、不合并状态。
- **下拉无「+ 新建任务」**（已确认决策）；提示文案只说明自动完成语义，不提供快捷入口。
- **层级约定**：topbar `z-index:5`，下拉浮层 `z-index:30`，toast 保持现有级别。
- **零新增依赖**；所有图标来自现有 `lucide-react`。

---

## 十、任务依赖图

```mermaid
graph TD
    T01[T01 应用壳层与全局样式基础设施] --> T02[T02 通用分组下拉与视图模型]
    T01 --> T03[T03 专注页信息架构与右栏重排]
    T01 --> T04[T04 响应式断点与布局整合]
    T02 --> T03
    T03 --> T05[T05 全量回归与验收收口]
    T04 --> T05
```

---

## 十一、不明确项与假设（非阻塞）

1. **秒数方案**：架构定稿为方案 A（独立对齐字段 `HH:MM │ SEC SS`）。若产品后续更偏好隐藏秒数（方案 B），只需改 `ClockTag` 渲染与两处样式，不影响其他任务。
2. **折叠区间**：受 `BrowserWindow.minWidth=960` 限制，`≤1100px` 折叠实际只覆盖 960–1100px。本轮**不下调** minWidth；若需支持更窄窗口另行评估。
3. **R10 复用范围**：本轮仅专注页接入，其他页面替换 ≥2 处原生 `.select` 列为后续；组件接口已按通用设计预留。
4. **已完成任务回显**：专注完成后任务自动 done，不再出现在下拉；若用户仍选中它，触发器从 `tasks` 全量查询保留显示标题（避免空白）。此为派生层兜底，不改完成语义。
5. **项目 popover**：折叠态项目编辑/删除入口采用 hover popover（非抽屉），符合「不做抽屉」决策；若验收认为不必要，可退化为仅保留新建项目入口 + 编辑/删除在宽屏可访问。
