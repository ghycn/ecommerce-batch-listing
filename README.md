<p align="center">
  <a href="https://xxm222.github.io/ecommerce-batch-listing/"><img src="docs/assets/goods-workspace.svg" width="100%" alt="电商批量上架助手 · Goods Workspace · 整理一次商品资料，按店批量保存草稿"></a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="Apache-2.0 License" src="https://img.shields.io/badge/License-Apache--2.0-315ED8"></a>
  <a href="https://github.com/XXm222/ecommerce-batch-listing/releases/latest"><img alt="最新正式版" src="https://img.shields.io/github/v/release/XXm222/ecommerce-batch-listing?label=Release&amp;color=315ED8"></a>
  <a href="https://github.com/XXm222/ecommerce-batch-listing/actions/workflows/ci.yml"><img alt="主分支构建与测试" src="https://img.shields.io/github/actions/workflow/status/XXm222/ecommerce-batch-listing/ci.yml?branch=main&amp;label=CI"></a>
  <a href="https://github.com/XXm222/ecommerce-batch-listing/releases"><img alt="发布附件累计下载次数" src="https://img.shields.io/github/downloads/XXm222/ecommerce-batch-listing/total?color=315ED8&amp;label=Downloads"></a>
</p>

<p align="center">
  <a href="docs/新手图文教程.md"><strong>📖 小白图文教程</strong></a> ·
  <a href="#3-分钟快速上手">快速上手</a> ·
  <a href="#核心能力一览">核心能力</a> ·
  <a href="#平台与类目覆盖">平台与模板</a> ·
  <a href="#交流群与支持项目">QQ 交流群</a> ·
  <a href="#开发者与-mcp">开发者与 MCP</a> ·
  <a href="https://xxm222.github.io/ecommerce-batch-listing/">官网 ↗</a>
</p>

<p align="center">
  <strong>支持拼多多 · 淘宝 / 天猫 · 抖店的开源桌面批量铺货工作台</strong><br>
  Apache-2.0 个人与企业免费商用 · 本机运行资料不出电脑 · <strong>默认保存草稿，网页可选淘宝入仓或京东待售，不自动开售</strong>
</p>

<p align="center">
  <a href="https://github.com/XXm222/ecommerce-batch-listing/releases/download/v0.2.2/GoodsWorkspace-0.2.2-win-x64.exe"><img src="docs/assets/download-windows.svg" alt="下载 Windows x64 安装包" width="156"></a>
  &nbsp;
  <a href="https://github.com/XXm222/ecommerce-batch-listing/releases/download/v0.2.2/GoodsWorkspace-0.2.2-mac-arm64.dmg"><img src="docs/assets/download-macos.svg" alt="下载 macOS Apple 芯片安装包" width="156"></a>
</p>

<p align="center">
  <sub>
    最新正式版 <a href="https://github.com/XXm222/ecommerce-batch-listing/releases/tag/v0.2.2">v0.2.2</a> ·
    <a href="https://github.com/XXm222/ecommerce-batch-listing/releases/download/v0.2.2/SHA256SUMS.txt">SHA-256 校验</a> ·
    <a href="CHANGELOG.md">更新记录</a> ·
    <a href="项目文档/README.md">架构与项目文档</a>
  </sub>
</p>

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/preview-still.webp">
  <img src="docs/assets/listing-preview.webp" width="100%" alt="电商批量上架助手桌面演示：查看三平台商品列表、选择目标平台、更换主图并逐项核对规格价格。">
</picture>
<p align="center"><sub>桌面端实拍演示（虚构商品数据）· <a href="docs/assets/preview-still.webp">查看静态大图</a></sub></p>

---

## 3 分钟快速上手

> [!TIP]
> **第一次用？强烈推荐直接看 → [📖 小白零基础图文教程（一步一图 · 13 张高清实操截图）](docs/新手图文教程.md)**
> 涵盖软件安装、比特浏览器 / Chrome 扩展连接、添加与登录店铺、Excel 三张表避坑及常见报错速查，照着点就能跑通。

