import assert from "node:assert/strict";
import fs from "node:fs";

await import(`../ozon-erp-collector-extension/store-scanner-core.js?test=${Date.now()}`);
const core = globalThis.OzonStoreScannerCore;

assert.ok(core, "store scanner core must be installed");
const serial = core.createSerializedExecutor();
const serialOrder = [];
await Promise.all([
  serial(async () => { await new Promise((resolve) => setTimeout(resolve, 15)); serialOrder.push("progress"); }),
  serial(async () => { serialOrder.push("delete"); }),
  serial(async () => { serialOrder.push("pause"); }),
]);
assert.deepEqual(serialOrder, ["progress", "delete", "pause"]);
assert.deepEqual(core.mergeAttemptObservedSkus(["3", "1"], ["2", "1", "3"]), ["3", "1", "2"]);
assert.equal(core.storeResultStorageKey("hj025"), "ozonStoreQualifiedProductsV2:hj025");
assert.notEqual(core.storeResultStorageKey("hj025"), core.storeResultStorageKey("other-store"));
const mergedStoreState = core.mergeStoreState(
  { observedSkus: ["1"], pendingLinks: ["https://www.ozon.ru/product/old-1/?at=x"], products: { "1": { sku: "1", competitor: "¥122.49", competitorReady: true } } },
  { observedSkus: ["2", "1"], pendingLinks: ["https://www.ozon.ru/product/new-2/?at=y"], products: { "1": { sku: "1", competitor: "", competitorReady: false }, "2": { sku: "2" } } },
);
assert.deepEqual(mergedStoreState.observedSkus, ["1", "2"]);
assert.deepEqual(mergedStoreState.pendingLinks, ["https://www.ozon.ru/product/new-2/"]);
assert.equal(mergedStoreState.products["1"].competitor, "¥122.49");
assert.equal(mergedStoreState.products["1"].competitorReady, true);
assert.equal(core.sellerKeyFromUrl("https://www.ozon.ru/seller/hj025/"), "hj025");
assert.equal(core.sellerKeyFromUrl("https://www.ozon.ru/product/example/"), "");
assert.equal(core.normalizeSellerUrl("ozon.ru/seller/hj025/?miniapp=seller_123"), "https://www.ozon.ru/seller/hj025/");
assert.equal(core.normalizeSellerUrl("https://example.com/seller/hj025/"), "");
const parsedStores = core.parseStoreUrlList(`
https://www.ozon.ru/seller/hj025/
ozon.ru/seller/second-store/
https://www.ozon.ru/seller/hj025/?duplicate=1
not-a-store
`, 50);
assert.deepEqual(parsedStores.urls, ["https://www.ozon.ru/seller/hj025/", "https://www.ozon.ru/seller/second-store/"]);
assert.equal(parsedStores.duplicateCount, 1);
assert.deepEqual(parsedStores.invalid, ["not-a-store"]);
assert.equal(core.shouldAutoSkipStore(999, 0), false);
assert.equal(core.shouldAutoSkipStore(1000, 2), true);
assert.equal(core.shouldAutoSkipStore(1000, 3), false);
assert.equal(core.shouldAutoSkipStore(1120, 1), true);
assert.equal(core.autoSkipDisposition(499, 0), null);
assert.deepEqual(core.autoSkipDisposition(500, 0), { code: "zero-match-500", observedThreshold: 500, qualifiedLimit: 1 });
assert.equal(core.autoSkipDisposition(500, 1), null);
assert.equal(core.autoSkipDisposition(999, 2), null);
assert.deepEqual(core.autoSkipDisposition(1000, 2), { code: "low-yield-1000", observedThreshold: 1000, qualifiedLimit: 3 });
assert.equal(core.autoSkipDisposition(1000, 3), null);
assert.deepEqual(core.classifyStoreFinish({ reviewing: true, forwardReachedBoundary: true, pendingCount: 0 }), { status: "completed", complete: true, note: "已完成（省略剩余反向复查）" });
assert.deepEqual(core.classifyStoreFinish({ reviewing: true, forwardReachedBoundary: true, pendingCount: 2 }), { status: "partial", complete: false, note: "部分完成：仍有2个商品待复查" });
assert.deepEqual(core.classifyStoreFinish({ reviewing: false, forwardReachedBoundary: false, pendingCount: 0 }), { status: "skipped", complete: false, note: "提前结束当前店（保留已找到商品）" });
const removalBatch = { currentIndex: 1, stores: [{ sellerKey: "a" }, { sellerKey: "b" }, { sellerKey: "c" }] };
assert.deepEqual(core.removeBatchStoreTask(removalBatch, "a"), { removed: { sellerKey: "a" }, index: 0, wasCurrent: false });
assert.equal(removalBatch.currentIndex, 0);
assert.deepEqual(removalBatch.stores.map((task) => task.sellerKey), ["b", "c"]);
assert.deepEqual(core.removeBatchStoreTask(removalBatch, "b"), { removed: { sellerKey: "b" }, index: 0, wasCurrent: true });
assert.equal(removalBatch.currentIndex, 0);
assert.deepEqual(removalBatch.stores.map((task) => task.sellerKey), ["c"]);
assert.equal(
  core.canonicalProductLink("https://www.ozon.ru/product/test-123/?at=abc&hs=1"),
  "https://www.ozon.ru/product/test-123/",
);

