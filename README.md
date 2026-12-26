<div align="center">

<img src="build/icon.png" width="92" height="92" alt="TimeRecoder" />

<h1>TimeRecoder</h1>

<p><strong>本地优先的现代化桌面时间管理工作站</strong><br/>专注计时 · 原生悬浮窗 · 时间块日程 · 任务管理 · 复盘分析一体闭环</p>

<p>
  <a href="https://github.com/IceTide/TimeRecoder/releases/latest">
    <img src="https://img.shields.io/badge/Release-v1.0.5-3F6FA2?style=flat-square" alt="Release v1.0.5" />
  </a>
  <img src="https://img.shields.io/badge/Platform-Windows%20x64-475569?style=flat-square&logo=windows11&logoColor=white" alt="Windows x64" />
  <img src="https://img.shields.io/badge/Tauri-2-2B313C?style=flat-square&logo=tauri&logoColor=24C8DB" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/React-18-2B313C?style=flat-square&logo=react&logoColor=61DAFB" alt="React 18" />
  <img src="https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/License-Apache%202.0-5C7C6D?style=flat-square" alt="License: Apache 2.0" />
  </a>
</p>

<p>
  <a href="#下载与安装">下载安装</a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="#核心特性">核心特性</a> ·
  <a href="#快捷键一览">快捷键</a> ·
  <a href="#本地数据与隐私">数据与隐私</a> ·
  <a href="#本地开发与发布">开发与发布</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/focus-dark.jpg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/focus-light.jpg" />
  <img src="docs/screenshots/focus-light.jpg" width="100%" alt="TimeRecoder 专注工作台" />
</picture>

</div>

---

## 下载与安装