1. **连接浏览器并导店**：打开本机 [比特浏览器](https://www.bitbrowser.cn/download)（免装插件、支持多店并发），在「店铺管理」点 **「从比特一键导入」** 完成免密绑定并核对登录（单店也兼容 Chrome / Edge 扩展模式）。
2. **准备商品资料（5 种方式任选）**：
   - **Excel 表格**：下载对应平台模板填好后点「上传 Excel」或「选择文件夹」批量导入；
   - **老店搬新店**：在「店铺商品采集」读取老店在售商品，连图带规格直接复用；
   - **跨店商品链接**：在「店铺商品采集 → 粘贴商品链接」批量读取公开商品，或复用店透视 Excel 和图片包。详见[链接采集与选店](docs/链接采集与选店.md)和[跨平台草稿操作与核验](docs/跨平台草稿操作与核验.md)。
   - **AI 生图出套图**：在「AI 生图」选内置 10 套商业模板或拖拽爆款图蒸馏风格，一键出合规套图；
   - **杂乱图片一键整理**：按 `Ctrl+K` 打开「AI 助手」，直接拖入无命名图片文件夹，自动看图分主图/详情图并建品。
3. **选店并发存草稿**：勾选商品 → 点「选择店铺」（支持 1–10 家店并发与多店防重调价）→ 点 **「开始填写并保存草稿」**。
4. **后台复核发布**：在「执行记录」确认草稿编号，前往各平台商家后台草稿箱核对无误后手动发布。

---

## 核心能力一览

| 模块 | 解决什么痛点 | 核心亮点 |
| :--- | :--- | :--- |
| **比特多店并发 & 一键导店** | 多店逐个切号慢、易串店、配置繁琐 | 免扩展直连比特 API（1–10 店真并发）、**一键免密批量导入比特窗口**、多店差异化调价与主图防重 |
| **AI 运营助手（`Ctrl+K` 分屏）** | 杂乱素材不会理、报错看不懂、建品慢 | 右侧非模态分屏副驾驶、**拖入无命名素材文件夹看图分主图/详情/SKU色图**、缩略图预览与确认卡存草稿 |
| **原生 AI 生图工作台（BYOK）** | 缺美工、换图防同质化慢、不会写提示词 | **10 套离线商业模板画廊**、拖拽结构化风格蒸馏、积木式自由组合、4 大生图协议 + 免费 `/models` 模型探测 |
| **三平台新类目自适配 Agent** | 新类目必填属性/枚举值各异、适配慢 | 拼多多 / 抖店 / 淘宝下拉探测、**候选 → 验证 → 启用**三态缓存（0 Token 复用）、**一键导出店铺专属标准 Excel** |
| **安全排障与脱敏诊断包** | 平台改版报错不好反馈、担心隐私泄漏 | 白名单脱敏（绝不含账号/Cookie/密钥/手机号）、明文预览、支持**一键上报或本地导出 JSON** |
| **本机 MCP 服务（23 个工具）** | 外部 Agent 无法安全联动本机铺货链路 | `127.0.0.1:19527/mcp`（Bearer 鉴权），无缝接入 Cursor / Claude Desktop / OpenClaw |

<details>
<summary><strong>点击展开查看各模块详细特性说明</strong></summary>

### 1. 比特浏览器免扩展直连 · 多店并发与一键防重

- **一键免密批量导店**：自动连接本机比特浏览器 API（`http://127.0.0.1:54345`），在「店铺管理」一键列出所有 Chrome 窗口，勾选即可批量建店并支持三平台比特窗口免密浏览器态（系统浏览器扩展模式保留为兼容兜底）。
- **1–10 家店铺真并发**：按比特窗口物理隔离调度，默认 3 并发（设置可调），同店严格串行、跨店互不干扰。
- **多店一键防重与差异化调价**：勾选 2 家及以上店铺时，支持自动为 2/3/… 号店错峰重排主图、追加 `S2-`/`S3-` SKU 前缀、按比例/固定金额调价及价格尾数（`.9` / `.8` / `.99`），绝不污染原商品库。

### 2. 右侧分屏「AI 运营助手」与杂乱文件夹看图整理

- **非模态分屏 + 快捷键 `Ctrl+K`**：点开时左侧工作区自动让位，一边看商品表/执行记录一边指挥 AI；长耗时任务支持随时点「停止」取消。
- **杂乱图片目录一键看图归类**：拖入本地无命名素材文件夹后，自动执行 **0 Token 本地初筛（SHA-256 去重、过滤 `<300px` 图标与坏图、安全目录护栏）→ 视觉模型缩略图批量看图排序**，自动选出首图、主图轮播、详情图、颜色 SKU 图并反推标题与属性。
- **受控工具调用 + 确认卡**：支持排查失败任务（含是否掉进页面模式与各步耗时）、补齐本地商品属性、按店铺类目建品入库；所有跑店/导出/上报动作均以确认卡片呈现，绝不越权自动发布。

### 3. 原生桌面端「AI 生图工作台」（BYOK，软件不抽成）

- **10 套离线精选电商模板画廊**：内置首图棚拍、合规白底、卖点信息图、3D 爆炸结构、分屏对比、礼盒陈列、服饰穿搭/工艺微距、食品食欲微距、3C 科技轮廓光等 10 套可视化模板，支持主图/轮播/详情三池积木自由组合。
- **拖拽式结构化风格蒸馏**：拖入爆款参考图（或直接选商品库老图），自动剥离原商品与品牌词提取可复用风格模板；支持双图锁品复刻；Gemini 渠道做蒸馏时自动升舱至 `gemini-2.5-flash` 视觉模型并在中转不支持时优雅回退。
- **4 大主流协议 + 免费「探测模型」**：支持 Gemini / Nano Banana 原生、OpenAI 兼容中转站、火山方舟即梦 Seedream、阿里云百炼通义万相 DashScope；免费「探测模型」自动标出「生图 / 垫图 / 识图蒸馏」能力，出图后自动居中裁切并压至 `<3MB`。

### 4. 三平台「新类目自适配 Agent」与专属标准 Excel

- **三态安全治理（候选 → 验证通过 → 正式启用）**：脚本读取拼多多模板、抖店 Schema 与淘宝下拉可选项，Agent 仅在首次遇到新类目时介入生成声明式 JSON 规则；草稿保存读回验证通过后可一键正式启用，后续同品类 **0 Token、0 延迟**复用，并硬拦截 3C 认证/许可证/保质期等敏感合规项。
- **一键导出店铺 × 类目专属标准 Excel**：在「设置 → 类目自动适配」或 AI 助手中探测类目后，可直接导出预填好准确类目路径、店铺运费模板、全部必填属性及合法选项提示的标准 `.xlsx`，填完 100% 原样导回。

</details>

---

## 选择本机 CLI 或兼容 API

打开「设置 → 工作台与数据 → Agent 自动纠错与类目适配 → 管理模型与规则」。桌面端默认沿用兼容 API。也可以先在终端登录本机 CLI，再在「调用方式」选择后端并保存。每种 CLI 单独记住模型和推理强度，切回 API 会保留原有地址、模型和加密密钥。

| 选项 | 调用方式 | 选「最高」时传入的强度 |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/noninteractive/) | `codex exec` | `xhigh` |
| [Claude Code](https://code.claude.com/docs/en/cli-reference) | `claude --print` | `max` |
| [Antigravity](https://antigravity.google/docs/cli/headless/) | `agy` 流式 JSON | `max` |
| 兼容 API | `/chat/completions` | 由接口和模型决定 |

- 「重新检测」只检查版本。「验证连接」会发送一条要求返回 OK 的测试请求。CLI 在本机启动，实际推理可能联网并消耗账号额度。若强度不受支持，可选「CLI 默认」并将模型名留空。登录失败或超时会保留原流程，不会自动改用其他账号或 API。
- 文本后端供采集、任务纠错、类目适配、AI 运营助手和分镜文案使用。识图和生图使用独立图像服务。
- 应用在临时目录执行固定命令，通过标准输入传递文本，不允许页面传入可执行文件路径或启动参数。每轮 CLI 使用独立上下文，最多同时运行 3 个推理进程。应用工具请求仍需逐项校验。
- Codex 调用会忽略个人 `config.toml`，Claude Code 使用安全模式，Antigravity 使用计划模式和严格工具权限。请使用正式安装的 CLI 和该程序自己的登录方式。应用不会把兼容 API 的密钥传给 CLI，也不加载终端的自定义别名。macOS 没有提供代理环境变量时，如果 ChatGPT、登录与 API 地址都使用同一个本机 HTTP 代理，Codex 子进程会沿用这条线路，系统代理设置保持不变。如检测到登录失效、额度不足或不支持的参数，扩展脚本页会显示原因，并暂缓新脚本学习一分钟。

## 采集与扩展脚本

在模型设置中开启「采集缺少字段时使用扩展脚本」。如需辅助填写京麦新建页，可另开标题和货号自动定位。两项默认关闭。

1. 优先使用内置脚本。缺字段时查找本机已验证的同平台、站点和步骤。命中后直接在当前商品上执行，不调用模型。
2. 没有匹配步骤时，只把字段类型、候选结构和编号给模型。程序再次读取原页面，核对商品身份、控件唯一性及结果，再保存可复用的步骤。并发窗口可共享相同结构的判断，各自核对商品。短时间内相同失败会暂停请求 60 秒，切换后端后立即重新判断。
3. 当前支持链接标题、主图、详情图及京东公开页的来源类目，拼多多、淘宝与京东店铺的原商品标题，抖店同编号详情结构，以及京麦和千牛特定新建页的空白标题和商家货号。模型不能生成任意 JavaScript、修改应用源码、填写新价格或库存、替你提交。自动恢复脚本只在原任务实际恢复成功后记录。
4. 在「店铺商品采集 → 扩展脚本」查看复用次数、模型调用、脚本步骤和历史版本。可停用、固定或回滚。回滚后自动固定，取消固定后允许更新。勾选「仅使用本地脚本」会关闭采集、自动定位和自动恢复中的模型请求，手动诊断、类目适配和助手仍可用。

**桌面多店采集**可从「店铺商品采集 → 我的店铺 → 多店采集」进入。先选店并读取在售列表，再逐店搜索、勾选，每店最多 50 件。点击「按店导出」后选一个目录，程序会新建子目录，每店单独生成 Excel 或压缩包。不同窗口按店铺并发设置执行，共用同一个窗口的店铺依次处理。可单独停止某店或全部停止，失败的店铺可单独重试。

## 任务异常自动诊断与恢复

桌面端进入「设置 → 工作台与数据 → Agent 自动纠错与类目适配 → 管理模型与规则」。配置模型后，在「任务异常处理」中按需勾选自动诊断、读取原页面、自动恢复并保存。新配置默认关闭这三项。只开诊断时，Agent 会给出建议，等待你处理。

- 诊断会向配置的模型发送任务错误及商品资料（含价格和库存），授权后还会发送能读取到的原页面字段或登录核验状态。并发店铺可能同时调用模型并分别产生费用。
- 每个店铺占用原浏览器窗口，独立诊断。每项任务最多自动恢复一次，成功后继续该店剩余商品。可在进度窗口选中商品后点击「暂停此店」，也可以暂停全部。共享系统浏览器扩展的店铺仍需串行运行。
- 拼多多原填写页经核验后可处理普通通知、等待表单稳定或等待已提交的图片上传完成。拼多多接口任务需已有商品编号及提交编号。其他平台按适配器能力诊断或核对原记录，不自动导航到新的填写页纠错。
- 已尝试保存的任务只核对原记录，不重复提交。验证码、店铺不符、原记录无法确认或恢复失败时，请查看「执行记录 → Agent 处理记录」和任务日志，按提示处理。

<a name="类目覆盖现状"></a>

## 平台与类目覆盖

> [!NOTE]
> 软件坚持**只对真店跑通的范围宣称可用**。遇到未适配的复杂规格或特殊资质流程会明确停止并引导导出脱敏诊断包，绝不盲填。

| 平台 | 已验证可保存草稿范围 | 使用前注意事项 | 标准 Excel 资料 |
| :--- | :--- | :--- | :--- |
| **拼多多** | 普通商品、服饰 `spec_module` 多规格、汽配多选与父子级联属性、到店安装 | 核对拼单价与单买价；新类目可先用「类目自动适配」导出专属 Excel | [模板](resources/templates/商品资料模板.xlsx) · [示例](resources/templates/商品资料示例.xlsx) |
| **淘宝 / 天猫** | 常规单规格、双维度多规格（含 C 店与天猫）及乘用车轮胎等标准类目 | 支持 3:4 主图、白底图、卖点图、视频 ID 与下拉选项自适配探测 | [模板](resources/templates/淘宝商品资料模板.xlsx) · [示例](resources/templates/淘宝商品资料示例.xlsx) |
| **抖店** | 乘用车轮胎（24 项属性 / 14 项必填）及新类目 Schema 自适配 | 首次需在「店铺管理」核对绑定后台店铺编号 | [模板](resources/templates/抖店商品资料模板.xlsx) · [示例](resources/templates/抖店商品资料示例.xlsx) |
| **京东 / 京麦（联调中）** | 「小号」类目已实测保存草稿并读回 5 张主图、4 张规格图和 20 张详情图。模板填 1 张白底图，系统为每个 SKU 上传并逐行核对，已用 4 个 SKU 验证。待售流程尚未实测。 | 类目用 `>` 分隔，品牌和销售属性使用后台完整名称。同一时间有多条同名草稿时需核对编号。「放入待售」对应「提交暂不上架」，只想存草稿请选择「保存草稿」 | [模板](resources/templates/京东商品资料模板.xlsx) · [示例](resources/templates/京东商品资料示例.xlsx) |

<details>
<summary><strong>已有在售商品，如何一键采集复用图片和规格？</strong></summary>

打开「店铺商品采集」，选择来源店铺并勾选 1–50 件在售商品：单件导出为 Excel，多件打包为 ZIP。

- **拼多多**：可直接点击「存入资料库」，重复采集时保留已有本地修改；
- **淘宝 / 天猫、抖店**：支持导出含图 Excel 后在「商品资料」导入，或通过 MCP `read_shop_listing_detail` 直接入库；
- 支持跨平台复制独立资料（保留图片和规格，清空原店铺绑定）及批量导出交给运营同事复用。

</details>

---

## 开源许可与类目适配服务

- **免费商用（Apache-2.0）**：全部代码与能力（含原 Pro 功能）均按 [Apache License 2.0](LICENSE) 开源，**个人自营网店、企业多店运营及团队内部部署均可免费商用**。
- **类目适配政策**：
  - **自行适配免费**：欢迎依据源码自由扩展任意平台或叶子类目，欢迎提交 PR 共建；
  - **代做类目适配收费**：若无研发团队、需要针对特定平台 / 叶子类目 / 特殊资质流程做专项适配与真店联调，请通过 QQ 交流群（`1074746140`）或邮箱 [suhmyh@foxmail.com](mailto:suhmyh@foxmail.com) 联系（附经营平台、类目路径与规格示例）。
- **二次分发须注明出处**：依据 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)，无论是否修改或商用，**二次分发源码、重新打包或发布衍生项目时，必须清晰保留原项目名称与仓库地址**（`电商批量上架助手 / 商品运营台项目 · https://github.com/XXm222/ecommerce-batch-listing`），并随附完整的 `LICENSE` 与 `NOTICE` 文件。

---

## 开发者与 MCP

维护代码时可先看[项目结构与回归检查](docs/项目结构与回归检查.md)。日常操作见[跨平台草稿操作与核验](docs/跨平台草稿操作与核验.md)。

<details>
<summary><strong>通过本机 MCP（23 个工具）接入 Claude Desktop / Cursor / OpenClaw</strong></summary>

在「设置 → 连接与环境 → MCP 通道」开启服务并点击「复制配置」（`127.0.0.1:19527/mcp`，内含独立 Bearer 密钥，请勿外泄）。首次接入建议先执行只读测试：

> 查看淘宝商品模板，列出必填字段和图片要求。不要修改资料或保存草稿。

- **基础资料、采集与草稿（15 个）**：工作台状态、店铺列表、模板规范（`get_template_spec`）、在售商品列表与详情采集（`read_shop_listings` / `read_shop_listing_detail`）、导入与增改商品（`import_paths` / `upsert_product` / `list_products`）、保存草稿（`save_to_draft`）与任务查询（`get_tasks`）等。
- **AI 生图与审图入库（8 个）**：`ai_image_list_providers`、`ai_image_import_references`、`ai_image_generate_titles`、`ai_image_plan_slots`、`ai_image_generate_slot`、`ai_image_generate_batch`、`ai_image_preview_asset`、`ai_image_commit_product`。

完整实现见 [electron/mcp-server.ts](electron/mcp-server.ts)。

</details>

<details>
<summary><strong>本地开发、测试与打包命令（Electron + React + TypeScript + SQLite）</strong></summary>

与 [CI](.github/workflows/ci.yml) 对齐 Node.js 24.19.0 / pnpm 11.19.0：

```bash
git clone https://github.com/XXm222/ecommerce-batch-listing.git
cd ecommerce-batch-listing
pnpm install --frozen-lockfile
node node_modules/electron/install.js
pnpm dev
```

调试链接采集和商品编辑时，可单独运行 `pnpm dev:web`，浏览器打开 [本机网页调试](http://127.0.0.1:5179/)。后台使用 Electron 读取商品和图片，前端由 Vite 热更新。网页调试库与桌面版独立，刷新后保留已保存的商品。默认仅模拟上架。Mac 上打开本机指标看板后，可按需启用以下模式。

- `GOODS_WEB_CHECK_SESSIONS=1 pnpm dev:web` 可在「店铺管理」逐店核对千牛、抖店和京麦登录，仍然模拟上架。
- `GOODS_WEB_DRAFTS=1 pnpm dev:web` 会启用真实店铺写入。右上角显示「草稿 / 入仓 · 不开售」。登录凭据由指标看板管理，店铺关联和任务保存在独立的网页资料库。修改后台代码后需重启服务。
- `pnpm dev:web:drafts:ai` 使用真实店铺会话，限定为保存草稿，禁止发布、入仓或放入待售。支持网页采集、目标平台类目匹配、字段定位和受限异常恢复。用「设置 → 网页扩展脚本 → 模型与脚本库」查看本次调用和复用次数。没有已选后端和 API 地址时默认使用已登录的 Codex CLI，切换后记住选择。模型调用可能消耗账号额度。先运行内置脚本，再查本地规则，缺失步骤通过校验后保存。使用 `GOODS_WEB_SCRIPTS_ONLY=1` 可限制为仅复用已有脚本。普通 `pnpm dev:web` 仍默认模拟上架。

不启用真实店铺写入时，也可以单独验证采集脚本和后端选择。

```bash
GOODS_WEB_CLI=1 GOODS_WEB_COLLECT_AGENT=1 pnpm dev:web
```

在「设置 → 网页扩展脚本 → 模型与脚本库」选择模型并保存。也可在启动时指定 `GOODS_WEB_AGENT_PROVIDER=codex`、`claude` 或 `agy`，按需设置 `GOODS_WEB_AGENT_MODEL` 和 `GOODS_WEB_AGENT_EFFORT`（`default`、`low`、`medium`、`high`、`max`）。指定 CLI 同样会开启本次网页选择权限。启动时明确指定的后端优先于上次选择。默认启动不会读取上次保存的 CLI 选择。

兼容 API 由服务端配置 `GOODS_WEB_AGENT_URL`、`GOODS_WEB_AGENT_MODEL` 和云端需要的 `GOODS_WEB_AGENT_KEY`。网页资料库只保存后端选择和 CLI 模型选项，不向前端返回服务器地址、密钥或程序路径。真实草稿模式下可按需增加 `GOODS_WEB_AGENT=1` 开启异常诊断、原页面读取和一次受限恢复，另设 `GOODS_WEB_LOCATE=1` 启用京麦自动定位。网页模拟模式不会调用任务诊断模型。

在「商品资料」点击商品的平台标签可改为京东。请核对京麦完整类目、品牌、规格、图片、价格、库存与运费模板，再勾选同平台商品，点击「选择店铺」。后台会先核验所有目标店铺身份。

使用指标看板已登录的店铺时，千牛、京麦、抖店各店复用一个专用页签。重新连接会按店铺和浏览器进程找回原页。关闭工作页后，继续任务会补开一个。京麦需要弹出编辑页时，程序核对来源和草稿编号后才回收自己的列表页。请在单独的页签手动编辑商品。

看板开启隐私锁时，商品运营台有独立的验证会话。连接显示已锁定时，在「店铺管理」或选择店铺的窗口点击「解锁指标看板连接」，在系统弹窗完成验证。验证凭证只保留在当前后台进程内。超时、锁定或重启后需要重新验证。

千牛网页草稿优先匹配推荐类目。若资料提供完整路径，推荐未命中时还会在店铺发布历史中核对路径。以图发品首批合计上传最多 20 张主图和详情图，其余详情图在编辑器中补入并核对顺序。千牛可能在编辑期间自动保存，遇到中断先核对当前表单和草稿箱。收到保存回执后，程序尝试只读核对草稿编号、商家编码、价格库存和图片。页面仅显示保存提示时仍需人工复核。

- 默认「保存草稿」。京东商品资料的上架方式须为「保存草稿」。千牛找不到明确的保存草稿按钮时停止。抖店只支持保存草稿。
- 也可以明确选择淘宝「放入仓库」或京东「放入待售」。这会使用本机商品资料新建商品并正式提交，不修改既有草稿或商品库里的上架设置。提交后会在淘宝仓库或京麦「已下架」列表核对结果，开售需在商家后台手动操作。
- 遇到「保存结果待核对」请先检查目标店铺的对应列表，避免重复提交。

常用校验与构建命令（可用 `GOODS_WORKSPACE_DATA_DIR` 指定独立测试数据目录）：

```bash
pnpm format:check   # Prettier 格式校验
pnpm typecheck      # 前后端 TypeScript 类型检查
pnpm test           # 全仓库自动化测试
pnpm build          # 生产构建

# 构建后可在 macOS 运行这两项独立窗口回归，使用临时资料库和模拟响应
pnpm exec electron tests/agent-desktop-electron.cjs
pnpm exec electron tests/page-agent-electron.cjs
```

</details>

[使用文档与架构说明](项目文档/README.md) · [报告问题](https://github.com/XXm222/ecommerce-batch-listing/issues/new) · [查看 Issues](https://github.com/XXm222/ecommerce-batch-listing/issues)

---

## 同系列开源项目

- **[ShopPulse](https://github.com/XXm222/shop-pulse)**（MIT 开源免费商用）：铺完货后的日常盯盘与客服复盘搭档——多平台电商经营监控 + 客服聊天自动质检，已适配拼多多、淘宝 / 天猫、抖店、京东，内置指纹浏览器多店定时采集与只读 MCP，纯 SQLite + Docker 开箱即用。

---

## 交流群与支持项目

<table>
  <tr>
    <td align="center" width="50%">
      <strong>💬 加入 QQ 讨论群</strong><br>
      <sub>电商批量上架讨论群 · 群号 <code>1074746140</code></sub><br><br>
      <img src="docs/assets/qq-group.png" width="190" alt="QQ 交流群二维码 · 电商批量上架讨论群（群号 1074746140）"><br><br>
      <sub>进群前请先阅读 <a href="docs/新手图文教程.md">小白图文教程</a>；<br>反馈报错请附软件导出的「脱敏诊断包」或诊断截图。</sub>
    </td>
    <td align="center" width="50%">
      <strong>☕ 请作者喝杯咖啡</strong><br>
      <sub>自愿赞赏 · 感谢支持持续维护与适配</sub><br><br>
      <img src="docs/assets/alipay-coffee.jpg" width="190" alt="支付宝赞赏码 · 请作者喝杯咖啡"><br><br>
      <sub>如果本工具帮你省下了做图与逐店铺货的时间，<br>欢迎点个 <strong>Star ⭐</strong> 或扫码请作者喝杯咖啡！</sub>
    </td>
  </tr>
</table>

<sub>第三方依赖与浏览器组件适用各自许可，详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。</sub>