const parsed = core.parseCardText(`
大促销
327,28 ¥
汽车扰流板, 1 个
选品标签：
符合要求
类目：汽车用品/汽车装饰
rFBS佣金：
12%
14%
18%
SKU：3258064058
月销量：3
发货模式：FBS
长 宽 高：1300 x 280 x 100mm
重 量：3000g
上架时间：2026-08-14(1天)
跟卖最低价：¥201.65
`);

assert.equal(parsed.qualified, true);
assert.equal(parsed.category, "汽车用品/汽车装饰");
assert.equal(parsed.sku, "3258064058");
assert.equal(parsed.price, "327,28");
assert.deepEqual(parsed.commissions, ["12%", "14%", "18%"]);
assert.equal(parsed.monthlySales, "3");
assert.equal(parsed.dimensions, "1300 x 280 x 100mm");
assert.equal(parsed.weight, "3000g");
assert.equal(parsed.competitor, "¥201.65");
assert.equal(parsed.competitorReady, true);

const asciiCompetitor = core.parseCardText(`符合要求\nrFBS佣金：\n12%\n17%\n17%\nSKU：4821128720\n跟卖最低价: ₽ 1 222,49`);
assert.equal(asciiCompetitor.competitor, "₽ 1 222,49");
assert.equal(asciiCompetitor.competitorReady, true);

const emptyCompetitor = core.parseCardText(`rFBS佣金：\n12%\n17%\n17%\nSKU：2\n跟卖最低价：暂无`);
assert.equal(emptyCompetitor.competitor, "暂无");
assert.equal(emptyCompetitor.competitorReady, true);

const pendingCompetitor = core.parseCardText(`rFBS佣金：\n12%\n17%\n17%\nSKU：3\n跟卖最低价：`);
assert.equal(pendingCompetitor.competitor, "");
assert.equal(pendingCompetitor.competitorReady, false);

const notQualified = core.parseCardText(`rFBS佣金：\n12%\n17%\n17%\nSKU：1\n月销量：1`);
assert.equal(notQualified.qualified, false);