前往 **[GitHub Releases](https://github.com/IceTide/TimeRecoder/releases/latest)** 下载最新 Windows x64 构建产物：

| 版本类型 | 文件名 | 说明 |
| :--- | :--- | :--- |
| **安装版（推荐）** | `TimeRecoder_1.0.5_x64-setup.exe` | 基于 Tauri 2 (Rust + WebView2) 构建，约 3 MB，低内存后台常驻 |
| **便携单文件版** | `TimeRecoder_1.0.5_x64-portable.exe` | 免安装单文件可执行程序，下载即用 |

> [!TIP]
> 应用启用了单实例锁。覆盖升级或打开新版前，请先在 **Windows 右下角系统托盘** 中右键退出正在运行的旧版本实例。从 **v1.0.3（Electron 版）** 升级后首次启动将自动执行「先备份 → 复制校验 → 清理多余备份与旧版缓存」，并弹出版本更新说明。当前安装包暂未配置代码签名证书，如出现 Windows SmartScreen 提示，点击「更多信息」→「仍要运行」即可。

更多版本变更记录见 [CHANGELOG.md](./CHANGELOG.md)。

---

## 界面预览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/focus-light.jpg" alt="专注工作台（浅色）" /><br/>
      <sub><b>专注工作台 · Crisp Studio Light</b> — 精密表盘、今日节律与环境声景</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/focus-dark.jpg" alt="专注工作台（深色）" /><br/>
      <sub><b>专注工作台 · Obsidian Dark</b> — 磨砂毛玻璃材质与低饱和矿物色调</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/schedule-light.jpg" alt="日程工作室" /><br/>
      <sub><b>时间块日程工作室</b> — 日 / 3 日 / 周视图、拖拽排程与计划对比</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/todo-light.jpg" alt="待办任务中心" /><br/>
      <sub><b>待办任务中心</b> — 列表 / 看板双视图与自然语言速记解析</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/screenshots/analytics-light.jpg" width="96%" alt="分析与报告中心" /><br/>
      <sub><b>分析与报告中心</b> — 趋势柱图、时间构成、KPI 概览、专注质量分与客户工时报告</sub>
    </td>
  </tr>
</table>

### 原生可拖拽桌面悬浮窗

<div align="center">
  <img src="docs/screenshots/floating-widget.png" width="100%" alt="独立桌面悬浮窗（深浅双主题）" />
  <br/>
  <sub>移除传统大面积鼠标穿透层，改用紧贴内容的动态窗口尺寸与 Windows 原生 <code>-webkit-app-region: drag</code> 拖拽；支持「计时 / 工时 / 双显 / 极简」四种形态、临近日程提醒、声景开关与右键快捷菜单。</sub>
</div>

---

## 核心特性

### 专注工作台 & 沉浸模式
- 支持 **倒计时（番茄钟）** 与 **正计时（Flowtime）** 双模式、自定义时长、进行中 `+5m` 延长、实时专注备注与休息倒计时。
- 完成提示条以流式中性磨砂栏呈现，不遮挡表盘与主操作按钮，一键切入短休 / 长休。
- 接入 **Windows SMTC 系统媒体控制**（支持网易云、QQ 音乐、浏览器等），并针对 **酷狗音乐（`KuGou.exe`）** 提供原生窗口控制与 WASAPI 音频播放检测；同时支持专注完成轻柔提示音与前台应用使用分布追踪。

### 桌面独立悬浮窗 & 系统托盘
- Windows 11 独立透明悬浮窗按内容自动贴合尺寸，胶囊主体由系统原生接管拖动，高分屏（125% / 200% 混合缩放）下无穿透失灵与尺寸膨胀。
- 左侧边缘展开自动切换为向右对齐，底部空间不足时自动上移并在收起后还原；支持持久化跨重启记忆位置。
- 动态系统托盘图标实时指示专注状态与剩余时间，支持托盘菜单快捷控制、单实例锁与系统休眠 / 锁屏自动结算。

### 24 小时时间块日程工作室
- 提供 **日 / 3 日 / 周** 三种视图，支持拖拽平移、底部拉升调整时长、**计划 vs 实际记录对比层** 与当前时间指针线。
- 可展开「待排程任务」侧栏一键填入空闲时段，支持标准 `.ics` 日程导入与导出。

### 待办任务与自然语言速记
- **列表 + 三列 Kanban 看板** 双视图，任务详情右侧滑出抽屉编辑，全站删除操作提供 **Undo 撤销**。
- Quick-Add 输入框支持实时解析预览芯片（中文 `!高` / 英文 `p1/p2/p3`、`@项目`、`#标签`、`预计60分`、日期时间与重复规则）。

### 统计分析、客户报告与项目工作区
- 整合 **总览统计**、**效率洞察**（0–100 专注质量分、黄金时段、8 周趋势）、**周报生成** 与 **客户工时报告**（小时费率核算，支持 Markdown / CSV / PNG / PDF 导出）。
- 侧栏直达任意项目专属工作区，聚合累计工时、任务进度与费用估算。

### 自动窗口追踪与 Obsidian 日志
- 常驻低开销 PowerShell 前台窗口与空闲监测器，支持智能归类学习规则与离座（AFK）自动暂停。
- 支持定时或手动生成当日复盘笔记并写入指定 **Obsidian** 文件夹。

---

## 视觉与交互设计

- **磨砂毛玻璃材质**：全站统一使用单色硅砂微颗粒噪点（`--frost-grain`）与高半径柔光模糊，支持在设置中实时调节 **毛玻璃透明度** 并同步至桌面悬浮窗。
- **双主题 + 5 套矿物强调色**：内置 **Obsidian Dark** 与 **Crisp Studio Light**，提供「静谧晴蓝 / 浅空淡蓝 / 冰川青蓝 / 森屿青绿 / 暖阳琥珀」五组低饱和配色，主按钮采用哑光墨色质感。
- **宽屏与高分屏自适应**：针对 `1440×900`、`1920×1080` 与 `2560×1440` 视口自适应缩放表盘、字号与双栏设置布局；统一纯矢量品牌图标（「深空钛曜 · 极简时间切环」）。
- **干净无干扰的交互细节**：移除图表点击默认焦点黄框；所有多行输入框禁用手动拖拽拉伸角标，改为纵向内容自适应高度。

---

## 快捷键一览

| 快捷键 | 作用域 | 功能 |
| :--- | :--- | :--- |
| `Ctrl + K` | 应用内 | 打开全局命令面板 / 快速搜索 |
| `Ctrl + 1` ~ `4` | 应用内 | 切换 专注 / 日程 / 待办 / 分析 页面 |
| `Ctrl + ,` | 应用内 | 打开设置 |
| `Ctrl + \` | 应用内 | 折叠 / 展开侧栏状态 |
| `Space` | 专注页 | 开始 / 暂停 / 继续专注 |
| `?` | 应用内 | 打开快捷键速查弹窗 |
| `Ctrl + Shift + M` | 应用内 | 打开 / 关闭独立桌面悬浮窗 |
| `Ctrl + Shift + F` | 全局 | 开始 / 结束专注 |
| `Ctrl + Shift + D` | 全局 | 显示 / 隐藏主窗口 |

---

## 本地数据与隐私

TimeRecoder 为纯本地优先应用，**不连接任何后端服务器，不采集任何遥测数据**。在 Windows 上，所有业务数据与窗口状态均保存在：

```text
%APPDATA%\com.timerecoder.desktop\
```

包含实时镜像的 `timerecoder-db.json`、窗口状态 `window-state.json` 及后台引擎状态；支持在 **设置 → 数据与备份** 中自定义存储位置并自动迁移，或随时导出 / 导入 JSON 备份（兼容 v1 / v2 格式）。从旧版 v1.0.3 升级时，程序会自动备份并迁移 `%APPDATA%\timerecoder\` 数据，校验通过后自动清理冗余备份与旧版缓存。

---

## 本地开发与发布

### 常用命令

```bash
npm install          # 安装依赖
npm run tauri:dev    # 启动 Tauri 2 开发模式（Rust + Vite）
npm run typecheck    # 渲染端 / Node / Electron 三端严格类型检查
npm test             # 运行前端单元测试（esbuild + node:test）
npm run tauri:build  # 本地打包 Windows x64 NSIS 安装包
```

### 目录结构

```text
TimeRecoder/
├── src-tauri/            # Tauri 2 Rust 原生后台（计时引擎、悬浮窗、媒体控制、数据迁移与存储）
├── electron/             # 保留的旧版 Electron 实现（备份分支 electron-backup）
├── src/
│   ├── assets/           # 品牌图标与双主题自然光影壁纸
│   ├── components/       # 通用组件（SpatialBar、FocusDial、FloatingWidget、CommandPalette 等）
│   ├── db/               # Dexie v2 本地数据库与 v1/v2 备份校验
│   ├── domain/           # 纯业务逻辑层（analytics、taskInput、classify、ics、obsidianLog 等）
│   ├── hooks/            # 全局调度器、专注守护、Obsidian 自动写入、快捷键
│   ├── pages/            # 六大核心工作区（Focus、Schedule、Todo、Analytics、ProjectDetail、Settings）
│   ├── store/            # Zustand 状态管理（useStore、useUIStore、useToastStore）
│   ├── styles/           # 模块化双主题磨砂毛玻璃 CSS 设计系统
│   └── types/            # 强类型领域契约
├── docs/screenshots/     # README 预览截图
├── scripts/              # Electron 启动器与零依赖测试运行器
├── tests/                # 单元测试套件
└── .github/workflows/    # CI 与 Windows GitHub Release 自动发布工作流
```

### 自动发布 GitHub Release

仓库已配置 [`.github/workflows/release.yml`](./.github/workflows/release.yml)，推送形如 `v1.0.5` 的版本标签即可在 GitHub Actions（`windows-latest`）自动完成前端校验、Rust 测试与 Tauri 2 NSIS 打包并发布到 Releases：

```bash
git tag -a v1.0.5 -m "Release v1.0.5"
git push origin master --tags
```

---

## 开源协议

基于 [Apache License 2.0](./LICENSE) 开源。
