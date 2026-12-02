# Ozon 当前状态

更新时间：2026-12-02（阶段 1 工程整理完成，未升业务版本号；当前产品版本保持 **V1.89 / 0.7.7**，工作台本地源码 `21da35689892e3c7ec3c492dc9afa823fcde5842` 含内嵌扩展 `v0.7.7` **待由 Codex 部署上线**，独立分享版 `0.7.7` 已构建；**无新增 D1 迁移**）。
用途：新对话快速续接。详细过程按需查 [CHANGELOG](CHANGELOG.md) 和 [历史入口](docs/history/README.md)，不把历史待办当作当前任务。

## 当前版本与结论

- **V1.89 / 0.7.7（单品快速核价「18% 目标采购上限」方案 A 暖琥珀红线卡双线升级；工作台本地提交 `21da356` 待上线，无新增 D1 迁移）**：
  - **方案 A 暖琥珀红线卡**：[quick-pricing-panel.js](ozon-erp-collector-extension/quick-pricing-panel.js) 与 [quick-pricing-panel.css](ozon-erp-collector-extension/quick-pricing-panel.css)（已同步工作台）将 `.qp-result` 重构为结构化对比卡：浅琥珀底 `#fffbeb` + 左侧 `4px` 实线 `#d97706`，标签 `12px`（`#92400e`），上限金额 `22px` 粗体 `#b45309`（`tabular-nums`）；「保底参考（黑标=绿标）18% 上限」自动降级为虚线暖灰边框区分，完整计算利润时右侧展示达标/未达标圆角利润胶囊（`.qp-profit-pill`）。保留全部原有核价公式、`#000000`/`#a92323`/`#e4f4e8` 高对比颜色及测试契约。
  - **验证与双版 SHA-256**：工作台扩展 `FF15D67EB4899909F44521F1E3CD9309B8C380E5233F113CCE6D66A27F6C8C0E`；独立分享版 `753853429E962212FBE4697B7BED6D967C6160D3549496D0F1FC14411DDC8E10`（含 `0.7.7` 与 `.qp-ceiling-amount`，零工作台域/凭证泄漏）。回滚目录 `_备份_20261202_v189_procurement_ceiling_amber_before`。
- **历史版本**：`V1.88 / 0.7.6`（UI UX Pro Max 商品池升级、可搜索范围浮层与三段式核价，已包含于 V1.89 提交中）及 `V1.59–V1.87` 详情已归档至 [2026-12-02 阶段状态归档](docs/history/PROJECT_STATUS-2026-12-02-v159-v188.md) 与 [CHANGELOG](CHANGELOG.md)。

## 当前待验收与已知边界

- **当前 V1.89 / 0.7.7（含 V1.88 UI 升级）待线上部署与双版实机验收**：工作台本地源码 `21da35689892e3c7ec3c492dc9afa823fcde5842`（基于 `33d78f95248ee1c944f834af14d62db30e7e96a5`，含内嵌扩展 `v0.7.7`，无新增 D1 迁移）待由 Codex 部署上线；覆盖重载 **工作台版 `v0.7.7`** 与 **独立分享版 `0.7.7`** 后，在真实浏览器验收：
  1. **快速核价「18% 目标采购上限」方案 A 暖琥珀红线卡**：核对待填成本、已填达标、超上限未达标与无黑标保底参考 4 种态；
  2. **商品池高密度表格与右侧三段式核价（V1.88 延续）**：分段状态标签、语义状态胶囊与静默备注、SKU 点击复制、键盘 `↑`/`↓` 切商品及右侧通栏 `保存并标记已复核`；
  3. **可搜索设备/批次范围浮层与「导入新批次」收敛（V1.88 延续）**：检索历史日期/设备、活跃批次 `待处理 X/Y`、已清完历史折叠与待入池筛选。
- **V1.87 类目扫描待实机验收**：线上 Revision 115 已含分段与跳段能力，重载 `0.7.7` 后可在 ¥100–300 密集类目验证二分拆段、跳段待续扫与状态徽章。
- **环境与边界**：本机未配置 Playwright（浏览器 E2E 未运行）；登录、CAPTCHA 与平台验证由用户处理；1688 自动搜款主线继续暂停；`AGENTS.md` 双线同步交付规则持续生效；常规 `_备份_*` 保留最新 5 份（独立 `_旧文件备份_...` 不计入）。

## 下一阶段既定路线（已三方对齐）

- **阶段 1：工程整理（已完成，不发版）**：`PROJECT_STATUS.md` 瘦身与历史归档、统一测试清单 `tools/test-suite.json`（补齐 1688/拼多多至 `verify-project.ps1`）、`.gitattributes` 换行规范、`git gc --prune=now`。
- **阶段 2：V1.90（扫描性能诊断只读埋点 → 实测驱动）**：记录 `saveMs`、`batchBytes`、`idbLookupMs`、`readCardsMs`、`sampleTotalMs` 及均值/峰值/后期衰减趋势；先在同一真实类目实测 ≥1000 件商品再决定是否优化存储，不为了优化而优化。
- **阶段 3：V1.91（统一价格解析器、核价常量与共享核心防漂移锁）**：严守现有定价、采购上限与利润率零非预期变化，为「正式上限 vs 保底参考」差异建立契约测试。
- **暂缓**：独立版 `build-standalone.mjs` 构建架构重构，后续按需推进。

## 按任务查阅与服务入口

- 改动模块、测试与发布要求：[开发与验收指引](docs/开发与验收指引.md)；迭代规划：[迭代计划](docs/迭代计划.md)；实机验收：[真实浏览器验收清单](真实浏览器验收清单.md)。
- 1688 / 拼多多规则：[Agent README](pinduoduo-agent/README.md)；历史入口：[历史归档目录](docs/history/README.md)。
- [GitHub 仓库](https://github.com/yehui1285-tech/ozon) · [个人工作台](https://deep-breath-design-desk.yehui1285.chatgpt.site/ozon/pool) · [核价网页](https://yehui1285-tech.github.io/ozon/feishu.html?v=20260720)