const hiddenOptionalFields = core.parseCardText(`648,71 ¥\n毛子ERP\n选品标签： 符合要求\nrFBS佣金: 12% 14.5% 14,5%\n月销量: 24\n发货模式: FBO,FBS\n长 宽 高: 250 x 180 x 100mm\n重 量: 650g\n跟卖列表：33个卖家\n促销优惠 76%`);
assert.equal(hiddenOptionalFields.qualified,true);
assert.equal(hiddenOptionalFields.sku,'');
assert.deepEqual(hiddenOptionalFields.commissions,['12%','14.5%','14,5%']);
assert.deepEqual(core.parseCardText('rFBS佣金：10% / 14.5% / 17%\n月销量：2').commissions,['10%','14.5%','17%']);
assert.equal(hiddenOptionalFields.monthlySales,'24');
assert.equal(hiddenOptionalFields.fulfillment,'FBO,FBS');
assert.equal(hiddenOptionalFields.weight,'650g');
assert.equal(hiddenOptionalFields.competitorReady,false);
assert.equal(core.parseCardText('选品标签： 不符合要求').qualified,false);
assert.equal(core.parseCardText('商品描述： 符合要求').qualified,false);

assert.deepEqual(core.classifyShippingRisk("专业汽车诊断仪"), {
  type: "suspected_prohibited",
  ruleId: "restricted-meters",
  label: "汞温度计 / 万用表 / 剂量计 / 编程器 / 汽车诊断仪 / 辐射探测仪",
  matchedKeyword: "汽车诊断仪",
});
assert.equal(core.classifyShippingRisk("无人机收纳保护盒").type, "clear");
assert.equal(core.classifyShippingRisk("发动机胶垫固定支架").type, "clear");
assert.equal(core.classifyShippingRisk("气动扳手套装").type, "land_only");
assert.equal(core.classifyShippingRisk("无油打火机").type, "land_only");
assert.equal(core.classifyShippingRisk("普通打火机").type, "suspected_prohibited");
assert.equal(core.productShippingRisk({ name: "俄罗斯商品名", category: "食品/茶叶" }).type, "suspected_prohibited");

const linkA = "https://www.ozon.ru/product/a-100/";
const linkB = "https://www.ozon.ru/product/b-200/";
const partialReadiness = core.assessViewportReadiness(
  [`${linkA}?at=1`, linkB, linkA],
  new Map([[linkA, { sku: "100", qualified: true }]]),
);
assert.equal(partialReadiness.visibleCount, 2);
assert.equal(partialReadiness.loadedCount, 1);
assert.deepEqual(partialReadiness.missingLinks, [linkB]);
assert.match(partialReadiness.signature, /pending/);

const fieldPendingReadiness = core.assessViewportReadiness(
  [linkA],
  new Map([[linkA, { sku: "100", ready: false }]]),
);
assert.equal(fieldPendingReadiness.loadedCount, 0);
assert.deepEqual(fieldPendingReadiness.missingLinks, [linkA]);

const completeReadiness = core.assessViewportReadiness(
  [linkA, linkB],
  new Map([
    [linkA, { sku: "100", qualified: true }],
    [linkB, { sku: "200", qualified: false }],
  ]),
);
assert.equal(completeReadiness.loadedCount, 2);
assert.deepEqual(completeReadiness.missingLinks, []);

const markdown = core.buildMarkdown({
  storeName: "HJ|025",
  storeUrl: "https://www.ozon.ru/seller/hj025/",
  exportedAt: "2026-08-14 16:00:00",
  observedCount: 104,
  scanComplete: true,
  products: [{
    name: "汽车|扰流板",
    sku: "3258064058",
    price: "327,28",
    commissions: ["12%", "14%", "18%"],
    monthlySales: "3",
    fulfillment: "FBS",
    dimensions: "1300 x 280 x 100mm",
    weight: "3000g",
    competitor: "¥201.65",
    link: "https://www.ozon.ru/product/test-3258064058/?at=abc",
  }],
});

