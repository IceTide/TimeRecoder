# TimeRecoder v1.0

**本地优先的现代化桌面时间管理工作站 —— 专注、排程、任务、复盘一体闭环**

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](./LICENSE)
[![Electron](https://img.shields.io/badge/Electron-33-4ade80.svg)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-18-61dafb.svg)](https://react.dev/)

---

## v1.0 重构亮点

- **双主题现代设计系统**：重构为 `src/styles/` 模块化设计系统，内置 **Obsidian Dark** 与 **Crisp Studio Light** 双主题 + 4 套柔和强调色（靛蓝/青蓝/翡翠/琥珀），零外部阻塞字体、秒开体验，全部采用标准 hex/rgba token，导出截图 100% 还原。
- **全局命令面板 (`Ctrl+K`)**：快速跳转页面/项目、搜索并一键开始任意任务专注、切换主题/环境音/迷你模式，甚至直接用自然语言创建新任务。
- **专注工作台升级**：支持 **倒计时（番茄钟）** 与 **正计时（Flowtime）** 双模式、自定义时长、进行中延长 `+5m`、实时备注、休息倒计时、完成后一键复盘与休息条、「接下来要做」推荐队列、Web Audio 实时合成完成提示钟声与 6 种环境白噪音。
- **24 小时时间块日程工作室**：日 / 3 日 / 周三视图、当前时间指针线、**计划 vs 实际记录对比层**、可收起的「待排程任务」侧栏一键填入空闲时段、拖拽平移与拉底改时长、`.ics` 导入导出。
- **任务管理双视图**：列表 + 3 列 Kanban 看板、自然语言 Quick-Add **实时解析预览芯片**（支持中文 `!高` 与英文 `p1/p2/p3`、`@项目`、`#标签`、`预计60分`、日期时间、重复规则）、右侧详情滑出抽屉、全站删除 **Undo 撤销提示**。
- **统一分析与报告中心**：整合总览统计（KPI 环比徽标、热力图、行内改分类账本）、效率洞察（专注质量分 0-100、黄金时段、8 周趋势）、周报生成、客户工时报告（自定义日期、小时费率费用核算、Markdown / CSV / PNG / PDF 导出与一键复制）。
- **项目专属工作区**：点击侧栏任意项目即可查看累计工时、任务进度、预计费用与项目内快速建任务。
- **桌面原生能力现代化**：
  - 常驻低开销 PowerShell 窗口与空闲检测器（告别频繁重启子进程，新增离座 AFK 自动暂停）。
  - 单实例锁与窗口位置/尺寸持久化（含多屏安全校验）。
  - 动态系统托盘图标与菜单（专注态绿点指示、Tooltip 实时倒计时、暂停/继续/切换迷你条）。
  - **迷你置顶模式 (`Ctrl+Shift+M`)**：紧凑悬浮计时条，时刻保持专注。
  - 系统休眠 / 锁屏自动结算追踪段。
- **高性能架构与完整测试**：颗粒度 Zustand 内存更新（告别每次操作全表 reload）、Dexie v2 架构兼容旧数据、JSON v1/v2 备份兼容、内置 `esbuild` + `node:test` 单元测试套件。

## 常用命令

```bash
npm install        # 安装依赖
npm run dev        # 开发模式（Vite + Electron）
npm run typecheck  # 渲染端 / Node / Electron 三端严格类型检查
npm test           # 运行领域逻辑单元测试套件
npm run build      # 类型检查 + Vite 生产构建 + 主进程编译
npm run dist:win   # 打包 Windows 安装包与便携版
```

## 目录结构

```text
src/
├── components/      # 通用 UI（Sidebar, Topbar, CommandPalette, Drawer, Modal, Toast 等）
├── db/              # Dexie v2 本地数据库与 v1/v2 备份校验
├── domain/          # 纯业务逻辑层（analytics, taskInput, classify, ics, obsidianLog, ambientSound 等）
├── hooks/           # 全局调度器、专注守护、Obsidian 自动写入、快捷键
├── pages/           # 六大核心工作区（Focus, Schedule, Todo, Analytics, ProjectDetail, Settings）
├── store/           # Zustand 状态管理（useStore, useUIStore, useToastStore）
├── styles/          # 模块化双主题 CSS 设计系统（tokens, base, layout, components, pages）
└── types/           # 强类型领域契约
electron/            # 主进程（WindowMonitor 常驻监测器、动态托盘、迷你模式、电源事件、窗口状态持久化）
scripts/             # Electron 启动器与零依赖测试运行器
tests/               # 单元测试套件
```

## 隐私与开源协议

所有数据默认仅存储在本机 IndexedDB 中，不上传任何服务器。基于 [Apache License 2.0](./LICENSE) 开源。
