# Ozon 当前状态

更新时间：2026-12-02（已完成工作台 V1.90 本地源码提交 `433f3ee87c0491d70fc6712f3ab2cf49e71b1085` 含内嵌扩展 `v0.7.8` **待由 Codex 部署上线**；V1.89 提交 `21da356` 线上 Revision 117 已上线；独立分享版 `0.7.8` 已构建；**无新增 D1 迁移**）。
用途：新对话快速续接。详细过程按需查 [CHANGELOG](CHANGELOG.md) 和 [历史入口](docs/history/README.md)，不把历史待办当作当前任务。

## 当前版本与结论

- **V1.90 / 0.7.8（类目扫描只读性能诊断埋点；工作台本地提交 `433f3ee` 待上线，无新增 D1 迁移）**：
  - **纯只读耗时埋点（零扫描行为改动）**：[category-scanner.js](ozon-erp-collector-extension/category-scanner.js) 通过 `performance.now()` 测量 `reader.read`（`readCardsMs`/`Count`/`MaxMs`）、`pruneScrolledCards`（`pruneMs`/`Count`/`MaxMs`）与上次采样发送往返（`prevSampleRttMs`），随 `categorySample.perfDelta` 上报；[category-background.js](ozon-erp-collector-extension/category-background.js) 按有界结构聚合 `sampleTotal`、`save`（含 `save(batch)` / `advance(batch)`）、`idbLookup`、`cloudLookup`、`readCards`、`prune`、`sampleRtt` 及节流 `batchBytes`，通过仅在内存累加、切页/暂停/停止才写入的 `pendingPerfOverlay` 避免产生额外存储写，并保留「前 5 条早段基准 + 后 35 条最近里程碑（上限 40 条）」导出 `decayComparison`；[category.js](ozon-erp-collector-extension/category.js) 与 [category.css](ozon-erp-collector-extension/category.css) 在 `#efficiencyBar`（`.eff-perf-line`）及 `#diagnosticOverview` 实时展示均值/峰值/批次体积。
  - **验证与双版 SHA-256**：Ozon `tools\build-release.ps1`（统一 `26/26` 测试、语法、网页 SHA-256、版本与备份检查）及 `test-category-scanner.mjs`、`test-category-background.mjs` 新增断言全数通过；工作台 `check:ozon-shared`、`tsc --noEmit`、`check-release-version.mjs`（`V1.89 → V1.90`）、`280 / 280` 单测与 `vinext build` 全数通过。双版 SHA-256：工作台扩展 `5EBD70A749D3076AC33D00C6590019711797AD23F48E9977F76571DBFC64901F`；独立分享版 `EF1D7C9D28BF879FEA58C3618D93E87DE17CB3DBA0F18B77A6F3AA1E88D4446D`（含 `0.7.8`、`perfDelta`、`summarizePerf`、`eff-perf-line`，零工作台域/凭证泄漏）。回滚目录 `_备份_20261202_v190_scan_perf_diagnostics_before`。
- **前序版本与历史归档**：`V1.89 / 0.7.7`（`21da356`，Revision 117 已上线）与阶段 1 工程整理已并入 [CHANGELOG](CHANGELOG.md)；`V1.59–V1.88` 详情见 [2026-12-02 阶段状态归档](docs/history/PROJECT_STATUS-2026-12-02-v159-v188.md)。

## 当前待验收与已知边界

- **当前 V1.90 / 0.7.8（含 V1.89 UI 与 V1.90 只读性能埋点）待线上部署与大类目真实基准实测**：工作台本地源码 `433f3ee87c0491d70fc6712f3ab2cf49e71b1085`（基于 `21da35689892e3c7ec3c492dc9afa823fcde5842`，含内嵌扩展 `v0.7.8`，无新增 D1 迁移）待由 Codex 部署上线；覆盖重载 **工作台版 `v0.7.8`** 与 **独立分享版 `0.7.8`** 后：
  1. **≥1000 件同一真实大类目性能摸底（决定下一步是否优化存储）**：选一个至少 1000 件商品的真实类目连续扫描，导出 `Ozon类目运行诊断-*.json` 查看 `perf.save`、`perf.readCards`、`perf.sampleTotal`、`perf.idbLookup`、`perf.batchBytes` 及 `perf.decayComparison`（早段 vs 后期均值变化），**仅在实测证明存储写入确为主要瓶颈时再优化保存机制，不为了优化而优化**；
  2. **V1.89 快速核价方案 A 现场复核**：如有需要，在 `/ozon/pool` 与独立版确认暖琥珀 `18% 目标采购上限` 卡片视觉表现。
- **环境与边界**：本机未配置 Playwright（浏览器 E2E 未运行）；登录、CAPTCHA 与平台验证由用户处理；1688 自动搜款主线继续暂停；`AGENTS.md` 双线同步交付规则持续生效；常规 `_备份_*` 保留最新 5 份（独立 `_旧文件备份_...` 不计入）。

## 下一阶段既定路线

- **V1.90 已实现待实测**：先回收 ≥1000 件大类目诊断 JSON 数据（再按数据结论决定是否追加存储热冷分层优化）。
- **V1.91（统一价格解析器、核价常量与共享核心防漂移锁）**：严守现有定价、采购上限与利润率零非预期变化，为「正式上限 vs 保底参考」差异建立契约测试。
- **暂缓**：独立版 `build-standalone.mjs` 构建架构重构，后续按需推进。

## 按任务查阅与服务入口

- 改动模块、测试与发布要求：[开发与验收指引](docs/开发与验收指引.md)；迭代规划：[迭代计划](docs/迭代计划.md)；实机验收：[真实浏览器验收清单](真实浏览器验收清单.md)。
- 1688 / 拼多多规则：[Agent README](pinduoduo-agent/README.md)；历史入口：[历史归档目录](docs/history/README.md)。
- [GitHub 仓库](https://github.com/yehui1285-tech/ozon) · [个人工作台](https://deep-breath-design-desk.yehui1285.chatgpt.site/ozon/pool) · [核价网页](https://yehui1285-tech.github.io/ozon/feishu.html?v=20260720)