assert.match(markdown, /已识别店铺商品：104 个/);
assert.match(markdown, /汽车\\\|扰流板/);
assert.match(markdown, /https:\/\/www\.ozon\.ru\/product\/test-3258064058\//);
assert.match(markdown, /已到达店铺商品末尾/);

const batch = {
  id: "batch-test",
  status: "completed",
  stores: [{ sellerKey: "hj025", url: "https://www.ozon.ru/seller/hj025/", status: "completed" }],
};
const batchStores = {
  hj025: { storeName: "=HJ|025", products: { "3258064058": { name: "汽车|扰流板", sku: "3258064058", price: "327,28", commissions: ["12%", "14%", "18%"], monthlySales: "3", fulfillment: "FBS", dimensions: "1300 x 280 x 100mm", weight: "3000g", competitor: "¥201.65", link: "https://www.ozon.ru/product/test-3258064058/?at=abc" } } },
};
const batchMarkdown = core.buildBatchMarkdown({ batch, stores: batchStores, exportedAt: "2026-08-15 12:00:00" });
assert.match(batchMarkdown, /店铺数量：1 个/);
assert.match(batchMarkdown, /汽车\\\|扰流板/);
const batchCsv = core.buildBatchCsv({ batch, stores: batchStores });
assert.match(batchCsv, /"'=HJ\|025"/);
assert.match(batchCsv, /"327,28"/);
assert.doesNotMatch(batchCsv, /人工找品状态/, "original summary CSV must keep its existing format");
assert.equal(core.buildManualSourcingCsv({ batch, stores: batchStores }).split("\r\n").length, 1, "legacy data without batch evidence cannot be handed off");
batchStores.hj025.batchCapture = { batchId: batch.id, skus: ["3258064058"] };
const manualCsv = core.buildManualSourcingCsv({ batch, stores: batchStores });
const manualRows = manualCsv.split("\r\n");
assert.equal(manualRows.length, 2, "manual handoff should contain one row per eligible product, without empty-store placeholders");
assert.equal(manualRows[0].split('","').length, manualRows[1].split('","').length, "handoff header and product row must have matching columns");
assert.match(manualRows[0], /"人工找品状态","负责人","候选平台","候选货源链接","目标规格","规格实价（人民币）","起订量MOQ","国内运费（人民币）","同款核对"/);
assert.match(manualRows[1], /"'=HJ\|025"/);
assert.match(manualRows[1], /"batch-test"/);
assert.match(manualRows[1], /"待找品","","","","","","","",""/, "candidate, actual price, MOQ and same-product fields must remain unconfirmed");
const batchQueue = core.buildBatchTaskQueue({ batch, stores: batchStores, exportedAt: "2026-08-15 12:00:00", createdAt: "2026-08-15T04:00:00.000Z" });
assert.equal(batchQueue.tasks.length, 1);
assert.equal(batchQueue.batch.declaredProductCount, 1);
assert.equal(batchQueue.tasks[0].qualification.status, "qualified");
assert.equal(batchQueue.tasks[0].qualification.source, "batch_store_scan");
assert.equal(batchQueue.tasks[0].ozon.pagePrice, 327.28);
assert.equal(batchQueue.tasks[0].ozon.competitorPrice, 201.65);
assert.equal(batchQueue.tasks[0].ozon.effectiveGreenPrice, 201.65);
assert.deepEqual(batchQueue.tasks[0].ozon.commissions, [12, 14, 18]);
assert.equal(batchQueue.tasks[0].ozon.selectedCommission, 14);
assert.equal(batchQueue.tasks[0].ozon.lengthMm, 1300);
assert.equal(batchQueue.tasks[0].ozon.weightG, 3000);
// A price uses thousands grouping; quantities and dimensions retain legacy numeric semantics.
const lexicalStores=structuredClone(batchStores);
Object.assign(lexicalStores.hj025.products['3258064058'],{price:'1,500',monthlySales:'1,500',weight:'1,500kg',dimensions:'1,500 x 20 x 30mm'});
const lexicalQueue=core.buildBatchTaskQueue({batch,stores:lexicalStores,createdAt:'2026-08-15T04:00:00.000Z'});
assert.equal(lexicalQueue.tasks[0].ozon.pagePrice,1500);
assert.equal(lexicalQueue.tasks[0].ozon.monthlySales,1.5);
assert.equal(lexicalQueue.tasks[0].ozon.weightG,1500);
assert.equal(lexicalQueue.tasks[0].ozon.lengthMm,1.5);

const riskBatchStores = {
  hj025: {
    storeName: "HJ025",
    products: {
      pending: { sku: "pending", name: "汽车诊断仪", link: "https://www.ozon.ru/product/pending-1/", shippingRisk: core.classifyShippingRisk("汽车诊断仪") },
      allowed: { sku: "allowed", name: "无人机", link: "https://www.ozon.ru/product/allowed-2/", shippingRisk: core.classifyShippingRisk("无人机"), shippingReviewDecision: "allowed" },
      excluded: { sku: "excluded", name: "电子烟", link: "https://www.ozon.ru/product/excluded-3/", shippingRisk: core.classifyShippingRisk("电子烟"), shippingReviewDecision: "excluded" },
      land: { sku: "land", name: "液压钳", link: "https://www.ozon.ru/product/land-4/", shippingRisk: core.classifyShippingRisk("液压钳") },
      clear: { sku: "clear", name: "汽车脚垫", link: "https://www.ozon.ru/product/clear-5/" },
    },
  },
};
const riskQueue = core.buildBatchTaskQueue({ batch, stores: riskBatchStores, exportedAt: "2026-08-28 12:00:00", createdAt: "2026-08-28T04:00:00.000Z" });
assert.deepEqual(riskQueue.tasks.map((entry) => entry.ozon.sku).sort(), ["allowed", "clear", "land"]);
assert.equal(riskQueue.summary.excludedShippingRiskCount, 2);
assert.equal(riskQueue.tasks.find((entry) => entry.ozon.sku === "land").ozon.shippingRestriction.type, "land_only");
assert.equal(riskQueue.tasks.find((entry) => entry.ozon.sku === "allowed").ozon.shippingRestriction, null);
assert.match(core.buildBatchMarkdown({ batch, stores: riskBatchStores, exportedAt: "2026-08-28 12:00:00" }), /待人工复核/);
assert.match(core.buildBatchCsv({ batch, stores: riskBatchStores }), /仅限陆运/);
riskBatchStores.hj025.batchCapture = { batchId: batch.id, skus: ["pending", "allowed", "excluded", "land", "clear"] };
const manualRiskCsv = core.buildManualSourcingCsv({ batch, stores: riskBatchStores });
assert.equal(manualRiskCsv.split("\r\n").length, 4, "manual handoff must exclude pending and rejected prohibited goods");
assert.match(manualRiskCsv, /"仅限陆运"/);
assert.match(manualRiskCsv, /"已允许找品"/);
assert.doesNotMatch(manualRiskCsv, /"pending"|"excluded"/);

const scannerSource = fs.readFileSync(new URL("../ozon-erp-collector-extension/store-scanner.js", import.meta.url), "utf8");
assert.match(scannerSource, /const SETTLE_DELAY_MS = 1500/);
assert.match(scannerSource, /const POLL_INTERVAL_MS = 500/);
assert.match(scannerSource, /const MAX_VIEWPORT_WAIT_MS = 10000/);
assert.match(scannerSource, /const STABLE_POLLS_REQUIRED = 2/);
assert.match(scannerSource, /const SCROLL_RATIO = 0\.45/);
assert.match(scannerSource, /scanDirection = -1/);
assert.match(scannerSource, /const BACKGROUND_SETTLE_DELAY_MS = 4000/);
assert.match(scannerSource, /const BACKGROUND_MAX_VIEWPORT_WAIT_MS = 20000/);
assert.match(scannerSource, /const BACKGROUND_BOUNDARY_CONFIRM_MS = 30000/);
assert.match(scannerSource, /const BACKGROUND_BOUNDARY_STABLE_REQUIRED = 5/);
assert.match(scannerSource, /storeScanWatchdogTick/);
assert.match(scannerSource, /document\.hidden \? "后台准确扫描"/);
assert.match(scannerSource, /ready: parsed\.competitorReady/);
assert.match(scannerSource, /shippingRisk: core\.classifyShippingRisk/);
assert.match(scannerSource, /if \(!product\.competitor && previous\?\.competitor\)/);
assert.match(scannerSource, /const productAnchors = new Set\(\)/);
assert.match(scannerSource, /const nearbyProductAnchors = new Set\(\)/);
assert.match(scannerSource, /const cardParseCache = new WeakMap\(\)/);
assert.match(scannerSource, /new IntersectionObserver/);
assert.match(scannerSource, /rootMargin: "90% 0px 90% 0px"/);
assert.match(scannerSource, /mutation\.removedNodes/);
assert.match(scannerSource, /mutation\.addedNodes/);
assert.match(scannerSource, /storeScanProgress/);
assert.match(scannerSource, /attemptObservedSkuDelta/);
assert.match(scannerSource, /acknowledgedAttemptSkus/);
assert.match(scannerSource, /let pendingSaveRequest = null/);
assert.match(scannerSource, /let saveInFlight = false/);
assert.match(scannerSource, /async function pumpSaveQueue/);
assert.match(scannerSource, /if \(chrome\.runtime\.lastError\) reject/);
assert.match(scannerSource, /else if \(!response\?\.ok\) reject/);
assert.match(scannerSource, /await saveRecords\(\)/);
assert.match(scannerSource, /本地保存失败，扫描已安全暂停/);
assert.match(scannerSource, /if \(!stateHydrated\)/);
assert.match(scannerSource, /id="ozon-store-persistence"/);
assert.match(scannerSource, /function hydrateStoredState\(attempt = 0\)/);
assert.match(scannerSource, /历史记录读取失败，扫描未启动，避免覆盖已有数据/);
assert.match(scannerSource, /storeScanFinished/);
assert.match(scannerSource, /batchCooldownElapsed/);
assert.match(scannerSource, /armBatchCooldown/);
assert.match(scannerSource, /if \(pendingLinks\.size === 0\)/);
assert.match(scannerSource, /已省略整页反向复查/);
assert.match(scannerSource, /id="ozon-store-skip"/);
assert.match(scannerSource, /结束当前店，扫描下一家/);
assert.match(scannerSource, /source: "store-panel"/);
assert.match(scannerSource, /reviewing: scanDirection < 0/);
assert.match(scannerSource, /forwardReachedBoundary/);
assert.match(scannerSource, /Вам может понравиться/);
assert.match(scannerSource, /You may also like/);
assert.match(scannerSource, /boundarySource: "page-bottom"/);
assert.match(scannerSource, /consecutiveNoNewSkuScreens >= BOTTOM_FALLBACK_NO_NEW_SCREENS/);
assert.match(scannerSource, /stalled: scanLooksStalled\(\)/);
assert.doesNotMatch(scannerSource, /document\.querySelectorAll\("div"\)/);
assert.doesNotMatch(scannerSource, /characterData:\s*true/);

const backgroundSource = fs.readFileSync(new URL("../ozon-erp-collector-extension/background.js", import.meta.url), "utf8");
assert.match(backgroundSource, /autoDiscardable: false/);
assert.match(backgroundSource, /periodInMinutes: 0\.5/);
assert.match(backgroundSource, /STORE_SCAN_ALARM_PREFIX/);
assert.match(backgroundSource, /const BATCH_MAX_STORES = 50/);
assert.match(backgroundSource, /const BATCH_RETRY_LIMIT = 2/);
assert.match(backgroundSource, /const BATCH_COOLDOWN_MS = 8000/);
assert.match(backgroundSource, /const BATCH_ALARM_FALLBACK_MS = 30000/);
assert.match(backgroundSource, /const AUTO_SKIP_OBSERVED_THRESHOLD = 1000/);
assert.match(backgroundSource, /const ZERO_MATCH_OBSERVED_THRESHOLD = 500/);
assert.match(backgroundSource, /const AUTO_SKIP_QUALIFIED_LIMIT = 3/);
assert.match(backgroundSource, /autoSkipDisposition\(task\.runObservedCount, task\.qualifiedCount, ZERO_MATCH_OBSERVED_THRESHOLD, AUTO_SKIP_OBSERVED_THRESHOLD, AUTO_SKIP_QUALIFIED_LIMIT\)/);
assert.match(backgroundSource, /已查看500个仍无符合要求商品/);
assert.match(backgroundSource, /const enqueueBatchOperation = storeScannerCore\.createSerializedExecutor\(\)/);
assert.match(backgroundSource, /task\.status = "recovering"/);
assert.match(backgroundSource, /task\.needsRecovery = true/);
assert.match(backgroundSource, /!task\.needsRecovery/);
assert.match(backgroundSource, /\["loading", "recovering"\]\.includes\(task\.status\)/);
assert.match(backgroundSource, /attemptId: latestTask\.attemptId/);
assert.match(backgroundSource, /attemptObservedSkus: latestTask\.attemptObservedSkus/);
assert.match(backgroundSource, /attemptObservedSkuDelta \|\| message\.attemptObservedSkus/);
assert.match(backgroundSource, /nextRunAt = Date\.now\(\) \+ BATCH_COOLDOWN_MS/);
assert.match(backgroundSource, /Math\.max\(dueAt, Date\.now\(\) \+ BATCH_ALARM_FALLBACK_MS\)/);
assert.match(backgroundSource, /continueBatchAfterCooldown/);
assert.match(backgroundSource, /batchCooldownElapsed/);
assert.match(backgroundSource, /STORE_RESULTS_LEGACY_KEY/);
assert.match(backgroundSource, /STORE_RESULTS_INDEX_KEY/);
assert.match(backgroundSource, /ensureStoreStorageMigrated/);
assert.match(backgroundSource, /storeResultStorageKey/);
assert.match(backgroundSource, /chrome\.storage\.local\.remove\(STORE_RESULTS_LEGACY_KEY\)/);
assert.match(backgroundSource, /自动提前跳过/);
assert.match(backgroundSource, /classifyStoreFinish/);
assert.match(backgroundSource, /complete: disposition\.complete/);
assert.match(backgroundSource, /removeStoreBatchTask/);
assert.match(backgroundSource, /async function clearStoreBatch\(message = \{\}\)/);
assert.match(backgroundSource, /chrome\.storage\.local\.remove\(BATCH_KEY\)/);
assert.match(backgroundSource, /message\?\.type === "clearStoreBatch"/);
assert.match(backgroundSource, /当前批次的店铺已全部删除/);
assert.match(backgroundSource, /startStoreBatch/);
assert.match(backgroundSource, /resumeInterruptedBatch/);
assert.match(backgroundSource, /setStoreProductShippingDecision/);

const batchSource = fs.readFileSync(new URL("../ozon-erp-collector-extension/batch.js", import.meta.url), "utf8");
const batchHtmlSource = fs.readFileSync(new URL("../ozon-erp-collector-extension/batch.html", import.meta.url), "utf8");
assert.match(batchSource, /buildBatchMarkdown/);
assert.match(batchSource, /buildBatchCsv/);
assert.match(batchSource, /buildManualSourcingCsv/);
assert.match(batchSource, /buildBatchTaskQueue/);
assert.match(batchSource, /Ozon找品任务_/);
assert.match(batchSource, /application\/json;charset=utf-8/);
assert.match(batchSource, /parseStoreUrlList\(\$\("urls"\)\.value, 50\)/);
assert.match(batchSource, /source: "batch-manager"/);
assert.match(batchSource, /data-delete-store/);
assert.match(batchSource, /removeStoreBatchTask/);
assert.match(batchSource, /type: "clearStoreBatch"/);
assert.match(batchSource, /已下载到电脑的 JSON\/Markdown\/CSV 文件以及各店铺历史采集记录都会保留/);
assert.match(batchSource, /\$\("urls"\)\.value = ""/);
assert.match(batchSource, /getBatchStoreResults/);
assert.match(batchSource, /data-risk-action/);
assert.match(batchSource, /setStoreProductShippingDecision/);
assert.match(batchSource, /function healthSummary\(task\)/);
assert.match(batchSource, /连续 \$\{task\.noNewSkuScreens\} 屏无新增/);
assert.doesNotMatch(batchSource, /ozonStoreQualifiedProductsV1/);
assert.match(batchHtmlSource, /<th>操作<\/th>/);
assert.match(batchHtmlSource, /<th>扫描动态<\/th>/);
assert.match(batchHtmlSource, /row-delete/);
assert.match(batchHtmlSource, /id="clearBatch">清空当前批次/);
assert.match(batchHtmlSource, /class="primary" id="exportManualCsv">导出人工找品表 CSV/);
assert.match(batchHtmlSource, /id="exportJson">导出 Agent 任务 JSON（备用）/);
assert.match(batchHtmlSource, /id="shippingRisks"/);
assert.match(batchHtmlSource, /禁运与运输限制复核/);

const manifest = JSON.parse(fs.readFileSync(new URL("../ozon-erp-collector-extension/manifest.json", import.meta.url), "utf8"));
assert.equal(manifest.version, "0.7.9");
assert.match(scannerSource, /left:18px;bottom:18px/);
assert.match(scannerSource, /ozonStoreHudPosV1/);
assert.match(scannerSource, /ozonStoreHudCollapsedV1/);
assert.match(scannerSource, /更多 ▾/);
assert.equal(core.normalizeImageUrl("https://ir.ozone.ru/s3/multimedia-1-a/wc250/123.jpg"), "https://ir.ozone.ru/s3/multimedia-1-a/wc250/123.jpg");
assert.equal(core.normalizeImageUrl("https://evil.example/a.jpg"), "");
assert.equal(core.normalizeImageUrl("data:image/png;base64,AAA"), "");
assert.equal(core.normalizeImageUrl("https://ir.ozone.ru/a.svg"), "");
const imgBatchStores = { hj025: { storeName: "HJ025", batchCapture: { batchId: "batch-img", skus: ["101"] }, products: { "101": { sku: "101", name: "测试", link: "https://www.ozon.ru/product/t-101/", imageUrl: "https://ir.ozone.ru/s3/m/wc250/101.jpg" } } } };
const imgManualCsv = core.buildManualSourcingCsv({ batch: { id: "batch-img", stores: [{ sellerKey: "hj025", url: "https://www.ozon.ru/seller/hj025/" }] }, stores: imgBatchStores });
assert.match(imgManualCsv, /"Ozon商品链接","商品图片链接","人工找品状态"/);
assert.match(imgManualCsv, /"https:\/\/ir\.ozone\.ru\/s3\/m\/wc250\/101\.jpg"/);
assert.ok(manifest.permissions.includes("alarms"));
assert.ok(manifest.permissions.includes("unlimitedStorage"));

const detailSource = fs.readFileSync(new URL("../ozon-erp-collector-extension/content.js", import.meta.url), "utf8");
assert.match(detailSource, /function enrichStoredStoreRecord\(product\)/);
assert.match(detailSource, /enrichStoreProductBySku/);
assert.doesNotMatch(detailSource, /ozonStoreQualifiedProductsV1/);

const rubCard = core.parseCardText(`
1 480 ₽ 7 492 ₽ -80%
无弹簧床垫 150x200x10cm
毛子ERP
选品标签：符合要求
rFBS佣金：10% 10% 10%
SKU：1979786266
月销量：258
发货模式：FBO,FBS
长宽高：600 x 350 x 200mm
重量：1985g
跟卖最低价：₽1508.00 ≈ ¥122.30
`);
assert.equal(rubCard.qualified, true);
assert.equal(rubCard.price, "1 480 ₽");

console.log("Store scanner tests passed.");
