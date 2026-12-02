(function installOzonCategoryBackground(scope) {
  "use strict";
  const KEY = "ozonCategoryBatchV1";
  const HISTORY_KEY = "ozonCategoryBatchHistoryV1";
  const TASKS_KEY = "ozonCategoryTasksV1";
  const TASKS_DELETED_KEY = "ozonCategoryTasksDeletedV1";
  const HISTORY_LIMIT = 5;
  const TASKS_LIMIT = 30;
  const TASKS_DELETED_LIMIT = 100;
  const TASKS_DELETED_TTL_MS = 90 * 24 * 60 * 60 * 1000;
  const CHECKPOINT_SKU_LIMIT = 5000;
  const ALARM = 'ozon-category-runner';
  const PROTECTION_KEY = 'ozonCategoryScanProtectionV1';
  const STALE_MS = 15000, MESSAGE_TIMEOUT_MS = 4000, RECOVERY_LIMIT = 2;
  const STALL_MS = 90000;
  const CRASH_RECOVER_LIMIT = 3;
  const MEMORY_RECYCLE_LIMIT = 5;
  const MEMORY_RECYCLE_MIN_GAIN = 30;
  const PENDING_PAGE_REVISIT_LIMIT = 1;
  const STALE_NO_NEW_SKU_MS = 120000;
  const pagePriceRangeOf = options => core.pagePriceRange?.(options) || core.rubRange(options);
  const hasPagePrice = options => !!pagePriceRangeOf(options);
  let experimentDebuggerTabId = null;
  const waitLabels = {
    catalog_loading: '主商品列表尚未加载',
    hidden_bottom: '已到当前页底，未加载出下一段商品',
    scroll_stalled: '已尝试滚动，页面位置没有变化',
    review_pending: '商品字段尚未齐全',
    no_new_sku: '滚动后仍只有已检查的商品',
    list_ambiguous: '无法确认唯一的主商品列表',
    price_filter_loading: '等待 Ozon 页面卢布价格区间确认'
  };
  const core = scope.OzonCategoryCore;
  const scanner = scope.OzonStoreScannerCore;
  let serial = Promise.resolve();
  const queue = (fn) => { const p = serial.then(fn, fn); serial = p.catch(() => null); return p; };
  const now = () => new Date().toISOString();
  const uuid = () => scope.crypto.randomUUID();
  const clone = (v) => v == null ? v : JSON.parse(JSON.stringify(v));
  const diagnosticOutcomes = new Set(['erp_pending','data_pending','no_label','price_outside','transport_blocked','eligible','erp_conflict','accepted','batch_duplicate','pool_duplicate','history_duplicate','target_limit','invalid_candidate']);
  const readerOutcomes = new Set(['erp_pending','data_pending','no_label','price_outside','transport_blocked','eligible','erp_conflict']);
  const finalOutcomes = new Set(['accepted','batch_duplicate','pool_duplicate','history_duplicate','target_limit','invalid_candidate']);
  function diagnosisCounts(task) {
    const decisions=task.diagnosticDecisions||{}, counts={};
    for(const reason of Object.values(decisions))if(diagnosticOutcomes.has(reason))counts[reason]=(counts[reason]||0)+1;
    const classified=Object.values(counts).reduce((sum,count)=>sum+count,0);
    const known=Math.max(Number(task.discoveredCount)||0,(Number(task.observedCount)||0)+(Number(task.pendingCount)||0),classified);
    if(known>classified)counts.unknown=known-classified;
    return counts;
  }
  function normalizeIncompleteCandidate(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const sku = String(raw.sku || '').trim();
    if (!/^\d{1,24}$/.test(sku)) return null;
    const link = scope.OzonStoreScannerCore?.canonicalProductLink?.(raw.link) || (typeof raw.link === 'string' && raw.link.startsWith('https://www.ozon.ru/product/') ? raw.link.slice(0, 500) : `https://www.ozon.ru/product/${sku}/`);
    const missing = Array.isArray(raw.missingFields) ? [...new Set(raw.missingFields.map(x => String(x || '').trim()).filter(Boolean))].slice(0, 10) : [];
    return {
      sku,
      name: String(raw.name || '').trim().slice(0, 220),
      link,
      imageUrl: scope.OzonStoreScannerCore?.normalizeImageUrl?.(raw.imageUrl) || '',
      price: String(raw.price || '').trim().slice(0, 60),
      monthlySales: String(raw.monthlySales || '').trim().slice(0, 40),
      fulfillment: String(raw.fulfillment || '').trim().slice(0, 40),
      dimensions: String(raw.dimensions || '').trim().slice(0, 80),
      weight: String(raw.weight || '').trim().slice(0, 40),
      category: String(raw.category || '').trim().slice(0, 120),
      missingFields: missing,
      updatedAt: now(),
    };
  }
  function syncIncompleteCandidates(task, incoming, resolvedSkus) {
    const map = new Map();
    for (const item of Array.isArray(task.incompleteCandidates) ? task.incompleteCandidates : []) {
      if (item?.sku && /^\d{1,24}$/.test(String(item.sku))) map.set(String(item.sku), item);
    }
    for (const raw of Array.isArray(incoming) ? incoming : []) {
      const normalized = normalizeIncompleteCandidate(raw);
      if (normalized) map.set(normalized.sku, normalized);
    }
    const decisions = task.diagnosticDecisions || {};
    for (const sku of [...map.keys()]) {
      if (resolvedSkus?.has(sku) || ['accepted', 'pool_duplicate', 'history_duplicate', 'batch_duplicate', 'price_outside', 'transport_blocked'].includes(decisions[sku])) {
        map.delete(sku);
      }
    }
    task.incompleteCandidates = [...map.values()].slice(-500);
    task.incompleteCandidateCount = task.incompleteCandidates.length;
  }
  function summarizeTaskFunnel(batch, task) {
    const decisions = task?.diagnosticDecisions || {};
    const acceptedMap = batch?.results?.[task?.sellerKey]?.products || {};
    const redOutcomes = new Set(['accepted', 'eligible', 'pool_duplicate', 'history_duplicate', 'batch_duplicate', 'transport_blocked', 'price_outside', 'data_pending', 'invalid_candidate', 'target_limit']);
    const redSkus = new Set();
    for (const sku of task?.labelHitSkus || []) if (/^\d{1,24}$/.test(String(sku))) redSkus.add(String(sku));
    for (const item of task?.incompleteCandidates || []) if (/^\d{1,24}$/.test(String(item?.sku))) redSkus.add(String(item.sku));
    for (const sku of Object.keys(acceptedMap)) if (/^\d{1,24}$/.test(String(sku))) redSkus.add(String(sku));
    for (const [sku, outcome] of Object.entries(decisions)) if (/^\d{1,24}$/.test(sku) && redOutcomes.has(outcome)) redSkus.add(sku);
    let added = 0, duplicate = 0, transportBlocked = 0, priceOutside = 0, incompleteFields = 0;
    for (const sku of redSkus) {
      const outcome = decisions[sku];
      if (acceptedMap[sku] || outcome === 'accepted') added++;
      else if (['pool_duplicate', 'history_duplicate', 'batch_duplicate'].includes(outcome)) duplicate++;
      else if (outcome === 'transport_blocked') transportBlocked++;
      else if (outcome === 'price_outside') priceOutside++;
      else incompleteFields++;
    }
    const discovered = Math.max(Number(task?.discoveredCount) || 0, (task?.discoveredSkus || []).length, redSkus.size);
    const erpReady = Math.max(Number(task?.erpReadyCount) || 0, (task?.erpReadySkus || []).length);
    const erpPending = Number(task?.unresolvedErpCount ?? task?.pendingCount ?? 0);
    return { discovered, erpReady, erpPending, labelHit: added + duplicate + transportBlocked + priceOutside + incompleteFields, added, duplicate, transportBlocked, priceOutside, incompleteFields };
  }
  function summarizeBatchFunnel(batch) {
    const stores = Array.isArray(batch?.stores) ? batch.stores : [];
    const totals = { discovered: 0, erpReady: 0, erpPending: 0, labelHit: 0, added: 0, duplicate: 0, transportBlocked: 0, priceOutside: 0, incompleteFields: 0 };
    for (const task of stores) {
      const f = summarizeTaskFunnel(batch, task);
      for (const k of Object.keys(totals)) totals[k] += f[k];
    }
    return totals;
  }
  const duplicateOutcomes = new Set(['pool_duplicate','history_duplicate','batch_duplicate']);
  function duplicateSources(task) {
    const result={};
    for(const [sku,outcome] of Object.entries(task?.diagnosticDecisions||{})){
      if(duplicateOutcomes.has(outcome))result[sku]=Array.isArray(task.duplicateSources?.[sku])?task.duplicateSources[sku]:['unknown'];
    }
    return result;
  }
  function activeSegment(task) { return Array.isArray(task?.priceSegments)?task.priceSegments[task.priceSegmentIndex]:null; }
  function ensureSegmentStates(task){
    if(!task?.priceSegments?.length)return;
    for(const [i,s] of task.priceSegments.entries())if(!['pending','ended','deferred'].includes(s.state))s.state=i<(task.priceSegmentsCompleted||0)?'ended':'pending';
    task.priceSegmentsCompleted=task.priceSegments.filter(s=>s.state==='ended').length;
  }
  function segmentCheckpoint(task){
    if(!task?.priceSegmentPlanKey)return {};
    ensureSegmentStates(task);
    const ranges=clone(task.priceSegments||[]);
    if(ranges[task.priceSegmentIndex]&&ranges[task.priceSegmentIndex].state!=='ended')ranges[task.priceSegmentIndex].checkpointPage=task.pageUrl;
    return {priceSegmentPlanKey:task.priceSegmentPlanKey,priceSegmentsCompleted:task.priceSegmentsCompleted||0,priceSegmentRanges:ranges,priceSegmentIndex:task.priceSegmentIndex};
  }
  function activeOptions(batch,task=currentStore(batch)){
    const s=activeSegment(task);
    return s?{...batch.options,...(s.currency==='RUB'?{pageMinRub:s.min,pageMaxRub:s.max}:{pageMinCny:s.min,pageMaxCny:s.max})}:batch.options;
  }
  function segmentBase(task,segment=activeSegment(task)){
    if(!segment)return task.url;
    return core.pricePageUrl(task.url,segment.currency==='RUB'?{pageMinRub:segment.min,pageMaxRub:segment.max}:{pageMinCny:segment.min,pageMaxCny:segment.max});
  }
  function inSegmentPage(url,task,segment=activeSegment(task)){
    const base=segmentBase(task,segment);
    return core.exactPageUrl(url)===base||!!core.paginationUrl(url,base);
  }
  function segmentSummary(task){
    if(!task?.priceSegments?.length)return null;
    ensureSegmentStates(task);
    return {index:task.priceSegmentIndex,completed:task.priceSegmentsCompleted||0,total:task.priceSegments.length,deferred:task.priceSegments.filter(s=>s.state==='deferred').length,ranges:task.priceSegments.map((segment,i)=>({...segment,status:segment.state==='pending'&&i===task.priceSegmentIndex?'current':segment.state,pendingCount:Object.entries(task.pendingByPage||{}).reduce((sum,[page,entry])=>sum+(inSegmentPage(page,task,segment)?(entry.skus||[]).length:0),0)}))};
  }
  // Read-only webRequest observer for Ozon catalog XHR/fetch traffic; never stores bodies, headers, cookies, or query strings.
  const tabTraffic = new Map();
  const inflightRequests = new Map();
  const webRequestAvailable = Boolean(chrome.webRequest?.onBeforeRequest?.addListener && chrome.webRequest?.onCompleted?.addListener && chrome.webRequest?.onErrorOccurred?.addListener);
  function trafficEntry(tabId) {
    if (!Number.isInteger(tabId) || tabId < 0) return null;
    let entry = tabTraffic.get(tabId);
    if (!entry) {
      entry = { requests: 0, completed: 0, failures: 0, http429: 0, http403: 0, retryAfterUntil: 0, lastStatus: null, lastActivityAt: 0, reported429: 0 };
      tabTraffic.set(tabId, entry);
      if (tabTraffic.size > 32) tabTraffic.delete(tabTraffic.keys().next().value);
    }
    return entry;
  }
  function isOzonListRequest(details) {
    if (!details || !Number.isInteger(details.tabId) || details.tabId < 0) return false;
    if (!['xmlhttprequest', 'fetch', 'other'].includes(details.type)) return false;
    try {
      const u = new URL(details.url);
      if (u.protocol !== 'https:' || !(u.hostname === 'ozon.ru' || u.hostname.endsWith('.ozon.ru'))) return false;
      return /\/api\/(?:composer-api|entrypoint-api)\.bx\/page\/json/i.test(u.pathname) || details.type === 'xmlhttprequest';
    } catch { return false; }
  }
  function trimStaleInflight(ts = Date.now()) {
    for (const [reqId, item] of inflightRequests) {
      if (ts - item.at > 60000) inflightRequests.delete(reqId);
    }
  }
  if (webRequestAvailable) {
    const filter = { urls: ['https://*.ozon.ru/*'] };
    chrome.webRequest.onBeforeRequest.addListener((details) => {
      if (!isOzonListRequest(details)) return;
      const entry = trafficEntry(details.tabId);
      if (!entry) return;
      const ts = Date.now();
      entry.requests++;
      entry.lastActivityAt = ts;
      inflightRequests.set(details.requestId, { tabId: details.tabId, at: ts });
      if (inflightRequests.size > 500) trimStaleInflight(ts);
    }, filter);
    chrome.webRequest.onHeadersReceived?.addListener?.((details) => {
      if (details.statusCode !== 429 || !inflightRequests.has(details.requestId)) return;
      const entry = trafficEntry(details.tabId);
      if (!entry) return;
      const header = details.responseHeaders?.find(h => String(h.name || '').toLowerCase() === 'retry-after')?.value;
      let sec = Number(header);
      if (!Number.isFinite(sec) && header) sec = (Date.parse(header) - Date.now()) / 1000;
      const waitSec = Number.isFinite(sec) ? Math.min(120, Math.max(5, Math.ceil(sec))) : 15;
      entry.retryAfterUntil = Math.max(entry.retryAfterUntil || 0, Date.now() + waitSec * 1000);
    }, filter, ['responseHeaders']);
    const finishReq = (details, failed) => {
      const item = inflightRequests.get(details.requestId);
      if (!item) return;
      inflightRequests.delete(details.requestId);
      const entry = trafficEntry(item.tabId);
      if (!entry) return;
      entry.lastActivityAt = Date.now();
      const status = Number.isInteger(details.statusCode) ? details.statusCode : 0;
      entry.lastStatus = status || null;
      if (!failed) entry.completed++;
      if (failed || status >= 400) entry.failures++;
      if (status === 429) {
        entry.http429++;
        if (!entry.retryAfterUntil || entry.retryAfterUntil < Date.now()) entry.retryAfterUntil = Date.now() + 15000;
      }
      if (status === 403) entry.http403++;
    };
    chrome.webRequest.onCompleted.addListener((d) => finishReq(d, false), filter);
    chrome.webRequest.onErrorOccurred.addListener((d) => finishReq(d, true), filter);
  }
  function networkSnapshot(tabId) {
    if (!webRequestAvailable) return { available: false, inFlight: 0, requests: 0, failures: 0, http429: 0, http403: 0, retryAfterMs: 0, rateLimited: false };
    const ts = Date.now();
    trimStaleInflight(ts);
    const entry = Number.isInteger(tabId) ? tabTraffic.get(tabId) : null;
    let inFlight = 0;
    if (Number.isInteger(tabId)) {
      for (const item of inflightRequests.values()) if (item.tabId === tabId) inFlight++;
    }
    const retryAfterMs = entry && entry.retryAfterUntil > ts ? Math.max(0, entry.retryAfterUntil - ts) : 0;
    return {
      available: true,
      inFlight,
      requests: entry?.requests || 0,
      completed: entry?.completed || 0,
      failures: entry?.failures || 0,
      http429: entry?.http429 || 0,
      http403: entry?.http403 || 0,
      retryAfterMs,
      rateLimited: retryAfterMs > 0,
      lastStatus: entry?.lastStatus ?? null,
    };
  }
  function mergeTiming(target, delta) {
    if (!delta || typeof delta !== 'object') return target || { pageLoadingMs: 0, labelWaitMs: 0, activeReadMs: 0 };
    const out = {
      pageLoadingMs: Number(target?.pageLoadingMs) || 0,
      labelWaitMs: Number(target?.labelWaitMs) || 0,
      activeReadMs: Number(target?.activeReadMs) || 0,
    };
    for (const key of ['pageLoadingMs', 'labelWaitMs', 'activeReadMs']) {
      const val = Number(delta[key]);
      if (Number.isFinite(val) && val > 0) out[key] += Math.min(600000, Math.round(val));
    }
    return out;
  }
  const PERF_TREND_LIMIT = 40, PERF_TREND_EARLY_KEEP = 5, PERF_TREND_SKU_STEP = 50, PERF_TREND_SAMPLE_STEP = 25, PERF_BYTES_INTERVAL_MS = 5000;
  const PERF_METRIC_KEYS = ['sampleTotal', 'save', 'idbLookup', 'cloudLookup', 'readCards', 'prune', 'sampleRtt'];
  const perfNow = () => (typeof scope.performance?.now === 'function' ? scope.performance.now() : Date.now());
  const round1 = (n) => Math.round(n * 10) / 10;
  let pendingPerfOverlay = null, lastBytesCheckAt = 0;
  function createEmptyPerf() {
    return {
      samples: 0,
      metrics: Object.fromEntries(PERF_METRIC_KEYS.map(k => [k, { count: 0, totalMs: 0, maxMs: 0, lastMs: 0 }])),
      batchBytes: { lastBytes: null, maxBytes: null, checkedAt: null },
      trend: [],
      lastMilestone: null,
    };
  }
  function clonePerf(raw) {
    const base = createEmptyPerf();
    if (!raw || typeof raw !== 'object') return base;
    base.samples = Math.max(0, Number(raw.samples) || 0);
    for (const key of PERF_METRIC_KEYS) {
      const src = raw.metrics?.[key];
      if (!src || typeof src !== 'object') continue;
      base.metrics[key] = {
        count: Math.max(0, Number(src.count) || 0),
        totalMs: Math.max(0, Number(src.totalMs) || 0),
        maxMs: Math.max(0, Number(src.maxMs) || 0),
        lastMs: Math.max(0, Number(src.lastMs) || 0),
      };
    }
    if (raw.batchBytes && typeof raw.batchBytes === 'object') {
      base.batchBytes = {
        lastBytes: Number.isFinite(raw.batchBytes.lastBytes) ? Number(raw.batchBytes.lastBytes) : null,
        maxBytes: Number.isFinite(raw.batchBytes.maxBytes) ? Number(raw.batchBytes.maxBytes) : null,
        checkedAt: raw.batchBytes.checkedAt || null,
      };
    }
    if (Array.isArray(raw.trend)) base.trend = raw.trend.slice(-PERF_TREND_LIMIT).map(x => ({ ...x }));
    if (raw.lastMilestone && typeof raw.lastMilestone === 'object') base.lastMilestone = { ...raw.lastMilestone };
    return base;
  }
  function recordPerfMetric(perf, key, totalMs, count = 1, maxOverride = null) {
    if (!perf?.metrics?.[key] || !Number.isFinite(totalMs) || totalMs < 0 || !(count > 0)) return;
    const boundedTotal = Math.min(600000, totalMs);
    const unit = boundedTotal / count;
    const peak = maxOverride != null && Number.isFinite(maxOverride) ? Math.min(600000, Math.max(0, maxOverride)) : Math.min(600000, unit);
    const m = perf.metrics[key];
    m.count += count;
    m.totalMs = round1(m.totalMs + boundedTotal);
    m.maxMs = Math.max(m.maxMs, round1(peak));
    m.lastMs = round1(unit);
  }
  function totalBatchObserved(batch) {
    return (batch?.stores || []).reduce((n, t) => n + (Number(t?.observedCount) || 0), 0);
  }
  function totalBatchDiscovered(batch) {
    return (batch?.stores || []).reduce((n, t) => n + (Number(t?.discoveredCount) || 0), 0);
  }
  function maybePushPerfTrend(perf, ctx, force = false) {
    if (!perf || !(perf.samples > 0) || !(perf.metrics.save.count > 0)) return;
    const prev = perf.lastMilestone;
    const observedCount = Math.max(0, Number(ctx?.observedCount) || 0);
    const discoveredCount = Math.max(0, Number(ctx?.discoveredCount) || 0);
    const skuDelta = observedCount - (prev?.observedCount ?? 0);
    const sampleDelta = perf.samples - (prev?.samples ?? 0);
    if (!force && perf.trend.length > 0 && skuDelta < PERF_TREND_SKU_STEP && sampleDelta < PERF_TREND_SAMPLE_STEP) return;
    if (prev && prev.samples === perf.samples && prev.observedCount === observedCount && (!force || perf.trend.length > 0)) return;
    const avgOf = m => (m.count > 0 ? round1(m.totalMs / m.count) : null);
    const winAvg = (m, prevTotal, prevCount) => {
      const dc = m.count - (Number(prevCount) || 0);
      if (!(dc > 0)) return avgOf(m);
      return round1(Math.max(0, m.totalMs - (Number(prevTotal) || 0)) / dc);
    };
    perf.trend.push({
      at: now(),
      observedCount,
      discoveredCount,
      samples: perf.samples,
      batchBytes: perf.batchBytes.lastBytes,
      avgSampleTotalMs: avgOf(perf.metrics.sampleTotal),
      maxSampleTotalMs: perf.metrics.sampleTotal.maxMs,
      windowSampleTotalAvgMs: winAvg(perf.metrics.sampleTotal, prev?.sampleTotalMs, prev?.sampleTotalCount),
      avgSaveMs: avgOf(perf.metrics.save),
      maxSaveMs: perf.metrics.save.maxMs,
      windowSaveAvgMs: winAvg(perf.metrics.save, prev?.saveMs, prev?.saveCount),
      avgIdbLookupMs: avgOf(perf.metrics.idbLookup),
      avgReadCardsMs: avgOf(perf.metrics.readCards),
      maxReadCardsMs: perf.metrics.readCards.maxMs,
      windowReadCardsAvgMs: winAvg(perf.metrics.readCards, prev?.readCardsMs, prev?.readCardsCount),
      avgRttMs: avgOf(perf.metrics.sampleRtt),
    });
    if (perf.trend.length > PERF_TREND_LIMIT) {
      perf.trend = [
        ...perf.trend.slice(0, PERF_TREND_EARLY_KEEP),
        ...perf.trend.slice(-(PERF_TREND_LIMIT - PERF_TREND_EARLY_KEEP)),
      ];
    }
    perf.lastMilestone = {
      observedCount,
      samples: perf.samples,
      sampleTotalMs: perf.metrics.sampleTotal.totalMs,
      sampleTotalCount: perf.metrics.sampleTotal.count,
      saveMs: perf.metrics.save.totalMs,
      saveCount: perf.metrics.save.count,
      readCardsMs: perf.metrics.readCards.totalMs,
      readCardsCount: perf.metrics.readCards.count,
    };
  }
  async function measureBatchBytes(batch, force = false) {
    const ts = Date.now();
    if (!force && lastBytesCheckAt && (ts - lastBytesCheckAt) < PERF_BYTES_INTERVAL_MS && ((batch?.perf?.samples || 0) % 10 !== 0)) {
      return null;
    }
    lastBytesCheckAt = ts;
    try {
      if (typeof chrome.storage?.local?.getBytesInUse === 'function') {
        const bytes = await chrome.storage.local.getBytesInUse(KEY);
        if (Number.isFinite(bytes) && bytes >= 0) return Math.round(bytes);
      }
    } catch {}
    try {
      const json = JSON.stringify(batch);
      if (typeof TextEncoder === 'function') return new TextEncoder().encode(json).length;
      if (typeof scope.Buffer?.byteLength === 'function') return scope.Buffer.byteLength(json, 'utf8');
      return unescape(encodeURIComponent(json)).length;
    } catch { return null; }
  }
  function applyPerfOverlayTo(targetBatch, { clearOverlay = false, forceMilestone = false } = {}) {
    if (!targetBatch) return;
    const match = pendingPerfOverlay && pendingPerfOverlay.batchId === targetBatch.id ? pendingPerfOverlay : null;
    if (!match) return;
    const applyOne = (perf, observedCount, discoveredCount) => {
      recordPerfMetric(perf, 'save', match.saveMs, 1);
      recordPerfMetric(perf, 'sampleTotal', match.sampleTotalMs, 1);
      if (Number.isFinite(match.batchBytes) && match.batchBytes >= 0) {
        perf.batchBytes = {
          lastBytes: match.batchBytes,
          maxBytes: Math.max(Number(perf.batchBytes?.maxBytes) || 0, match.batchBytes),
          checkedAt: match.checkedAt || now(),
        };
      }
      maybePushPerfTrend(perf, { observedCount, discoveredCount, batchBytes: perf.batchBytes.lastBytes }, forceMilestone || match.forceMilestone);
      return perf;
    };
    targetBatch.perf = applyOne(clonePerf(targetBatch.perf), totalBatchObserved(targetBatch), totalBatchDiscovered(targetBatch));
    const t = Array.isArray(targetBatch.stores) ? targetBatch.stores.find(x => x?.sellerKey === match.taskKey) : null;
    if (t) t.perf = applyOne(clonePerf(t.perf), Number(t.observedCount) || 0, Number(t.discoveredCount) || 0);
    if (clearOverlay) pendingPerfOverlay = null;
  }
  function summarizePerf(raw) {
    const perf = clonePerf(raw);
    if (!(perf.samples > 0)) return null;
    const avg = m => (m.count > 0 ? round1(m.totalMs / m.count) : null);
    const fmt = m => ({ count: m.count, avgMs: avg(m), maxMs: m.count > 0 ? m.maxMs : null, lastMs: m.count > 0 ? m.lastMs : null, totalMs: round1(m.totalMs) });
    let decayComparison = null;
    if (perf.trend.length >= 4) {
      const n = Math.max(1, Math.floor(perf.trend.length / 4));
      const early = perf.trend.slice(0, n), late = perf.trend.slice(-n);
      const meanOf = (list, key) => {
        const vals = list.map(x => x?.[key]).filter(v => typeof v === 'number' && Number.isFinite(v));
        return vals.length ? round1(vals.reduce((s, v) => s + v, 0) / vals.length) : null;
      };
      decayComparison = {
        earlyMilestones: early.length,
        lateMilestones: late.length,
        earlyObservedRange: [early[0].observedCount, early[early.length - 1].observedCount],
        lateObservedRange: [late[0].observedCount, late[late.length - 1].observedCount],
        earlyAvgSaveMs: meanOf(early, 'windowSaveAvgMs'),
        lateAvgSaveMs: meanOf(late, 'windowSaveAvgMs'),
        earlyAvgSampleTotalMs: meanOf(early, 'windowSampleTotalAvgMs'),
        lateAvgSampleTotalMs: meanOf(late, 'windowSampleTotalAvgMs'),
        earlyAvgReadCardsMs: meanOf(early, 'windowReadCardsAvgMs'),
        lateAvgReadCardsMs: meanOf(late, 'windowReadCardsAvgMs'),
        earlyBatchBytes: meanOf(early, 'batchBytes'),
        lateBatchBytes: meanOf(late, 'batchBytes'),
      };
    }
    return {
      samples: perf.samples,
      sampleTotal: fmt(perf.metrics.sampleTotal),
      save: fmt(perf.metrics.save),
      idbLookup: fmt(perf.metrics.idbLookup),
      cloudLookup: fmt(perf.metrics.cloudLookup),
      readCards: fmt(perf.metrics.readCards),
      prune: fmt(perf.metrics.prune),
      sampleRtt: fmt(perf.metrics.sampleRtt),
      batchBytes: perf.batchBytes,
      decayComparison,
      trend: perf.trend.slice(-PERF_TREND_LIMIT),
    };
  }
  function diagnosticEvent(batch,type,detail='') { batch.diagnosticEvents ||= []; const stamp=now();if(['watchdog_frozen','tab_discarded'].includes(type)&&batch.diagnosticEvents.at(-1)?.type===type)return;batch.diagnosticEvents.push({at:stamp,type,detail:String(detail).slice(0,180)}); if(batch.diagnosticEvents.length>120)batch.diagnosticEvents=batch.diagnosticEvents.slice(-120); }
  function normalizedPageMetrics(value, task, actualPageUrl) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const triggers=['native_next','stable_bottom_next','memory_pressure','repeat_boundary','catalog_end','unconfirmed_boundary','scanning'];
    if (!triggers.includes(value.trigger)) return null;
    const count = key => Number.isSafeInteger(value[key]) && value[key] >= 0 && value[key] <= 10000000 ? value[key] : null;
    const memory = key => value[key] === null ? null : typeof value[key] === 'number' && Number.isFinite(value[key]) && value[key] >= 0 && value[key] <= 1048576 ? Math.round(value[key] * 100) / 100 : null;
    return { at: now(), taskKey: String(task.sellerKey || ''), pageUrl: String(actualPageUrl || '').slice(0,2048), trigger: value.trigger, newSkus: count('newSkus'), repeatSkus: count('repeatSkus'), discoveredSkus: count('discoveredSkus'), newChecked: count('newChecked'), pendingSkus: count('pendingSkus'), scrolls: count('scrolls'), heapUsedMb: memory('heapUsedMb'), heapLimitMb: memory('heapLimitMb'), elapsedMs: count('elapsedMs') };
  }
  async function browserSnapshot(batch,pageReportedHidden,pageFocused) {
    if(!Number.isInteger(batch?.tabId))return null;
    try {
      const tab=await chrome.tabs.get(batch.tabId);if(!pageMatches(tab.pendingUrl||tab.url||'',currentStore(batch)))return null;
      const win=await chrome.windows?.get?.(tab.windowId).catch(()=>null);
      const known=value=>typeof value==='boolean'?value:null;
      const previous=batch.diagnosticBrowser||{};
      return {tabStatus:tab.status||'unknown',frozen:known(tab.frozen),discarded:known(tab.discarded),tabActive:known(tab.active),windowFocused:known(win?.focused),pageReportedHidden:typeof pageReportedHidden==='boolean'?pageReportedHidden:previous.pageReportedHidden??null,pageFocused:typeof pageFocused==='boolean'?pageFocused:previous.pageFocused??null,pageReportedAt:typeof pageReportedHidden==='boolean'?now():previous.pageReportedAt||null,checkedAt:now()};
    } catch{return null;}
  }
  // Chrome does not support requesting debugger as an optional permission.
  // The trial code is retained but this release declares no debugger access.
  // Downgrade legacy stored flags even if a stale API object is exposed.
  function reconcileExperiment(batch){
    if(batch?.backgroundExperiment&&(!chrome.runtime?.getManifest?.().permissions?.includes('debugger')||!chrome.debugger?.attach||!chrome.debugger?.sendCommand)){
      batch.backgroundExperiment=false;
      batch.activityStatus='unavailable';
      batch.experimentMessage='当前版本不具备调试权限，使用普通后台扫描';
    }
    return batch;
  }
  async function read() { const batch=reconcileExperiment((await chrome.storage.local.get(KEY))[KEY] || null);for(const task of batch?.stores||[])ensureSegmentStates(task);return batch; }
  async function protectTab(tabId){
    if(!Number.isInteger(tabId)||!chrome.storage.session?.get)return;
    try{const stored=await chrome.storage.session.get(PROTECTION_KEY),record=stored[PROTECTION_KEY]||{};const tab=await chrome.tabs.get(tabId);if(!Object.hasOwn(record,tabId)){record[tabId]=tab.autoDiscardable!==false;await chrome.storage.session.set({[PROTECTION_KEY]:record})}if(tab.autoDiscardable!==false)await chrome.tabs.update(tabId,{autoDiscardable:false})}catch{}
  }
  async function releaseTab(tabId){
    if(!Number.isInteger(tabId)||!chrome.storage.session?.get)return;
    try{const stored=await chrome.storage.session.get(PROTECTION_KEY),record=stored[PROTECTION_KEY]||{};if(!Object.hasOwn(record,tabId))return;await chrome.tabs.update(tabId,{autoDiscardable:record[tabId]}).catch(()=>null);delete record[tabId];await chrome.storage.session.set({[PROTECTION_KEY]:record})}catch{}
  }
  async function releaseFocusExperiment(tabId) {
    if (!Number.isInteger(tabId) || experimentDebuggerTabId !== tabId) return;
    experimentDebuggerTabId = null;
    try { await chrome.debugger.sendCommand({tabId},'Emulation.setFocusEmulationEnabled',{enabled:false}); } catch {}
    try { await chrome.debugger.detach({tabId}); } catch {}
  }
  async function enableFocusExperiment(batch) {
    reconcileExperiment(batch);
    if (!batch?.backgroundExperiment || !Number.isInteger(batch.tabId)) return;
    if (experimentDebuggerTabId===batch.tabId) return;
    if (!chrome.debugger?.attach || !chrome.debugger?.sendCommand) { batch.activityStatus='unavailable'; return; }
    const target={tabId:batch.tabId};
    try {
      const tab=await chrome.tabs.get(batch.tabId);
      const task=currentStore(batch);
      if (!task || (tab.pendingUrl && !pageMatches(tab.pendingUrl,task)) || (!pageMatches(tab.url,task) && !pageMatches(tab.pendingUrl,task))) { batch.activityStatus='focus-emulation-unavailable'; return; }
      await chrome.debugger.attach(target,'1.3');
      experimentDebuggerTabId=batch.tabId;
      await chrome.debugger.sendCommand(target,'Emulation.setFocusEmulationEnabled',{enabled:true});
      batch.activityStatus='focus-emulation-enabled';
    } catch {
      // A denied permission or an existing user-owned DevTools session must not
      // interrupt category scanning, and must never be detached by this runner.
      if (experimentDebuggerTabId===batch.tabId) {
        try { await chrome.debugger.detach(target); } catch {}
        experimentDebuggerTabId=null;
      }
      batch.activityStatus='focus-emulation-unavailable';
      batch.experimentMessage='焦点模拟当前不可用，继续使用普通后台扫描';
    }
  }
  async function nativePageHidden(tabId) {
    try {
      const tab=await chrome.tabs.get(tabId);
      const win=await chrome.windows?.get?.(tab.windowId);
      return tab.active!==true || win?.focused!==true;
    } catch { return true; }
  }
  async function effectivePageHidden(batch,reportedHidden) {
    return batch?.backgroundExperiment ? nativePageHidden(batch.tabId) : reportedHidden===true;
  }
  async function createTaskWindow(url) {
    const win=await chrome.windows?.create?.({url,focused:false,type:'normal'});
    if (win?.tabs?.[0]) return win.tabs[0];
    return chrome.tabs.create({url,active:false});
  }
  async function save(batch) { reconcileExperiment(batch);batch.updatedAt = now();await chrome.storage.local.set({[KEY]:batch});if(batch.status==='running'){const alarm=await chrome.alarms?.get?.(ALARM);if(!alarm||alarm.periodInMinutes!==0.5)await chrome.alarms?.create?.(ALARM,{periodInMinutes:0.5})}else{await chrome.alarms?.clear?.(ALARM);if(experimentDebuggerTabId===batch.tabId&&batch.activityStatus==='focus-emulation-enabled')batch.activityStatus='focus-emulation-released';await releaseFocusExperiment(batch.tabId);await releaseTab(batch.tabId);await chrome.storage.local.set({[KEY]:batch})}if(batch?.taskProfileId){await syncTaskCheckpoint(batch);if(finished(batch))void scope.OzonWorkbenchCloud?.syncCategoryTasks?.(false)?.catch?.(()=>null);}return batch; }
  function bounded(promise,ms=MESSAGE_TIMEOUT_MS){let timer;return Promise.race([promise,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),ms)})]).finally(()=>clearTimeout(timer))}
  function phase(batch,mode,message){batch.pageMode=mode;batch.message=message;return batch}
  async function waitStatus(batch,message){if(batch.pageMode!=='waiting'||batch.message!==message){phase(batch,'waiting',message);await save(batch)}}
  function currentStore(batch) { return batch?.stores?.[batch.currentIndex] || null; }
  function runnableTask(task) {
    return !!task && !task.removedFromQueue && ['pending','deferred','partial','scanning','paused'].includes(task.status);
  }
  function nextResumeIndex(batch) {
    if (Number.isInteger(batch.resumeIndex) && runnableTask(batch.stores[batch.resumeIndex])) return batch.resumeIndex;
    if (runnableTask(currentStore(batch))) return batch.currentIndex;
    return batch.stores.findIndex(runnableTask);
  }
  function pageUrl(task) { return task?.pageUrl || task?.url || ""; }
  function pageMatches(actual, task) {
    return !!task && core.samePage(actual || "", task.url) && core.exactPageUrl(actual)===pageUrl(task);
  }
  function navigationMismatch(batch,task){
    const range=pagePriceRangeOf(batch?.options);
    if(task&&range){task.pagePriceStatus='unconfirmed';return range.currency==='CNY'?'任务标签页或人民币价格条件发生变化，已暂停，请返回原筛选页面':'任务标签页或卢布价格条件发生变化，已暂停，请返回原筛选页面'}
    return '任务标签页导航离开类目范围，已暂停';
  }
  const sourceKind=url=>core.keyFromUrl(url).startsWith('china-category:')?'china':'normal';
  function qualifiedTotal(batch) { return (batch.qualifiedSkuIds || []).length; }
  function allPendingSkus(task) {
    const observed = new Set(Array.isArray(task?.observedSkus) ? task.observedSkus.map(String) : []);
    const result = [], seen = new Set();
    if (task?.pendingByPage && typeof task.pendingByPage === 'object') {
      for (const entry of Object.values(task.pendingByPage)) {
        for (const raw of Array.isArray(entry?.skus) ? entry.skus : []) {
          const s = String(raw || '').trim();
          if (/^\d+$/.test(s) && !observed.has(s) && !seen.has(s)) { seen.add(s); result.push(s); }
        }
      }
    }
    for (const raw of Array.isArray(task?.pendingSkus) ? task.pendingSkus : []) {
      const s = String(raw || '').trim();
      if (/^\d+$/.test(s) && !observed.has(s) && !seen.has(s)) { seen.add(s); result.push(s); }
    }
    return result.slice(-5000);
  }
  function normalizePendingByPage(source, observedSkus = [], expectedBaseUrl = '') {
    const observed = new Set((Array.isArray(observedSkus) ? observedSkus : []).map(String));
    const expectedCanons = (Array.isArray(expectedBaseUrl)?expectedBaseUrl:expectedBaseUrl?[expectedBaseUrl]:[]).map(u=>core.exactPageUrl(u)).filter(Boolean);
    const output = {};
    let total = 0;
    for (const [rawUrl, rawEntry] of Object.entries(source && typeof source === 'object' && !Array.isArray(source) ? source : {})) {
      let pageUrl;
      try {
        const parsed = new URL(String(rawUrl));
        if (parsed.protocol !== 'https:' || !(parsed.hostname === 'ozon.ru' || parsed.hostname.endsWith('.ozon.ru')) || !(parsed.pathname.startsWith('/category/') || parsed.pathname.startsWith('/highlight/'))) continue;
        pageUrl = expectedCanons.length ? core.exactPageUrl(parsed.href) : parsed.href;
        if (!pageUrl) continue;
        if (expectedCanons.length && !expectedCanons.some(expectedCanon=>pageUrl===expectedCanon||core.paginationUrl?.(pageUrl,expectedCanon))) continue;
      } catch { continue; }
      const skus = [...new Set((Array.isArray(rawEntry?.skus) ? rawEntry.skus : []).map(String).filter(s => s.length > 0 && [...s].every(ch => ch >= '0' && ch <= '9') && !observed.has(s)))].slice(-500);
      if (!skus.length || total >= 5000 || Object.keys(output).length >= 200) continue;
      const kept = skus.slice(0, 5000 - total);
      output[pageUrl] = { skus: kept, revisitAttempts: Math.max(0, Math.min(PENDING_PAGE_REVISIT_LIMIT, Number(rawEntry?.revisitAttempts) || 0)) };
      total += kept.length;
    }
    return output;
  }
  function syncPendingByPage(task, currentPageUrl, currentPagePendingSkus) {
    if (!task) return [];
    const observed = new Set(Array.isArray(task.observedSkus) ? task.observedSkus.map(String) : []);
    task.pendingByPage ||= {};
    for (const [pUrl, entry] of Object.entries(task.pendingByPage)) {
      const filtered = (Array.isArray(entry?.skus) ? entry.skus : []).map(String).filter(s => /^\d+$/.test(s) && !observed.has(s));
      if (filtered.length) task.pendingByPage[pUrl] = { skus: [...new Set(filtered)].slice(-500), revisitAttempts: Number(entry?.revisitAttempts) || 0 };
      else delete task.pendingByPage[pUrl];
    }
    if (currentPageUrl && Array.isArray(currentPagePendingSkus)) {
      const clean = [...new Set(currentPagePendingSkus.map(String).filter(s => /^\d+$/.test(s) && !observed.has(s)))].slice(-500);
      if (clean.length) task.pendingByPage[currentPageUrl] = { skus: clean, revisitAttempts: Number(task.pendingByPage[currentPageUrl]?.revisitAttempts) || 0 };
      else delete task.pendingByPage[currentPageUrl];
    }
    const merged = [], seen = new Set();
    for (const entry of Object.values(task.pendingByPage)) {
      for (const s of entry.skus || []) if (!seen.has(s)) { seen.add(s); merged.push(s); }
    }
    task.pendingSkus = merged;
    task.pendingCount = merged.length;
    return merged;
  }
  function nextPendingRevisitPage(task) {
    if (!task?.pendingByPage || typeof task.pendingByPage !== 'object') return null;
    for (const [pUrl, entry] of Object.entries(task.pendingByPage)) {
      if(activeSegment(task)&&!inSegmentPage(pUrl,task))continue;
      const skus = Array.isArray(entry?.skus) ? entry.skus : [];
      const attempts = Number(entry?.revisitAttempts) || 0;
      if (skus.length > 0 && attempts < PENDING_PAGE_REVISIT_LIMIT) return { url: pUrl, skus };
    }
    return null;
  }
  function batchUnresolvedErpCount(batch) {
    return (batch?.stores || []).filter(t => !t?.removedFromQueue).reduce((sum, t) => sum + (Number(t?.unresolvedErpCount ?? t?.pendingCount) || 0), 0);
  }
  function computeNoNewSkuMinutes(batch, task) {
    if (!batch || batch.status !== 'running') return 0;
    const lastResp = Math.max(Date.parse(batch.lastSampleAt) || 0, Date.parse(batch.lastProgressAt) || 0);
    if (!lastResp || (Date.now() - lastResp) > 90000) return 0;
    const ref = Math.max(Date.parse(task?.lastNewSkuAt) || 0, Date.parse(batch.lastNewSkuAt) || 0, Date.parse(task?.lastDiscoveryAt) || 0, Date.parse(batch.lastDiscoveryAt) || 0, Date.parse(batch.startedAt) || 0);
    const diff = ref > 0 ? Date.now() - ref : 0;
    return diff >= STALE_NO_NEW_SKU_MS ? Math.floor(diff / 60000) : 0;
  }
  function finishAtTarget(batch) {
    if (qualifiedTotal(batch) < batch.options.targetCount) return false;
    const unresolved = batchUnresolvedErpCount(batch);
    batch.status = "completed";
    batch.message = unresolved > 0
      ? `已达到批次目标有效商品数（有 ${unresolved} 件 ERP 未就绪）`
      : "已达到批次目标有效商品数";
    for (const task of batch.stores) if (task.status === 'deferred') {
      task.status = 'partial'; task.note = '批次目标已达到，保留已采记录';
    } else if (task.status === "pending" || task.status === "scanning") {
      task.status = task.qualifiedCount ? "completed" : "skipped";
      if (!task.qualifiedCount) task.skipReason = "批次目标已达到，未扫描";
    }
    return true;
  }
  function snapshot() { return read().then(batch => batch ? { batch: clone(batch), stores: clone(batch.results || {}) } : null); }
  async function snapshotHistory() { return clone((await chrome.storage.local.get(HISTORY_KEY))[HISTORY_KEY] || []); }
  async function readTasks() {
    const raw = (await chrome.storage.local.get(TASKS_KEY))[TASKS_KEY];
    return Array.isArray(raw) ? clone(raw) : [];
  }
  async function writeTasks(tasks) {
    const clean = (Array.isArray(tasks) ? tasks : []).slice(0, TASKS_LIMIT);
    await chrome.storage.local.set({ [TASKS_KEY]: clean });
    return clean;
  }
  async function readDeletedTasks() {
    const raw = (await chrome.storage.local.get(TASKS_DELETED_KEY))[TASKS_DELETED_KEY];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const cutoff = Date.now() - TASKS_DELETED_TTL_MS;
    const entries = Object.entries(raw).filter(([id, ts]) => typeof id === 'string' && id && Number.isFinite(Date.parse(String(ts))) && Date.parse(String(ts)) >= cutoff);
    entries.sort((a, b) => Date.parse(String(b[1])) - Date.parse(String(a[1])));
    return Object.fromEntries(entries.slice(0, TASKS_DELETED_LIMIT));
  }
  async function writeDeletedTasks(map) {
    const clean = map && typeof map === 'object' && !Array.isArray(map) ? map : {};
    const cutoff = Date.now() - TASKS_DELETED_TTL_MS;
    const entries = Object.entries(clean).filter(([id, ts]) => typeof id === 'string' && id && Number.isFinite(Date.parse(String(ts))) && Date.parse(String(ts)) >= cutoff);
    entries.sort((a, b) => Date.parse(String(b[1])) - Date.parse(String(a[1])));
    const pruned = Object.fromEntries(entries.slice(0, TASKS_DELETED_LIMIT));
    await chrome.storage.local.set({ [TASKS_DELETED_KEY]: pruned });
    return pruned;
  }
  async function exportTasksState() {
    return queue(async () => ({ tasks: await readTasks(), deletedTasks: await readDeletedTasks() }));
  }
  async function applyMergedTasksState(merged) {
    return queue(async () => {
      if (!merged || typeof merged !== 'object') return;
      if (Array.isArray(merged.tasks)) {
        const local=new Map((await readTasks()).map(t=>[t.id,t]));
        for(const remote of merged.tasks){
          const prior=local.get(remote.id);
          if(!prior||Date.parse(remote.resetAt||'')>Date.parse(prior.resetAt||'1970-01-01'))continue;
          const sameConfig=remote.configUpdatedAt===prior.configUpdatedAt;
          if(sameConfig&&prior.options?.priceSegmentWidth&&!remote.options?.priceSegmentWidth)remote.options={...remote.options,priceSegmentWidth:prior.options.priceSegmentWidth};
          try{if(core.segmentPlanKey(remote.options||{})!==core.segmentPlanKey(prior.options||{}))continue;}catch{continue;}
          for(const [key,cp] of Object.entries(prior.checkpoints||{})){
            if(!cp.priceSegmentRanges?.length)continue;
            const rcp=remote.checkpoints?.[key];
            if(!rcp||(rcp.priceSegmentPlanKey!==cp.priceSegmentPlanKey&&!(sameConfig&&!rcp.priceSegmentPlanKey)))continue;
            if(!rcp.priceSegmentRanges?.length||Date.parse(cp.updatedAt)>Date.parse(rcp.updatedAt||'')){
              const observedSkus=capUniqueList([...(rcp.observedSkus||[]),...(cp.observedSkus||[])],CHECKPOINT_SKU_LIMIT),pending={...rcp.pendingByPage};
              for(const [page,entry] of Object.entries(cp.pendingByPage||{}))pending[page]={skus:capUniqueList([...(pending[page]?.skus||[]),...(entry.skus||[])],500),revisitAttempts:Math.max(Number(pending[page]?.revisitAttempts)||0,Number(entry.revisitAttempts)||0)};
              remote.checkpoints[key]={...rcp,...cp,observedSkus,observedCount:Math.max(observedSkus.length,Number(rcp.observedCount)||0,Number(cp.observedCount)||0),qualifiedCount:Math.max(Number(rcp.qualifiedCount)||0,Number(cp.qualifiedCount)||0),visitedPages:capUniqueList([...(rcp.visitedPages||[]),...(cp.visitedPages||[])],200),pendingByPage:normalizePendingByPage(pending,observedSkus)};
            }
          }
        }
        await writeTasks(merged.tasks);
      }
      if (merged.deletedTasks && typeof merged.deletedTasks === 'object') await writeDeletedTasks(merged.deletedTasks);
    });
  }
  function reconcileCheckpointPageUrl(cpPageUrl, baseUrl, options) {
    const expectedBase = core.pricePageUrl(baseUrl, options);
    if (!cpPageUrl || !core.samePage(cpPageUrl, baseUrl)) return expectedBase;
    const exact = core.exactPageUrl(cpPageUrl);
    if (!exact) return expectedBase;
    if (exact === expectedBase) return exact;
    if (core.paginationUrl?.(exact, expectedBase)) return exact;
    return expectedBase;
  }
  function capUniqueList(list, limit) {
    const seen = new Set();
    for (const item of Array.isArray(list) ? list : []) {
      const s = String(item || '').trim();
      if (s) seen.add(s);
    }
    const arr = [...seen];
    return arr.length > limit ? arr.slice(arr.length - limit) : arr;
  }
  function computeProfileStats(profile) {
    const urls = Array.isArray(profile?.urls) ? profile.urls : [];
    const cps = profile?.checkpoints || {};
    let exhaustedCount = 0;
    let observedTotal = 0;
    for (const url of urls) {
      const cp = cps[core.keyFromUrl(url)];
      if (!cp) continue;
      if ((cp.priceSegmentPlanKey||'')===core.segmentPlanKey(profile.options||{}) && cp.exhausted === true) exhaustedCount++;
      observedTotal += Number(cp.observedCount ?? cp.observedSkus?.length ?? 0) || 0;
    }
    return {
      totalCategories: urls.length,
      exhaustedCount,
      remainingCategories: Math.max(0, urls.length - exhaustedCount),
      observedTotal,
      priorQualifiedCount: (profile?.priorQualifiedSkuIds || []).length
    };
  }
  const taskProfileSummary = profile => ({ ...clone(profile), stats: computeProfileStats(profile) });
  async function syncTaskCheckpoint(batch) {
    if (!batch?.taskProfileId) return;
    const tasks = await readTasks();
    const index = tasks.findIndex(t => t.id === batch.taskProfileId);
    if (index < 0) return;
    const profile = tasks[index];
    profile.checkpoints ||= {};
    profile.batchStoreCounts ||= {};
    for (const task of batch.stores || []) {
      const key = task.sellerKey || core.keyFromUrl(task.url);
      if (!key) continue;
      const oldCp = profile.checkpoints[key] || {};
      const prevCp = (oldCp.priceSegmentPlanKey||'')===(task.priceSegmentPlanKey||'') ? oldCp : {};
      const observedSkus = capUniqueList([...(prevCp.observedSkus || []), ...(task.observedSkus || [])], CHECKPOINT_SKU_LIMIT);
      const visitedPages = capUniqueList([...(prevCp.visitedPages || []), ...(task.visitedPages || [])], 200);
      const mergedPendingByPage = {};
      for (const [page, entry] of Object.entries({ ...normalizePendingByPage(prevCp.pendingByPage, observedSkus), ...normalizePendingByPage(task.pendingByPage, observedSkus) })) {
        const prior = mergedPendingByPage[page];
        mergedPendingByPage[page] = {
          skus: capUniqueList([...(prior?.skus || []), ...(entry?.skus || [])], 500),
          revisitAttempts: Math.max(Number(prior?.revisitAttempts) || 0, Number(entry?.revisitAttempts) || 0)
        };
      }
      const pendingByPage = normalizePendingByPage(mergedPendingByPage, observedSkus);
      const bsKey = `${batch.id}:${key}`;
      const prevStoreCount = Number(profile.batchStoreCounts[bsKey]) || 0;
      const currStoreCount = Number(task.qualifiedCount) || 0;
      let nextStoreQual = Number(prevCp.qualifiedCount) || 0;
      if (currStoreCount >= prevStoreCount) {
        nextStoreQual += currStoreCount - prevStoreCount;
        profile.batchStoreCounts[bsKey] = currStoreCount;
      }
      profile.checkpoints[key] = {
        pageUrl: task.pageUrl || prevCp.pageUrl || task.url,
        visitedPages,
        observedSkus,
        pendingByPage,
        exhausted: task.priceSegmentPlanKey?task.exhausted===true&&task.priceSegments.every(s=>s.state==='ended'):prevCp.exhausted === true || task.exhausted === true,
        observedCount: observedSkus.length,
        qualifiedCount: nextStoreQual,
        ...segmentCheckpoint(task),
        updatedAt: now()
      };
    }
    profile.batchQualifiedCounts ||= {};
    const prevBatchCount = Number(profile.batchQualifiedCounts[batch.id]) || 0;
    const currBatchCount = (batch.qualifiedSkuIds || []).length;
    if (currBatchCount >= prevBatchCount) {
      profile.totalQualifiedCount = Math.max(0, Number(profile.totalQualifiedCount) || 0) + (currBatchCount - prevBatchCount);
      profile.batchQualifiedCounts[batch.id] = currBatchCount;
    }
    profile.priorQualifiedSkuIds = capUniqueList([...(profile.priorQualifiedSkuIds || []), ...(batch.priorQualifiedSkuIds || []), ...(batch.qualifiedSkuIds || [])], CHECKPOINT_SKU_LIMIT);
    profile.lastBatchId = batch.id;
    profile.updatedAt = now();
    await writeTasks(tasks);
  }
  function selectContinuationEntries(source, mode = 'remaining_only') {
    const stores = Array.isArray(source?.stores) ? source.stores : [];
    const selected = [];
    for (const task of stores) {
      if (!task?.url) continue;
      if (task.removedFromQueue === true || task.exhausted === true) continue;
      if (task.status === 'skipped' && task.skipReason === '手动跳过') continue;
      if (mode === 'remaining_only' && task.status === 'completed'&&!task.priceSegments?.some(s=>s.state!=='ended')) continue;
      selected.push({
        url: task.url,
        label: task.label || '',
        checkpoint: {
          pageUrl: task.pageUrl || task.url,
          visitedPages: task.visitedPages || [],
          observedSkus: task.observedSkus || [],
          pendingByPage: task.pendingByPage || {},
          ...segmentCheckpoint(task)
        }
      });
    }
    return selected;
  }
  const finished = batch => !!batch && ["completed", "stopped", "failed"].includes(batch.status);
  const emptyFinished = batch => finished(batch) && qualifiedTotal(batch) === 0;
  const historySummary = batch => ({ id: batch.id, status: batch.status, updatedAt: batch.updatedAt, qualifiedCount: qualifiedTotal(batch), storeCount: batch.stores?.length || 0 });
  function hudSummary(batch) {
    if (!batch) return null;
    const task = currentStore(batch);
    const total = Array.isArray(batch.stores) ? batch.stores.length : 0;
    const current = Number(batch.currentIndex || 0);
    const urlStr = task ? pageUrl(task) : '';
    let pageNum = 1;
    try { if (urlStr) pageNum = Math.max(1, Number(new URL(urlStr).searchParams.get('page') || 1) || 1); } catch {}
    const observed = Array.isArray(batch.stores) ? batch.stores.reduce((sum, entry) => sum + (Number(entry?.observedCount) || 0), 0) : 0;
    const version = String(scope.chrome?.runtime?.getManifest?.()?.version || '');
    const funnel=batch.funnel||summarizeBatchFunnel(batch);
    const segment=activeSegment(task);
    return {
      version,
      batchId: batch.id,
      status: batch.status,
      categoryName: String(task?.name || task?.label || task?.sellerKey || '类目扫描'),
      sellerKey: String(task?.sellerKey || ''),
      categoryIndex: total ? Math.min(total, current + 1) : 0,
      categoryTotal: total,
      pageNum,
      observed,
      qualified: qualifiedTotal(batch),
      targetCount: Number(batch.options?.targetCount || 0),
      taskQualified: Number(task?.qualifiedCount || 0),
      perCategoryLimit: Number.isInteger(batch.options?.perCategoryLimit) ? batch.options.perCategoryLimit : null,
      pending: Number(task?.pendingCount || 0),
      unresolvedErpCount: batchUnresolvedErpCount(batch),
      noNewSkuMinutes: computeNoNewSkuMinutes(batch, task),
      discovered: Number(task?.discoveredCount || 0),
      erpReady: Number(task?.erpReadyCount || 0),
      labelHit: Number(funnel.labelHit||0),
      duplicate: Number(funnel.duplicate||0),
      priceSegment: segment?{...segment,index:task.priceSegmentIndex,total:task.priceSegments.length}:null,
      revisitingPendingPage: Boolean(task?.revisitingPendingPage),
      pageHidden: batch.pageMode === 'background',
      message: String(batch.message || ''),
    };
  }
  async function notifyHud(batch) {
    if (batch?.tabId) await bounded(chrome.tabs.sendMessage(batch.tabId, { type: "categoryHudUpdate", batchId: batch.id, hud: hudSummary(batch) })).catch(() => null);
  }
  function assertActive(batch, m, sender, requirePage = true) {
    if (!batch || batch.id !== m.batchId) throw Error("类目批次已变化");
    if (batch.status !== 'running' || currentStore(batch)?.status !== 'scanning') throw Error('类目任务已暂停或不再活动');
    if (!batch.attemptId || batch.attemptId !== m.attemptId) throw Error("类目扫描尝试已失效");
    if (!batch.tabId || sender?.tab?.id !== batch.tabId) throw Error(`消息来自非类目任务标签页 (${sender?.tab?.id ?? "missing"}/${batch.tabId ?? "missing"})`);
    const task = currentStore(batch);
    if (!task || !pageMatches(m.categoryUrl, task)) throw Error("类目页面与当前任务不匹配");
    if (requirePage && !pageMatches(sender?.tab?.url || "", task)) throw Error("标签页当前页面不属于此类目任务");
    return task;
  }
  async function stopScanner(batch) {
    if (batch?.tabId) await bounded(chrome.tabs.sendMessage(batch.tabId, { type: "categoryScanStop", batchId: batch.id, attemptId: batch.attemptId, hud: hudSummary(batch) })).catch(() => null);
  }
  async function retireOldTab(batch, options = {}) {
    const oldId = batch?.retiringTabId;
    if (!Number.isInteger(oldId)) return;
    const shouldActivate = options.activateNew === true && batch.retiringTabWasActive === true;
    delete batch.retiringTabId;
    delete batch.retiringTabWasActive;
    delete batch.retiringWaitCount;
    if (shouldActivate && Number.isInteger(batch.tabId) && batch.tabId !== oldId) {
      await chrome.tabs.update(batch.tabId, { active: true }).catch(() => null);
    }
    if (oldId !== batch.tabId) {
      await releaseFocusExperiment(oldId);
      await releaseTab(oldId);
      await chrome.tabs.remove(oldId).catch(() => null);
    }
  }
  async function replaceTaskTab(batch, targetUrl, oldTab = null, options = {}) {
    await retireOldTab(batch, { activateNew: false });
    const oldTabId = oldTab?.id ?? batch.tabId;
    const deferCloseOld = options.deferCloseOld === true && oldTab && Number.isInteger(oldTab.windowId) && Number.isInteger(oldTabId);
    let fresh = null;
    if (oldTab && Number.isInteger(oldTab.windowId)) {
      fresh = await chrome.tabs.create({ windowId: oldTab.windowId, url: targetUrl, active: deferCloseOld ? false : oldTab.active === true }).catch(() => null);
    }
    if (!fresh) fresh = await createTaskWindow(targetUrl);
    batch.tabId = fresh.id;
    if (deferCloseOld && fresh.id !== oldTabId) {
      batch.retiringTabId = oldTabId;
      batch.retiringTabWasActive = oldTab.active === true;
      batch.retiringWaitCount = 0;
    }
    await protectTab(fresh.id);
    await save(batch);
    if (!deferCloseOld && Number.isInteger(oldTabId) && oldTabId !== fresh.id) {
      await releaseFocusExperiment(oldTabId);
      await releaseTab(oldTabId);
      await chrome.tabs.remove(oldTabId).catch(() => null);
    }
    return fresh;
  }
  async function recoverCrashedTab(batch, task, tab, reasonLabel) {
    if (!task || !tab || !pageMatches(tab.url, task) || tab.pendingUrl || tab.frozen || tab.discarded) return false;
    if ((Number(task.crashRecoveryCount) || 0) >= CRASH_RECOVER_LIMIT) {
      batch.status = 'paused';
      task.status = task.observedCount || task.pendingCount ? 'partial' : 'pending';
      task.note = '采集页连续崩溃或无响应，已保存进度';
      batch.message = '采集页连续崩溃达到自动恢复上限，已保存进度并暂停；可关闭原页面后点击继续。';
      diagnosticEvent(batch, 'tab_crash_limit');
      await save(batch);
      return true;
    }
    task.crashRecoveryCount = (Number(task.crashRecoveryCount) || 0) + 1;
    batch.recoveryAttempts = 0;
    batch.noResponseCount = 0;
    batch.attemptId = uuid();
    batch.watchdogSince = now();
    delete task.waitSince;
    delete task.waitReason;
    diagnosticEvent(batch, 'tab_crash_recover', `${reasonLabel} (${task.crashRecoveryCount}/${CRASH_RECOVER_LIMIT})`);
    phase(batch, 'recovering', `采集页无响应或内存崩溃，正在新标签页自动续扫（${task.crashRecoveryCount}/${CRASH_RECOVER_LIMIT}）`);
    const fresh = await replaceTaskTab(batch, pageUrl(task), tab);
    await enableFocusExperiment(batch);
    await save(batch);
    const liveTab = await chrome.tabs.get(fresh.id).catch(() => null);
    if (liveTab?.status === 'complete' && pageMatches(liveTab.url, task) && !liveTab.pendingUrl && !liveTab.frozen && !liveTab.discarded) {
      try { await startScanner(batch, task); }
      catch { await waitStatus(batch, '新采集页等待读取器响应，正在自动检查。'); }
    }
    return true;
  }
  // Store the checkpoint and intended destination before sending a navigation.
  // A restart or failed navigation can then resume without losing either task.
  async function switchTask(batch, index, allowFreshWindow = false) {
    const previous = currentStore(batch), next = batch.stores[index];
    diagnosticEvent(batch,'switch',`${previous?.sellerKey||'none'} -> ${next?.sellerKey||'unknown'}`);
    batch.diagnosticBrowser=null;batch.noResponseCount=0;delete batch.recentWaitReason;
    const resumingSwitch = batch.resumeIndex === index;
    batch.resumeIndex = index;
    await save(batch);
    try {
      const tab = batch.tabId == null ? null : await chrome.tabs.get(batch.tabId).catch(()=>null);
      const actual = tab && (tab.pendingUrl || tab.url);
      // Only reuse a tab whose native URL proves it belongs to this batch. If
      // the owned tab was closed or navigated elsewhere, leave it alone and
      // create a fresh task window for the explicitly selected category.
      if (tab && (pageMatches(actual, previous) || ((resumingSwitch || allowFreshWindow) && pageMatches(actual, next)))) {
        await stopScanner(batch);
        if (!pageMatches(actual, next)) {
          await replaceTaskTab(batch, pageUrl(next), tab, { deferCloseOld: true });
          diagnosticEvent(batch, 'tab_recycled', `切换类目重建标签页释放内存: ${next.sellerKey}`);
        }
      } else if (allowFreshWindow) {
        if (batch.tabId != null) { await releaseFocusExperiment(batch.tabId); await releaseTab(batch.tabId); }
        const fresh = await createTaskWindow(pageUrl(next));
        batch.tabId = fresh.id;
        await protectTab(batch.tabId);
      } else throw Error();
    } catch {
      batch.status = 'paused';
      batch.message = '切换前无法确认采集页，进度已保存。请检查原标签页后继续。';
      await save(batch);
      return;
    }
    batch.currentIndex = index;
    delete batch.resumeIndex;
    if (next.status === 'deferred') next.revisitCount = 1;
    next.status = 'scanning';
    delete next.note;
    delete next.waitSince;
    delete next.waitReason;
    batch.attemptId = uuid();
    batch.watchdogSince = now();
    batch.recoveryAttempts = 0;
    await protectTab(batch.tabId);
    phase(batch,'waiting',next.revisitCount ? '正在回查已保存的类目' : '等待下一类目页面加载');
    await save(batch);
    await enableFocusExperiment(batch);
    await save(batch);
    // onUpdated handles loading pages. A same-page return needs an explicit start.
    const tab = await chrome.tabs.get(batch.tabId).catch(()=>null);
    if (tab?.status === 'complete' && pageMatches(tab.url,next) && !tab.pendingUrl && !tab.frozen && !tab.discarded) {
      try { await startScanner(batch,next); }
      catch { await waitStatus(batch,'页面读取器暂未响应，正在等待自动恢复。'); }
    }
  }
  async function beginPendingPageRevisit(batch, task, revisit) {
    task.pendingByPage[revisit.url].revisitAttempts = (Number(task.pendingByPage[revisit.url].revisitAttempts) || 0) + 1;
    task.revisitingPendingPage = revisit.url;
    task.reachedCatalogEnd = true;
    task.pageUrl = revisit.url;
    const oldTab = batch.tabId == null ? null : await chrome.tabs.get(batch.tabId).catch(() => null);
    diagnosticEvent(batch, 'pending_page_revisit', `回查原页 ${revisit.skus.length} 件待就绪 ERP`);
    phase(batch, 'waiting', `正在回查原页未就绪的 ERP 商品（${revisit.skus.length} 件）`);
    await stopScanner(batch);
    batch.attemptId = uuid(); batch.watchdogSince = now(); batch.recoveryAttempts = 0; batch.noResponseCount = 0;
    delete task.waitSince; delete task.waitReason;
    const fresh = await replaceTaskTab(batch, revisit.url, oldTab, { deferCloseOld: true });
    await enableFocusExperiment(batch);
    await save(batch);
    const liveTab = await chrome.tabs.get(fresh.id).catch(() => null);
    if (liveTab?.status === 'complete' && pageMatches(liveTab.url, task) && !liveTab.pendingUrl && !liveTab.frozen && !liveTab.discarded) {
      try { await startScanner(batch, task); } catch { await waitStatus(batch, '新采集页等待读取器响应，正在自动检查。'); }
    }
    return { ok: true, batch: clone(batch), hud: hudSummary(batch) };
  }
  function nextPriceSegment(task, includeDeferred=false){
    ensureSegmentStates(task);
    const ranges=task.priceSegments||[];
    const pending=ranges.findIndex(s=>s.state==='pending');
    return pending>=0?pending:includeDeferred?ranges.findIndex(s=>s.state==='deferred'):-1;
  }
  function setSegmentDestination(task,index){
    task.priceSegmentIndex=index;
    const segment=activeSegment(task),base=segmentBase(task,segment);
    segment.state='pending';
    task.pageUrl=segment.checkpointPage&&(core.exactPageUrl(segment.checkpointPage)===base||core.paginationUrl(segment.checkpointPage,base))?core.exactPageUrl(segment.checkpointPage):base;
    task.pagePriceStatus='pending';task.status='scanning';
    for(const key of ['reachedCatalogEnd','revisitingPendingPage','syntheticPage','lastPageDiscoveredSkus','lastRecycleErpReadyCount','waitSince','waitReason','note','unresolvedErpSkus','unresolvedErpCount'])delete task[key];
    task.memoryRecycleCount=0;task.crashRecoveryCount=0;task.zeroGainRecycleCount=0;
  }
  async function moveToPriceSegment(batch,task,index,message){
    await retireOldTab(batch,{activateNew:false});
    const oldTab=batch.tabId==null?null:await chrome.tabs.get(batch.tabId).catch(()=>null);
    const mayReuse=oldTab&&pageMatches(oldTab.pendingUrl||oldTab.url,task);
    await stopScanner(batch);
    setSegmentDestination(task,index);
    delete batch.currentPageMetrics;
    batch.status='running';batch.attemptId=uuid();batch.watchdogSince=now();batch.recoveryAttempts=0;batch.noResponseCount=0;
    phase(batch,'waiting',message||`等待价格段 ${index+1}/${task.priceSegments.length} 加载`);
    await save(batch);
    try{
      if(oldTab&&!mayReuse)throw Error('原采集标签页地址变化');
      const fresh=await replaceTaskTab(batch,task.pageUrl,oldTab,{deferCloseOld:true});
      await enableFocusExperiment(batch);await save(batch);
      const live=await chrome.tabs.get(fresh.id).catch(()=>null);
      if(live?.status==='complete'&&pageMatches(live.url,task)&&!live.pendingUrl&&!live.frozen&&!live.discarded){
        try{await startScanner(batch,task)}catch{await waitStatus(batch,'新价格段等待读取器响应。')}
      }
    }catch{
      const remainingTab=batch.tabId==null?null:await chrome.tabs.get(batch.tabId).catch(()=>null);
      if(remainingTab&&!pageMatches(remainingTab.url,task)){
        await releaseFocusExperiment(remainingTab.id);await releaseTab(remainingTab.id);batch.tabId=null;
      }
      batch.status='paused';task.status='partial';task.note=batch.message='下一价格段未能打开，已保存断点，请检查页面后继续';
      await save(batch);await notifyHud(batch);
    }
    return {ok:true,batch:clone(batch),hud:hudSummary(batch)};
  }
  async function finishOrAdvancePriceSegments(batch,task){
    ensureSegmentStates(task);
    const next=nextPriceSegment(task);
    if(next>=0)return moveToPriceSegment(batch,task,next);
    if(task.priceSegments.some(s=>s.state==='deferred')){
      task.status='partial'; task.exhausted=false;
      task.note='仍有手动跳过的价格段待续扫';
      diagnosticEvent(batch,'price_segments_deferred',task.note);
      await advance(batch);
      if(batch.status==='paused'){batch.message='仍有跳过的价格段待续扫；可在管理页选择价格段继续';await save(batch);await notifyHud(batch);}
      return {ok:true,batch:clone(batch),hud:hudSummary(batch)};
    }
    return null;
  }
  async function splitMemoryLimitedSegment(batch,task){
    const active=activeSegment(task),net=networkSnapshot(batch.tabId);
    if(!active||active.state!=='pending'||task.pagePriceStatus!=='confirmed'||net.rateLimited||net.inFlight>0||net.lastStatus===403||net.lastStatus===429)return null;
    const ranges=core.splitPriceSegment(active);
    if(!ranges.length||task.priceSegments.length>=core.PRICE_SEGMENT_LIMIT||(batch.stores||[]).reduce((n,t)=>n+(t.priceSegments?.length||0),0)>=core.PRICE_SEGMENT_BATCH_LIMIT)return null;
    const index=task.priceSegmentIndex;
    task.priceSegments.splice(index,1,...ranges);
    ensureSegmentStates(task);
    diagnosticEvent(batch,'price_segment_split',`${active.min}–${active.max} ${active.currency} -> ${ranges[0].min}–${ranges[0].max}, ${ranges[1].min}–${ranges[1].max}；原段已采和待查保留`);
    return moveToPriceSegment(batch,task,index,`当前价格段内存压力过高，已细分为 ${ranges[0].min}–${ranges[0].max} / ${ranges[1].min}–${ranges[1].max}`);
  }
  async function completeCatalogEnd(batch, task, syntheticBoundary=false) {
    if (Number.isInteger(batch.retiringTabId)) await retireOldTab(batch, { activateNew: true });
    const segment=activeSegment(task);
    if(segment){
      const net=networkSnapshot(batch.tabId);
      if((!syntheticBoundary&&task.pagePriceStatus!=='confirmed')||net.inFlight>0||net.rateLimited||net.lastStatus===403||net.lastStatus===429){
        await stopScanner(batch);task.status='partial';batch.status='paused';
        task.note=batch.message='当前价格段的价格或加载状态尚未确认，已保留进度，请检查后继续';
        await save(batch);await notifyHud(batch);return {ok:true,batch:clone(batch),hud:hudSummary(batch)};
      }
    }
    const revisit = nextPendingRevisitPage(task);
    if (revisit) return beginPendingPageRevisit(batch, task, revisit);
    const unresolved = allPendingSkus(task);
    task.unresolvedErpSkus = unresolved;
    task.unresolvedErpCount = unresolved.length;
    if (unresolved.length > 0) task.note = `有 ${unresolved.length} 件 ERP 未就绪`;
    delete task.syntheticPage;
    delete task.lastPageDiscoveredSkus;
    if(segment){
      segment.state='ended';delete segment.checkpointPage;
      ensureSegmentStates(task);
      diagnosticEvent(batch,'price_segment_end',`价格段 ${task.priceSegmentIndex+1}/${task.priceSegments.length} 已结束`);
      const next=await finishOrAdvancePriceSegments(batch,task);if(next)return next;
    }
    diagnosticEvent(batch, 'category_complete', unresolved.length ? `有 ${unresolved.length} 件 ERP 未就绪` : '');
    task.status = "completed"; task.exhausted = true; delete task.waitSince; delete task.waitReason;
    await advance(batch);
    return { ok: true, batch: clone(batch), hud: hudSummary(batch) };
  }
  async function advance(batch) {
    let next = batch.stores.findIndex(task=>task.status === 'pending');
    if (next < 0) next = batch.stores.findIndex(task=>task.status === 'deferred');
    if (next >= 0) return switchTask(batch,next);
    const partial = batch.stores.findIndex(task=>task.status === 'partial');
    if (partial >= 0) {
      batch.status = 'paused';
      if (currentStore(batch).status !== 'partial') batch.resumeIndex = partial;
      batch.message = '本批仍有类目待人工检查，自动回查已结束。已采记录已保存，可检查后继续。';
    } else {
      batch.status = 'completed';
      const unresolved = batchUnresolvedErpCount(batch);
      batch.message = unresolved > 0
        ? `本批类目已扫描完成（有 ${unresolved} 件 ERP 未就绪，详见类目结果与诊断）`
        : '本批类目已扫描完成';
    }
    await retireOldTab(batch, { activateNew: false });
    await stopScanner(batch);
    await save(batch);
    await notifyHud(batch);
  }
  async function startScanner(batch,task){
    const opts=activeOptions(batch,task);
    if(hasPagePrice(opts)&&task.pagePriceStatus!=='pending'){task.pagePriceStatus='pending';await save(batch);}
    const injection=await bounded(chrome.scripting.executeScript({target:{tabId:batch.tabId},files:['store-scanner-core.js','category-core.js','category-scanner.js']}));
    if(injection===null)throw Error('扫描页面暂未响应');
    const pageNativeHidden=batch.backgroundExperiment?await nativePageHidden(batch.tabId):false;
    const targetPage=pageUrl(task);
    const pagePending=task.pendingByPage?(task.pendingByPage[targetPage]?.skus||[]):(task.pendingSkus||[]);
    const settledPositiveSkus=Object.entries(task.diagnosticDecisions||{}).filter(([,outcome])=>finalOutcomes.has(outcome)||['eligible','price_outside','transport_blocked'].includes(outcome)).map(([sku])=>sku);
    const ack=await bounded(chrome.tabs.sendMessage(batch.tabId,{type:'categoryScanStart',batchId:batch.id,attemptId:batch.attemptId,categoryUrl:targetPage,options:opts,observedSkus:task.observedSkus||[],skuOutcomes:task.diagnosticDecisions||{},settledPositiveSkus,knownLabelSkus:task.labelHitSkus||[],pendingSkus:pagePending,previousPageSkus:Array.isArray(task.lastPageDiscoveredSkus)?task.lastPageDiscoveredSkus:[],syntheticPage:task.syntheticPage===true,revisitPendingOnly:task.revisitingPendingPage===targetPage,recheckFromTop:!!task.pendingCount&&!task.pendingSkus?.length,pageNativeHidden,hud:hudSummary(batch)}));
    if(!ack?.ok)throw Error('扫描器未确认启动');
  }
  async function openCurrent(batch, create = false) {
    const task = currentStore(batch);
    if (!task) return;
    batch.watchdogSince=now();batch.recoveryAttempts=0;batch.noResponseCount=0;
    if (batch.tabId && !create) {
      try {
        const existing = await chrome.tabs.get(batch.tabId);
        if (pageMatches(existing?.url, task)) {
          await protectTab(batch.tabId);batch.attemptId = uuid();phase(batch,'recovering','正在恢复类目扫描');await save(batch);
          await enableFocusExperiment(batch);
          if(existing.status!=='loading'&&!existing.frozen&&!existing.discarded){
            try{await startScanner(batch,task)}
            catch{
              if(!existing.pendingUrl && await recoverCrashedTab(batch,task,existing,'继续任务时重建无响应标签页'))return;
              await waitStatus(batch,'页面读取器暂未响应，正在等待自动恢复。');
            }
          }
          return;
        }
      } catch { batch.tabId = null; }
      // Do not navigate away from a login/verification screen or another page
      // on behalf of the user. Resume only after the original page is ready.
      if(batch.tabId){batch.status='paused';batch.message=hasPagePrice(batch.options)?navigationMismatch(batch,task):'当前标签页已离开本批类目，请完成页面检查并返回原类目后继续';await save(batch);return;}
    }
    batch.attemptId = uuid();batch.watchdogSince=now();phase(batch,'waiting','等待类目页面加载');
    if (!batch.tabId || create) {
      const tab = await createTaskWindow(pageUrl(task));
      batch.tabId = tab.id;
      await protectTab(batch.tabId);
    } else await chrome.tabs.update(batch.tabId, { url: pageUrl(task) });
    await save(batch);
    await enableFocusExperiment(batch);
    await save(batch);
  }
  function normalizeSampleProduct(p, task) {
    const sku = String(p?.sku || "").trim();
    const link = scanner.canonicalProductLink(String(p?.link || ""));
    if (!/^\d+$/.test(sku) || !/^https:\/\//i.test(link) || !core.qualifiedProduct(p, task.options)) return null;
    if (!scanner.productAllowedForTaskQueue(p)) return null;
    return { ...p, sku, link };
  }
  async function startCategoryBatch(existingBatch, config) {
    if (existingBatch && ["running", "paused"].includes(existingBatch.status)) {
      throw Error("已有类目批次正在运行或暂停，请先停止");
    }
    const entries = Array.isArray(config.entries) ? config.entries : [];
    if (!entries.length || entries.length > 20) throw Error("请提供 1–20 个有效的 Ozon 类目链接");
    const options = core.validateOptions(config.options || {});
    const segments=core.priceSegments(options),planKey=core.segmentPlanKey(options);
    if(segments.length*entries.length>core.PRICE_SEGMENT_BATCH_LIMIT)throw Error(`整个批次最多 ${core.PRICE_SEGMENT_BATCH_LIMIT} 个价格段，请增大分段宽度或减少类目`);
    if (existingBatch) {
      const archived = await snapshotHistory();
      if (archived.length >= HISTORY_LIMIT && !config.confirmArchiveOverflow) {
        throw Error("类目历史已满，请先导出或入池，再明确确认轮换最旧批次");
      }
      archived.unshift(clone(existingBatch));
      await chrome.storage.local.set({ [HISTORY_KEY]: archived.slice(0, HISTORY_LIMIT) });
    }
    await scope.OzonWorkbenchCloud?.refreshCloudSkus?.(false)?.catch?.(() => null);
    const id = `category-${uuid()}`;
    const priorQualifiedSkuIds = capUniqueList(config.priorQualifiedSkuIds, CHECKPOINT_SKU_LIMIT);
    const stores = entries.map((entry, i) => {
      const url = core.normalizeUrl(entry.url);
      if (!url) throw Error("请提供 1–20 个有效的 Ozon 类目链接");
      const kind = sourceKind(url);
      const label = typeof entry.label === 'string' ? entry.label.trim().slice(0, 120) : '';
       const rawCp=entry.checkpoint||{};
       const cp=(rawCp.priceSegmentPlanKey||'')!==planKey?{}:rawCp;
      const schedule=core.normalizeSegmentSchedule(options,cp.priceSegmentRanges,cp.priceSegmentsCompleted||0);
      let selected=Number.isInteger(cp.priceSegmentIndex)&&schedule[cp.priceSegmentIndex]?.state==='pending'?cp.priceSegmentIndex:schedule.findIndex(s=>s.state==='pending');
      if(selected<0)selected=schedule.findIndex(s=>s.state==='deferred');
      if(selected<0&&schedule.length){selected=0;schedule[0].state='pending';}
      const s=schedule[selected];
      if(s&&s.state==='deferred')s.state='pending';
      const completed=schedule.filter(x=>x.state==='ended').length;
      const segmentOpts=s?{...options,...(s.currency==='RUB'?{pageMinRub:s.min,pageMaxRub:s.max}:{pageMinCny:s.min,pageMaxCny:s.max})}:options;
      const targetPageUrl = reconcileCheckpointPageUrl(s?.checkpointPage||cp.pageUrl, url, segmentOpts);
      const visitedPages = capUniqueList(cp.visitedPages, 200);
      const observedSkus = capUniqueList(cp.observedSkus, CHECKPOINT_SKU_LIMIT);
      const pendingByPage = normalizePendingByPage(cp.pendingByPage, observedSkus, segments.length?'':core.pricePageUrl(url,options));
      if(segments.length){const global=pagePriceRangeOf(options);for(const pUrl of Object.keys(pendingByPage)){
        const canon=core.exactPageUrl(pUrl),parts=canon?new URL(canon).searchParams.get('currency_price')?.split(';').map(Number):null;
        if(!canon||!core.samePage(canon,url)||!parts||parts.length!==2||parts[0]<global.min||parts[1]>global.max||parts[0]>parts[1])delete pendingByPage[pUrl];
      }}
      const pendingSkus = [...new Set(Object.values(pendingByPage).flatMap(entry => entry.skus || []))].slice(-5000);
       const hasCheckpoint = observedSkus.length > 0 || visitedPages.length > 0 || pendingSkus.length > 0 || completed>0 || targetPageUrl !== core.pricePageUrl(url, segmentOpts);
      return {
        sellerKey: core.keyFromUrl(url),
        url,
        pageUrl: targetPageUrl,
         ...(schedule.length?{priceSegments:schedule,priceSegmentPlanKey:planKey,priceSegmentIndex:selected,priceSegmentsCompleted:completed}:{}),
        ...(hasPagePrice(options) ? { pagePriceStatus: 'pending' } : {}),
        sourceKind: kind,
        ...(label ? { label, name: (kind === 'china' ? '中国专区 · ' : '普通类目 · ') + label } : {}),
        status: i === 0 ? "scanning" : "pending",
        observedCount: observedSkus.length,
        qualifiedCount: 0,
        pendingByPage,
        pendingSkus,
        pendingCount: pendingSkus.length,
        observedSkus,
        visitedPages,
        ...(hasCheckpoint ? { resumedFromCheckpoint: true, note: `已续接上轮进度（已检查 ${observedSkus.length} 个商品）` } : {})
      };
    });
    if(stores.reduce((n,t)=>n+(t.priceSegments?.length||0),0)>core.PRICE_SEGMENT_BATCH_LIMIT)throw Error(`分段断点合计超过 ${core.PRICE_SEGMENT_BATCH_LIMIT} 段`);
    const batch = {
      id,
      sourceMode: "category",
      status: "running",
      currentIndex: 0,
      tabId: null,
      attemptId: null,
      options,
      stores,
      results: {},
      ...(priorQualifiedSkuIds.length ? { priorQualifiedSkuIds } : {}),
      ...(config.taskProfileId ? { taskProfileId: config.taskProfileId } : {}),
      ...(config.taskProfileName ? { taskProfileName: config.taskProfileName } : {}),
      ...(config.continueMode ? { continueMode: config.continueMode } : {}),
      startedAt: now(),
      updatedAt: now(),
      message: config.startMessage || "类目扫描已开始",
      addedCount: 0,
      backgroundExperiment: config.backgroundExperiment === true,
      activityStatus: config.backgroundExperiment === true ? 'starting' : 'native-background-only',
      diagnosticEvents: []
    };
    diagnosticEvent(batch, 'start', config.continueMode || '');
    await openCurrent(batch, true);
    return batch;
  }
  async function handle(message, sender = {}) {
    const m = message || {};
    if (!String(m.type || "").startsWith("category")) return null;
    return queue(async () => {
      let batch = await read();
      switch (m.type) {
        case "categoryGet": {
          const batchView = batch ? clone(batch) : null;
          if (batchView) applyPerfOverlayTo(batchView, { clearOverlay: false, forceMilestone: false });
          return { ok: true, batch: batchView, history: (await snapshotHistory()).map(historySummary), tasks: (await readTasks()).map(taskProfileSummary), cloudSync: (await scope.OzonWorkbenchCloud?.status?.().catch(() => null)) || null };
        }
        case "categoryStart": {
          const parsed = core.parseUrls(m.urls, 20);
          const urls = Array.isArray(parsed) ? parsed : parsed.urls;
          if (!urls?.length||parsed.invalid?.length||parsed.overflowCount) throw Error("请提供 1–20 个有效的 Ozon 类目链接");
          const entries = urls.map(url => ({
            url,
            label: m.categoryLabels && Object.hasOwn(m.categoryLabels, url) && typeof m.categoryLabels[url] === 'string' ? m.categoryLabels[url].trim().slice(0, 120) : ''
          }));
          batch = await startCategoryBatch(batch, {
            entries,
            options: { targetCount: m.targetCount, minPrice: m.minPrice, maxPrice: m.maxPrice, minPriceRub: m.minPriceRub, maxPriceRub: m.maxPriceRub, pageMinRub: m.pageMinRub, pageMaxRub: m.pageMaxRub, pageMinCny: m.pageMinCny, pageMaxCny: m.pageMaxCny, fxRate: m.fxRate, perCategoryLimit: m.perCategoryLimit, priceSegmentWidth:m.priceSegmentWidth },
            confirmArchiveOverflow: m.confirmArchiveOverflow,
            backgroundExperiment: m.backgroundExperiment,
            taskProfileId: typeof m.taskProfileId === 'string' ? m.taskProfileId.trim() : '',
            taskProfileName: typeof m.taskProfileName === 'string' ? m.taskProfileName.trim().slice(0, 80) : ''
          });
          return { ok: true, batch: clone(batch), tasks: (await readTasks()).map(taskProfileSummary) };
        }
        case "categoryContinueNextRound": {
          const sourceId = m.batchId || batch?.id;
          const source = batch?.id === sourceId ? batch : (await snapshotHistory()).find(x => x.id === sourceId);
          if (!source) throw Error("找不到要续扫的类目批次");
          if (["running", "paused"].includes(source.status)) throw Error("请先停止或结束该批次，再续扫下一轮");
          const mode = m.mode === 'resume_all' ? 'resume_all' : 'remaining_only';
          const entries = selectContinuationEntries(source, mode);
          if (!entries.length) {
            throw Error(mode === 'remaining_only' ? "本批已无剩余未完成类目，可使用「继续扫下一轮」或重新新建扫描" : "本批所有类目均已扫描到底或已移出，没有可继续的类目");
          }
          const optSource = {
            ...(source.options || {}),
            ...(m.targetCount !== undefined ? { targetCount: m.targetCount } : {}),
            ...(m.minPrice !== undefined ? { minPrice: m.minPrice } : {}),
            ...(m.maxPrice !== undefined ? { maxPrice: m.maxPrice } : {}),
            ...(m.minPriceRub !== undefined ? { minPriceRub: m.minPriceRub } : {}),
            ...(m.maxPriceRub !== undefined ? { maxPriceRub: m.maxPriceRub } : {}),
            ...(m.pageMinRub !== undefined ? { pageMinRub: m.pageMinRub } : {}),
            ...(m.pageMaxRub !== undefined ? { pageMaxRub: m.pageMaxRub } : {}),
            ...(m.pageMinCny !== undefined ? { pageMinCny: m.pageMinCny } : {}),
            ...(m.pageMaxCny !== undefined ? { pageMaxCny: m.pageMaxCny } : {}),
            ...(m.fxRate !== undefined ? { fxRate: m.fxRate } : {}),
            ...(m.perCategoryLimit !== undefined ? { perCategoryLimit: m.perCategoryLimit } : {}),
            ...(m.priceSegmentWidth !== undefined ? {priceSegmentWidth:m.priceSegmentWidth}:{})
          };
          if(core.segmentPlanKey(optSource)!==core.segmentPlanKey(source.options||{}))throw Error('分段范围或宽度已改变，请新建任务以保护原分段进度');
          const priorQualifiedSkuIds = capUniqueList([...(source.priorQualifiedSkuIds || []), ...(source.qualifiedSkuIds || [])], CHECKPOINT_SKU_LIMIT);
          batch = await startCategoryBatch(batch, {
            entries,
            options: optSource,
            priorQualifiedSkuIds,
            confirmArchiveOverflow: m.confirmArchiveOverflow,
            backgroundExperiment: typeof m.backgroundExperiment === 'boolean' ? m.backgroundExperiment : source.backgroundExperiment,
            taskProfileId: source.taskProfileId || '',
            taskProfileName: source.taskProfileName || '',
            continueMode: mode,
            startMessage: mode === 'remaining_only' ? `已续接剩余 ${entries.length} 个类目开始新一轮扫描` : `已从上次进度续接 ${entries.length} 个类目开始下一轮扫描`
          });
          if (source.taskProfileId) {
            const tasks = await readTasks();
            const target = tasks.find(t => t.id === source.taskProfileId);
            if (target) {
              target.runCount = (Number(target.runCount) || 0) + 1;
              target.lastRunAt = now();
              target.lastBatchId = batch.id;
              await writeTasks(tasks);
            }
          }
          return { ok: true, batch: clone(batch), history: (await snapshotHistory()).map(historySummary), tasks: (await readTasks()).map(taskProfileSummary) };
        }
        case "categoryTaskProfileSave": {
          const name = String(m.name || '').trim().slice(0, 80);
          if (!name) throw Error("请输入任务名称");
          const parsed = core.parseUrls(m.urls, 20);
          const urls = Array.isArray(parsed) ? parsed : parsed.urls;
          if (!urls?.length || parsed.invalid?.length || parsed.overflowCount) throw Error("请提供 1–20 个有效的 Ozon 类目链接");
          const options = core.validateOptions({ targetCount: m.targetCount, minPrice: m.minPrice, maxPrice: m.maxPrice, minPriceRub: m.minPriceRub, maxPriceRub: m.maxPriceRub, pageMinRub: m.pageMinRub, pageMaxRub: m.pageMaxRub, pageMinCny: m.pageMinCny, pageMaxCny: m.pageMaxCny, fxRate: m.fxRate, perCategoryLimit: m.perCategoryLimit,priceSegmentWidth:m.priceSegmentWidth });
          const categoryLabels = {};
          for (const url of urls) {
            if (m.categoryLabels && Object.hasOwn(m.categoryLabels, url) && typeof m.categoryLabels[url] === 'string') {
              const lbl = m.categoryLabels[url].trim().slice(0, 120);
              if (lbl) categoryLabels[url] = lbl;
            }
          }
          const tasks = await readTasks();
          const taskId = String(m.taskId || '').trim();
          const existingIdx = taskId ? tasks.findIndex(t => t.id === taskId) : -1;
          const stamp = now();
          let profile;
          if (existingIdx >= 0) {
            profile = tasks[existingIdx];
            if(Object.keys(profile.checkpoints||{}).length&&core.segmentPlanKey(profile.options||{})!==core.segmentPlanKey(options))throw Error('已存在分段进度，请重置进度或另建常用任务再修改分段设置');
            profile.name = name;
            profile.urls = urls;
            profile.categoryLabels = categoryLabels;
            profile.options = options;
            profile.updatedAt = stamp;
            profile.configUpdatedAt = stamp;
            tasks.splice(existingIdx, 1);
            tasks.unshift(profile);
          } else {
            profile = {
              id: `task-${uuid()}`,
              name,
              urls,
              categoryLabels,
              options,
              checkpoints: {},
              priorQualifiedSkuIds: [],
              batchQualifiedCounts: {},
              batchStoreCounts: {},
              runCount: 0,
              totalQualifiedCount: 0,
              lastBatchId: null,
              createdAt: stamp,
              updatedAt: stamp,
              configUpdatedAt: stamp,
              resetAt: '',
              lastRunAt: null
            };
            tasks.unshift(profile);
          }
          const saved = await writeTasks(tasks);
          void scope.OzonWorkbenchCloud?.syncCategoryTasks?.(false)?.catch?.(() => null);
          return { ok: true, task: taskProfileSummary(profile), tasks: saved.map(taskProfileSummary), message: `已保存常用类目任务「${name}」` };
        }
        case "categoryTaskProfileDelete": {
          const id = String(m.taskId || '').trim();
          const tasks = await readTasks();
          const next = tasks.filter(t => t.id !== id);
          if (next.length === tasks.length) throw Error("找不到要删除的常用类目任务");
          await writeTasks(next);
          const deleted = await readDeletedTasks();
          deleted[id] = now();
          await writeDeletedTasks(deleted);
          void scope.OzonWorkbenchCloud?.syncCategoryTasks?.(false)?.catch?.(() => null);
          return { ok: true, tasks: next.map(taskProfileSummary), message: "已删除常用类目任务" };
        }
        case "categoryTaskProfileReset": {
          const id = String(m.taskId || '').trim();
          const tasks = await readTasks();
          const target = tasks.find(t => t.id === id);
          if (!target) throw Error("找不到要重置的常用类目任务");
          const resetStamp = now();
          target.checkpoints = {};
          target.priorQualifiedSkuIds = [];
          target.batchQualifiedCounts = {};
          target.batchStoreCounts = {};
          target.runCount = 0;
          target.totalQualifiedCount = 0;
          target.lastBatchId = null;
          target.lastRunAt = null;
          target.resetAt = resetStamp;
          target.updatedAt = resetStamp;
          await writeTasks(tasks);
          void scope.OzonWorkbenchCloud?.syncCategoryTasks?.(false)?.catch?.(() => null);
          return { ok: true, task: taskProfileSummary(target), tasks: tasks.map(taskProfileSummary), message: `已重置「${target.name}」的扫描进度，将从第 1 页重新扫描` };
        }
        case "categoryTaskProfileRun": {
          const id = String(m.taskId || '').trim();
          const tasks = await readTasks();
          const target = tasks.find(t => t.id === id);
          if (!target) throw Error("找不到要运行的常用类目任务");
          const mode = m.mode === 'fresh' ? 'fresh' : 'resume_all';
          const entries = [];
          for (const url of target.urls || []) {
            const key = core.keyFromUrl(url);
            const rawCp = mode === 'fresh' ? null : target.checkpoints?.[key];
            const cp = rawCp && (rawCp.priceSegmentPlanKey||'')===core.segmentPlanKey(target.options||{}) ? rawCp : null;
            if (mode !== 'fresh' && cp?.exhausted === true) continue;
            entries.push({ url, label: target.categoryLabels?.[url] || '', checkpoint: cp || null });
          }
          if (!entries.length) throw Error("该常用任务中的类目已全部扫描到底，可先「重置进度」后再重跑");
          const priorQualifiedSkuIds = mode === 'fresh' ? [] : capUniqueList(target.priorQualifiedSkuIds, CHECKPOINT_SKU_LIMIT);
          batch = await startCategoryBatch(batch, {
            entries,
            options: target.options || {},
            priorQualifiedSkuIds,
            confirmArchiveOverflow: m.confirmArchiveOverflow,
            backgroundExperiment: m.backgroundExperiment,
            taskProfileId: target.id,
            taskProfileName: target.name,
            continueMode: mode === 'fresh' ? '' : 'task_profile_resume',
            startMessage: `已按任务「${target.name}」进度启动扫描（${entries.length} 个类目）`
          });
          const refreshedTasks = await readTasks();
          const refreshedTarget = refreshedTasks.find(t => t.id === target.id);
          if (refreshedTarget) {
            refreshedTarget.runCount = (Number(refreshedTarget.runCount) || 0) + 1;
            refreshedTarget.lastRunAt = now();
            refreshedTarget.lastBatchId = batch.id;
            await writeTasks(refreshedTasks);
          }
          return { ok: true, batch: clone(batch), history: (await snapshotHistory()).map(historySummary), tasks: (await readTasks()).map(taskProfileSummary) };
        }
        case "categoryPause":
        case "categoryStop": {
          if (!batch) return { ok: true, batch: null };
          await retireOldTab(batch, { activateNew: false });
          await stopScanner(batch);
          const active = currentStore(batch);
          if (active) { delete active.syntheticPage; delete active.lastPageDiscoveredSkus; }
          if (active?.status === 'scanning') active.status = active.pendingCount || active.observedCount ? 'partial' : 'pending';
          batch.status = m.type === "categoryStop" ? "stopped" : "paused";
          batch.message = m.type === "categoryStop" ? "已停止" : "已暂停";
          applyPerfOverlayTo(batch, { clearOverlay: true, forceMilestone: true });
          diagnosticEvent(batch,m.type==='categoryStop'?'stop':'explicit_pause'); await save(batch); await notifyHud(batch); return { ok: true, batch: clone(batch), hud: hudSummary(batch) };
        }
        case "categorySkipCurrent": {
          if (!batch || !["running", "paused"].includes(batch.status)) throw Error("当前没有进行中或暂停的类目批次");
          if (m.batchId && batch.id !== m.batchId) throw Error("类目批次已变化");
          await stopScanner(batch);
          const current = currentStore(batch);
          if (current) { current.status = "skipped"; current.skipReason = "手动跳过"; delete current.waitSince; delete current.waitReason; }
          diagnosticEvent(batch, "skip_current", current?.sellerKey || "");
          const next = nextResumeIndex(batch);
          if (next < 0) {
            batch.status = "completed";
            batch.message = "本批已无待扫描类目";
            delete batch.resumeIndex;
            await save(batch);
            await notifyHud(batch);
            return { ok: true, batch: clone(batch), hud: hudSummary(batch) };
          }
          batch.status = "running";
          batch.message = "已跳过当前类目，切换到下一类目";
          await switchTask(batch, next, true);
          return { ok: true, batch: clone(batch), hud: hudSummary(batch) };
        }
        case 'categorySkipSegment': {
          if(!batch||!['running','paused'].includes(batch.status)||(m.batchId&&m.batchId!==batch.id))throw Error('当前没有可以跳过价格段的批次');
          if(sender?.tab?.id!=null&&sender.url!==chrome.runtime.getURL?.('category.html')&&sender.tab.id!==batch.tabId)throw Error('采集标签页已变化，请在当前价格段操作');
          const task=currentStore(batch),segment=activeSegment(task);
          if(m.sellerKey&&m.sellerKey!==task?.sellerKey)throw Error('当前扫描类目已变化，请刷新后操作');
          const net=networkSnapshot(batch.tabId);
          if(batch.diagnosticEvents?.at(-1)?.type==='manual_verification'||net.rateLimited||net.lastStatus===403||net.lastStatus===429)throw Error('当前页面需先人工确认站点状态或等待限流结束，暂不能切换价格段');
          if(!segment||segment.state!=='pending')throw Error('当前价格段不能跳过');
          await stopScanner(batch);
          segment.state='deferred';segment.checkpointPage=task.pageUrl;
          diagnosticEvent(batch,'price_segment_deferred',`${segment.min}–${segment.max} ${segment.currency}`);
          return await finishOrAdvancePriceSegments(batch,task);
        }
        case 'categoryResumeSegment': {
          if(!batch||!['paused','stopped'].includes(batch.status)||(m.batchId&&m.batchId!==batch.id))throw Error('请先暂停当前批次再选择待续扫价格段');
          if(qualifiedTotal(batch)>=batch.options.targetCount)throw Error('本批已达到目标，请使用下一轮续扫');
          if(batch.diagnosticEvents?.at(-1)?.type==='manual_verification')throw Error('请先人工完成当前站点验证并确认页面，再选择价格段');
          const index=m.taskIndex,segmentIndex=m.segmentIndex,task=Number.isInteger(index)?batch.stores[index]:null;
          const segment=task&&Number.isInteger(segmentIndex)?task.priceSegments?.[segmentIndex]:null;
          if(!task||task.removedFromQueue||task.status==='skipped'||!segment||segment.state!=='deferred')throw Error('该价格段不是可续扫的待续扫段');
          if(Number.isInteger(batch.options?.perCategoryLimit)&&task.qualifiedCount>=batch.options.perCategoryLimit)throw Error('该类目已达到本批采集上限');
          const previous=currentStore(batch);
          if(previous&&activeSegment(previous)?.state==='pending')activeSegment(previous).checkpointPage=previous.pageUrl;
          diagnosticEvent(batch,'price_segment_resume',`${segment.min}–${segment.max} ${segment.currency}`);
          delete batch.resumeIndex;
          if(index===batch.currentIndex)return moveToPriceSegment(batch,task,segmentIndex,'正在续扫所选价格段');
          if(previous?.status==='scanning')previous.status='partial';
          setSegmentDestination(task,segmentIndex);batch.status='running';
          await switchTask(batch,index,true);
          return {ok:true,batch:clone(batch),hud:hudSummary(batch)};
        }
        case "categoryOpenManager": {
          const managerUrl = scope.chrome?.runtime?.getURL?.("category.html");
          if (!managerUrl) return { ok: true };
          const tabs = (await scope.chrome?.tabs?.query?.({ url: managerUrl }).catch(() => [])) || [];
          const existing = tabs.find(t => t?.id);
          if (existing) {
            await scope.chrome.tabs.update(existing.id, { active: true }).catch(() => null);
            if (Number.isInteger(existing.windowId)) await scope.chrome.windows?.update?.(existing.windowId, { focused: true }).catch(() => null);
          } else {
            await scope.chrome?.tabs?.create?.({ url: managerUrl, active: true }).catch(() => null);
          }
          return { ok: true };
        }
        case "categoryResume":
          if (!batch || batch.status !== "paused") throw Error("没有可继续的暂停类目批次");
          await retireOldTab(batch, { activateNew: false });
          diagnosticEvent(batch,'resume');
          if (typeof m.backgroundExperiment==='boolean') batch.backgroundExperiment=m.backgroundExperiment;
          if (finishAtTarget(batch)) { await save(batch); await notifyHud(batch); return {ok:true,batch:clone(batch),hud:hudSummary(batch)}; }
          const resumeIndex=nextResumeIndex(batch);
          if (resumeIndex<0) {
            batch.status='completed'; batch.message='本批已无待扫描类目'; delete batch.resumeIndex;
            await save(batch); await notifyHud(batch); return {ok:true,batch:clone(batch),hud:hudSummary(batch)};
          }
          if (resumeIndex!==batch.currentIndex) batch.resumeIndex=resumeIndex;
          else if (!runnableTask(batch.stores[batch.resumeIndex])) delete batch.resumeIndex;
          const resumeTask=batch.stores[resumeIndex];
          if(activeSegment(resumeTask)&&activeSegment(resumeTask).state!=='pending'){
            const nextSegment=nextPriceSegment(resumeTask,true);
            if(nextSegment>=0){
              if(resumeIndex===batch.currentIndex){delete batch.resumeIndex;return moveToPriceSegment(batch,resumeTask,nextSegment,'正在续扫未完成价格段');}
              setSegmentDestination(resumeTask,nextSegment);
            }
          }
          if (Number.isInteger(batch.resumeIndex)) {
            batch.status = 'running';
            const previousTab = batch.tabId == null ? null : await chrome.tabs.get(batch.tabId).catch(()=>null);
            if (!previousTab) {
              if (batch.tabId != null) await releaseTab(batch.tabId);
              batch.currentIndex = batch.resumeIndex;
              delete batch.resumeIndex;
              const next = currentStore(batch);
              if (next.status === 'deferred') next.revisitCount = 1;
              next.status = 'scanning'; delete next.note; delete next.waitSince; delete next.waitReason;
              await openCurrent(batch,true);
            } else await switchTask(batch,batch.resumeIndex);
            return {ok:true,batch:clone(batch),hud:hudSummary(batch)};
          }
          if (currentStore(batch)) {const task=currentStore(batch);task.status = "scanning";delete task.note;delete task.waitSince;delete task.waitReason;delete task.syntheticPage;delete task.lastPageDiscoveredSkus;}
          batch.status = "running"; batch.message = "继续扫描"; await openCurrent(batch); return { ok: true, batch: clone(batch), hud: hudSummary(batch) };
        case "categoryTaskResume":
        case "categoryTaskSkip":
        case "categoryTaskRemove": {
          if (!batch || batch.id !== m.batchId) throw Error('类目批次已变化');
          if (!['paused','stopped'].includes(batch.status)) throw Error('仅可在已暂停或已停止的批次中操作类目卡片');
          const matches = batch.stores.map((task,index)=>({task,index})).filter(x=>x.task.sellerKey===m.sellerKey);
          if (matches.length !== 1) throw Error('未找到唯一的类目卡片');
          const {task,index} = matches[0];
          const active = currentStore(batch);
          if (active) { delete active.syntheticPage; delete active.lastPageDiscoveredSkus; }
          if (active?.status === 'scanning') active.status = active.pendingCount || active.observedCount ? 'partial' : 'pending';
          if (m.type === 'categoryTaskResume') {
            if (task.removedFromQueue || ['completed','skipped'].includes(task.status)) throw Error('已完成或已移出队列的类目不能继续');
            if (qualifiedTotal(batch) >= batch.options.targetCount) throw Error('本批目标已达到，不能继续类目');
            if (!runnableTask(task)) throw Error('该类目当前不能继续');
            if (typeof m.backgroundExperiment==='boolean') batch.backgroundExperiment=m.backgroundExperiment;
            delete batch.resumeIndex;
            if(activeSegment(task)&&activeSegment(task).state!=='pending'){
              const segmentIndex=nextPriceSegment(task,true);
              if(segmentIndex>=0){
                if(index===batch.currentIndex)return moveToPriceSegment(batch,task,segmentIndex,'正在续扫未完成价格段');
                setSegmentDestination(task,segmentIndex);
              }
            }
            if (task.status==='scanning' || task.status==='paused') task.status = task.pendingCount || task.observedCount ? 'partial' : 'pending';
            batch.status='running'; batch.message='继续所选类目';
            await switchTask(batch,index,true);
            return {ok:true,batch:clone(batch)};
          }
          await retireOldTab(batch, { activateNew: false });
          await stopScanner(batch);
          if (!runnableTask(task)) throw Error('该类目当前不能跳过或移出');
          task.status='skipped'; task.skipReason=m.type==='categoryTaskRemove'?'已移出本批':'手动跳过';
          if (m.type==='categoryTaskRemove') task.removedFromQueue=true;
          const next=nextResumeIndex(batch);
          if (next<0) {
            batch.status='completed'; batch.message='本批已无待扫描类目'; delete batch.resumeIndex;
          } else if (next!==batch.currentIndex) batch.resumeIndex=next;
          else delete batch.resumeIndex;
          if (batch.status !== 'completed') batch.message=m.type==='categoryTaskRemove'?'类目已移出本批':'已跳过此类目';
          await save(batch); return {ok:true,batch:clone(batch)};
        }
        case "categorySample": {
          const sampleStartedAt = perfNow();
          const task = assertActive(batch, m, sender);
          if (batch.status !== "running") throw Error("类目批次当前未运行");
          applyPerfOverlayTo(batch, { clearOverlay: true, forceMilestone: false });
          const currentPageMetrics = normalizedPageMetrics(m.currentPageMetrics, task, pageUrl(task));
          if (currentPageMetrics?.trigger === 'scanning') batch.currentPageMetrics = currentPageMetrics;
          if (Number.isInteger(batch.retiringTabId)) await retireOldTab(batch, { activateNew: true });
          const activeRange = pagePriceRangeOf(activeOptions(batch,task));
          if(activeRange){
            if(m.pagePriceConfirmed!==true)throw Error(activeRange.currency==='CNY'?'未确认 Ozon 页面人民币价格区间':'未确认 Ozon 页面卢布价格区间');
            if(task.pagePriceStatus!=='confirmed')diagnosticEvent(batch,'page_price_confirmed');
            task.pagePriceStatus='confirmed';
          }
          const effectiveHidden=await effectivePageHidden(batch,m.pageHidden);
          const beforeDiscovered=task.discoveredCount||0,beforeErpReady=task.erpReadyCount||0,beforeHits=task.labelHitCount||0;
          for (const [listField,countField] of [['discoverSkus','discoveredCount'],['erpReadySkus','erpReadyCount'],['labelHitSkus','labelHitCount']]) {
            const key=listField==='discoverSkus'?'discoveredSkus':listField;
            const set=new Set(task[key]||[]);
            for (const sku of Array.isArray(m[listField])?m[listField]:[]) if (/^\d+$/.test(String(sku))) set.add(String(sku));
            task[key]=[...set];task[countField]=set.size;
          }
          const observed = new Set(task.observedSkus || []),beforeObserved=observed.size;
          const knownLabels=new Set(task.labelHitSkus||[]),reportedPending=new Set(Array.isArray(m.pendingSkus)?m.pendingSkus.map(String):[]),reopened=new Set();
          for(const rawSku of Array.isArray(m.reopenedSkus)?m.reopenedSkus:[]){
            const sku=String(rawSku),prior=task.diagnosticDecisions?.[sku];
            if(/^\d{1,24}$/.test(sku)&&observed.has(sku)&&knownLabels.has(sku)&&reportedPending.has(sku)&&(!prior||['no_label','erp_pending','data_pending'].includes(prior))){observed.delete(sku);reopened.add(sku);}
          }
          for (const sku of m.observedSkus || []) if (/^\d+$/.test(String(sku))) observed.add(String(sku));
          task.observedSkus = [...observed]; task.observedCount = observed.size;
          if (!effectiveHidden || observed.size > beforeObserved) {delete task.waitSince;delete task.waitReason;}
          if (Array.isArray(m.pendingSkus)) {
            syncPendingByPage(task, pageUrl(task), m.pendingSkus);
          } else {
            syncPendingByPage(task, null, null);
            task.pendingCount = Math.max(allPendingSkus(task).length, Number(m.pendingCount) || 0);
          }
          batch.lastSampleAt = now();
          batch.lastProgressAt = batch.lastSampleAt;
          if (observed.size > beforeObserved || (task.discoveredCount || 0) > beforeDiscovered) {
            batch.lastNewSkuAt = batch.lastSampleAt;
            task.lastNewSkuAt = batch.lastSampleAt;
          }
          if (observed.size > beforeObserved) task.crashRecoveryCount = 0;
          batch.recoveryAttempts = 0; batch.noResponseCount = 0;
          task.activityStatus=batch.activityStatus||'native-background-only';
          phase(batch,effectiveHidden?'background':'foreground',effectiveHidden?'后台扫描类目商品（页面加载可能较慢）':'正在扫描类目商品');
          const skuList = (m.products || []).map(raw => raw?.sku);
          const idbStartedAt = perfNow();
          const pool = await scope.OzonProductPoolDB.lookup(skuList);
          const idbLookupMs = Math.max(0, perfNow() - idbStartedAt);
          const cloudStartedAt = perfNow();
          const cloudPool = await scope.OzonWorkbenchCloud?.lookupCloudSkus?.(skuList)?.catch?.(() => null);
          const cloudLookupMs = Math.max(0, perfNow() - cloudStartedAt);
          const qualifiedSeen = new Set(batch.qualifiedSkuIds || []);
          const priorSeen = new Set(batch.priorQualifiedSkuIds || []);
          const beforeQualified=qualifiedSeen.size;
          const decisions=task.diagnosticDecisions ||= {};
          const discovered=new Set(task.discoveredSkus||[]);
          if(m.skuDecisions && typeof m.skuDecisions==='object'&&!Array.isArray(m.skuDecisions)) {
            for(const [sku,outcome] of Object.entries(m.skuDecisions)) if(/^\d{1,24}$/.test(sku)&&discovered.has(sku)&&readerOutcomes.has(outcome)&&!finalOutcomes.has(decisions[sku])) {
              // A later incomplete rendering cannot erase a verified prior decision.
               if(outcome==='erp_pending'&&decisions[sku]&&decisions[sku]!=='erp_pending'&&!reopened.has(sku))continue;
              decisions[sku]=outcome;
            }
          }
          const batchRemaining = Math.max(0, batch.options.targetCount - qualifiedSeen.size);
          const taskAccepted = Object.keys(batch.results?.[task.sellerKey]?.products || {}).length;
          const perCatLimit = Number.isInteger(batch.options?.perCategoryLimit) ? batch.options.perCategoryLimit : null;
          const remaining = perCatLimit !== null ? Math.min(batchRemaining, Math.max(0, perCatLimit - taskAccepted)) : batchRemaining;
          const products = [];
          for (const raw of m.products || []) {
            const sku=String(raw?.sku||'').trim();
            if (products.length>=remaining) {if(/^\d{1,24}$/.test(sku)&&!finalOutcomes.has(decisions[sku]))decisions[sku]='target_limit';continue;}
            const product = normalizeSampleProduct(raw, batch);
            let reason='invalid_candidate';
            if(product){
              const sources=[];
              if(qualifiedSeen.has(product.sku))sources.push('batch');
              if(priorSeen.has(product.sku))sources.push('prior_round');
              if(pool.products?.[product.sku])sources.push('local_pool');
              if(cloudPool?.products?.[product.sku])sources.push('cloud_pool');
              if(Object.hasOwn(pool.history||{},product.sku))sources.push('local_history');
              if(Object.hasOwn(cloudPool?.history||{},product.sku))sources.push('cloud_history');
              if(qualifiedSeen.has(product.sku))reason=decisions[product.sku]==='accepted'||batch.results?.[task.sellerKey]?.products?.[product.sku]?'accepted':'batch_duplicate';
              else if(priorSeen.has(product.sku))reason='history_duplicate';
              else if(sources.includes('local_pool')||sources.includes('cloud_pool'))reason='pool_duplicate';
              else if(sources.includes('local_history')||sources.includes('cloud_history'))reason='history_duplicate';
              else {reason='accepted';qualifiedSeen.add(product.sku);products.push(product);}
              if(duplicateOutcomes.has(reason)){
                task.duplicateSources ||= {};
                task.duplicateSources[product.sku]=sources;
              }
            }
            if(/^\d{1,24}$/.test(sku)&&decisions[sku]!=='accepted')decisions[sku]=reason;
          }
          const title=typeof m.categoryName==='string'?m.categoryName.trim().slice(0,120):'';
          const kind=task.sourceKind||sourceKind(task.url), name=task.label||title||core.keyFromUrl(task.url);
          if(!task.label)task.name=(kind==='china'?'中国专区 · ':'普通类目 · ')+name;
          const output = batch.results[task.sellerKey] ||= { storeName: `类目 · ${kind==='china'?'中国专区 · ':''}${name}`, storeUrl: task.url, products: {}, batchCapture: { batchId: batch.id, skus: [] } };
          for (const p of products) if (!output.products[p.sku]) { output.products[p.sku] = p; output.batchCapture.skus.push(p.sku); }
          batch.qualifiedSkuIds = [...qualifiedSeen];
          task.qualifiedCount = Object.keys(output.products).length;
          if((task.discoveredCount||0)>beforeDiscovered){task.lastDiscoveryAt=batch.lastDiscoveryAt=now();batch.lastNewSkuAt=task.lastDiscoveryAt;task.lastNewSkuAt=task.lastDiscoveryAt;}
          if((task.erpReadyCount||0)>beforeErpReady){task.lastErpReadyAt=batch.lastErpReadyAt=now();task.zeroGainRecycleCount=0;}
          if((task.labelHitCount||0)>beforeHits)task.lastLabelHitAt=batch.lastLabelHitAt=now();
          if(qualifiedSeen.size>beforeQualified){task.lastAcceptedAt=now();batch.lastAcceptedAt=task.lastAcceptedAt;}
          task.diagnosticCounts=diagnosisCounts(task);
          syncIncompleteCandidates(task, m.incompleteCandidates, new Set(Object.keys(output.products)));
          if (m.timingDelta && typeof m.timingDelta === 'object') {
            task.timing = mergeTiming(task.timing, m.timingDelta);
            batch.timing = mergeTiming(batch.timing, m.timingDelta);
          }
          const net = networkSnapshot(batch.tabId);
          batch.networkStats = net;
          const tabEntry = Number.isInteger(batch.tabId) ? tabTraffic.get(batch.tabId) : null;
          if (tabEntry && tabEntry.http429 > (tabEntry.reported429 || 0)) {
            tabEntry.reported429 = tabEntry.http429;
            diagnosticEvent(batch, 'rate_limited_429', `Ozon 返回 429 限流（累计 ${tabEntry.http429} 次）`);
          }
          task.funnel=summarizeTaskFunnel(batch, task);
          batch.funnel=summarizeBatchFunnel(batch);
          batch.diagnosticBrowser=await browserSnapshot(batch,m.pageReportedHidden,m.pageFocused);
          task.observedSkus = [...new Set([...task.observedSkus, ...Object.keys(output.products)])];
          task.observedCount = task.observedSkus.length;
          if (Object.keys(output.products).length) syncPendingByPage(task, null, null);
          const stopBatch = finishAtTarget(batch);
          const hitPerCategoryLimit = !stopBatch && perCatLimit !== null && task.qualifiedCount >= perCatLimit;
          const batchPerf = clonePerf(batch.perf), taskPerf = clonePerf(task.perf);
          for (const p of [batchPerf, taskPerf]) {
            p.samples += 1;
            recordPerfMetric(p, 'idbLookup', idbLookupMs, 1);
            recordPerfMetric(p, 'cloudLookup', cloudLookupMs, 1);
            if (m.perfDelta && typeof m.perfDelta === 'object') {
              const pd = m.perfDelta;
              if (Number(pd.readCardsCount) > 0) recordPerfMetric(p, 'readCards', Number(pd.readCardsMs), Number(pd.readCardsCount), pd.readCardsMaxMs != null ? Number(pd.readCardsMaxMs) : null);
              if (Number(pd.pruneCount) > 0) recordPerfMetric(p, 'prune', Number(pd.pruneMs), Number(pd.pruneCount), pd.pruneMaxMs != null ? Number(pd.pruneMaxMs) : null);
              if (pd.prevSampleRttMs != null) recordPerfMetric(p, 'sampleRtt', Number(pd.prevSampleRttMs), 1);
            }
          }
          batch.perf = batchPerf;
          task.perf = taskPerf;
          const saveStartedAt = perfNow();
          if (stopBatch) {
            diagnosticEvent(batch,'target_reached');
            await stopScanner(batch);
            await save(batch);
          } else if (hitPerCategoryLimit) {
            task.status = "completed";
            task.perCategoryLimitReached = true;
            task.note = `已达单类目上限 ${perCatLimit} 件，自动切换下一类目`;
            delete task.waitSince; delete task.waitReason;
            diagnosticEvent(batch,'category_limit_reached',task.note);
            await stopScanner(batch);
            await advance(batch);
          } else {
            await save(batch);
          }
          const saveMs = Math.max(0, perfNow() - saveStartedAt);
          const sampleTotalMs = Math.max(0, perfNow() - sampleStartedAt);
          const measuredBytes = await measureBatchBytes(batch, stopBatch || hitPerCategoryLimit || batchPerf.samples === 1);
          pendingPerfOverlay = {
            batchId: batch.id,
            taskKey: task.sellerKey,
            saveMs,
            sampleTotalMs,
            batchBytes: measuredBytes,
            checkedAt: now(),
            forceMilestone: stopBatch || hitPerCategoryLimit,
          };
          const stop = stopBatch || hitPerCategoryLimit;
          const ackSkus=new Set([...Object.keys(m.skuDecisions||{}),...(Array.isArray(m.products)?m.products.map(p=>String(p?.sku||'')):[]),...(Array.isArray(m.pendingSkus)?m.pendingSkus:[]),...(Array.isArray(m.observedSkus)?m.observedSkus:[])]);
          const skuOutcomes=Object.fromEntries([...ackSkus].filter(s=>/^\d{1,24}$/.test(String(s))&&diagnosticOutcomes.has(decisions[s])).map(s=>[s,decisions[s]]));
          return { ok: true, stop, skuOutcomes, network: net, pageNativeHidden: batch.backgroundExperiment?await nativePageHidden(batch.tabId):false, hud: hudSummary(batch), ...(m.compactAck?{}:{batch:clone(batch)}) };
        }
        case "categoryWait": {
          const task = assertActive(batch,m,sender);
          if(batch.status!=='running') throw Error('类目批次当前未运行');
          if (m.timingDelta && typeof m.timingDelta === 'object') {
            task.timing = mergeTiming(task.timing, m.timingDelta);
            batch.timing = mergeTiming(batch.timing, m.timingDelta);
          }
          const waitNet = networkSnapshot(batch.tabId);
          batch.networkStats = waitNet;
          if(Number.isInteger(batch.retiringTabId)&&['catalog_loading','price_filter_loading'].includes(m.reason)){
            batch.retiringWaitCount=(Number(batch.retiringWaitCount)||0)+1;
            if(batch.retiringWaitCount>=2)await retireOldTab(batch,{activateNew:true});
          }
          const known = Object.hasOwn(waitLabels,m.reason);
          if(m.reason==='price_filter_loading'&&hasPagePrice(batch.options))task.pagePriceStatus='pending';
          if(batch.recentWaitReason!==m.reason)diagnosticEvent(batch,'explicit_wait',known?waitLabels[m.reason]:'等待页面状态');
          task.waitReason = m.reason;batch.recentWaitReason=known?m.reason:'unknown';
          batch.diagnosticBrowser=await browserSnapshot(batch,m.pageReportedHidden,m.pageFocused);
          phase(batch,'waiting',(known ? waitLabels[m.reason] : '正在等待类目页')+'，正在复查…');
          batch.lastProgressAt=now();batch.recoveryAttempts=0;batch.noResponseCount=0;
          if (await effectivePageHidden(batch,m.pageHidden) && known && !['list_ambiguous','price_filter_loading'].includes(m.reason)) {
            task.waitSince ??= Date.now();
            if (Date.now()-task.waitSince >= STALL_MS) {
              task.status = task.revisitCount ? 'partial' : 'deferred';
              task.note = waitLabels[m.reason];
              diagnosticEvent(batch,'stall_rotation',task.note);
              delete task.waitSince;
              await advance(batch);
              return {ok:true,stop:true};
            }
          } else delete task.waitSince;
          await save(batch);
          return {ok:true,network:waitNet,hud:hudSummary(batch)};
        }
        case "categoryPageDone": {
          const task = assertActive(batch, m, sender);
          if (batch.status !== "running") throw Error("类目批次当前未运行");
          applyPerfOverlayTo(batch, { clearOverlay: true, forceMilestone: true });
          const pageMetrics = normalizedPageMetrics(m.pageMetrics, task, pageUrl(task));
          if (pageMetrics && pageMetrics.trigger !== 'scanning') { batch.pageMetrics ||= []; batch.pageMetrics.push(pageMetrics); if (batch.pageMetrics.length > 100) batch.pageMetrics = batch.pageMetrics.slice(-100); }
          if (Array.isArray(m.pendingSkus)) syncPendingByPage(task, pageUrl(task), m.pendingSkus);
          const nextUrl = m.reason === "next_page_available" && m.nextUrl && core.paginationUrl?.(m.nextUrl, pageUrl(task));
          if (nextUrl && Number(new URL(nextUrl).searchParams.get('page'))===Number(new URL(pageUrl(task)).searchParams.get('page')||1)+1 && nextUrl!==pageUrl(task)&&!task.visitedPages.includes(nextUrl)) {
            const oldPageUrl=pageUrl(task);
            const preservedCount=Number(task.pendingByPage?.[oldPageUrl]?.skus?.length||0);
            const oldTab=batch.tabId==null?null:await chrome.tabs.get(batch.tabId).catch(()=>null);
            task.visitedPages.push(oldPageUrl); task.pageUrl = nextUrl;delete batch.currentPageMetrics;if(hasPagePrice(batch.options))task.pagePriceStatus='pending';delete task.revisitingPendingPage;delete task.lastRecycleErpReadyCount;task.zeroGainRecycleCount=0;task.syntheticPage=m.syntheticPagination===true;if(m.syntheticPagination===true){task.lastPageDiscoveredSkus=Array.isArray(m.pageDiscoveredSkus)?m.pageDiscoveredSkus.filter(s=>/^\d{1,24}$/.test(String(s))).slice(0,120):[];}else delete task.lastPageDiscoveredSkus;syncPendingByPage(task,null,null);task.crashRecoveryCount=0;task.memoryRecycleCount=0;batch.noResponseCount=0;delete task.waitSince;delete task.waitReason; if(preservedCount>0)diagnosticEvent(batch,'pending_preserved_on_paginate',`保留上一页 ${preservedCount} 件待复查 SKU`); phase(batch,'waiting',preservedCount>0?`已保留上一页 ${preservedCount} 件待复查 SKU，继续扫描下一页`:'继续扫描下一页'); await stopScanner(batch); diagnosticEvent(batch,'tab_recycled',m.pageMetrics?.trigger==='stable_bottom_next'?'页面底部持续无新增，探查下一页':m.pageMetrics?.trigger==='native_next'?'确认页底，跟随下一页':m.syntheticPagination===true?'无限流主动切下一页释放内存':'翻页重建标签页释放内存'); batch.attemptId=uuid();batch.watchdogSince=now();batch.recoveryAttempts=0;const fresh=await replaceTaskTab(batch,nextUrl,oldTab,{deferCloseOld:true});await enableFocusExperiment(batch);await save(batch);
            const liveTab=await chrome.tabs.get(fresh.id).catch(()=>null);
            if(liveTab?.status==='complete'&&pageMatches(liveTab.url,task)&&!liveTab.pendingUrl&&!liveTab.frozen&&!liveTab.discarded){
              try{await startScanner(batch,task);}catch{await waitStatus(batch,'新采集页等待读取器响应，正在自动检查。');}
            }
            return { ok: true, batch: clone(batch) };
          }
          if (m.reason === 'pending_revisit_done') {
            if(activeSegment(task)&&(!task.reachedCatalogEnd||task.revisitingPendingPage!==pageUrl(task)))throw Error('当前价格段尚未确认结束，不能完成回查');
            delete task.revisitingPendingPage;
            if(activeSegment(task))return completeCatalogEnd(batch,task);
            const nextRevisit = nextPendingRevisitPage(task);
            if (nextRevisit) return beginPendingPageRevisit(batch, task, nextRevisit);
            const unresolved = allPendingSkus(task);
            task.unresolvedErpSkus = unresolved;
            task.unresolvedErpCount = unresolved.length;
            task.pendingSkus = unresolved;
            task.pendingCount = unresolved.length;
            if (unresolved.length > 0) task.note = `有 ${unresolved.length} 件 ERP 未就绪（回查后仍未加载）`;
            else delete task.note;
            diagnosticEvent(batch, 'category_complete', unresolved.length ? `有 ${unresolved.length} 件 ERP 未就绪` : '');
            task.status = "completed"; task.exhausted = true; delete task.waitSince; delete task.waitReason;
            await advance(batch);
            return { ok: true, batch: clone(batch), hud: hudSummary(batch) };
          }
          if (m.reason === 'memory_recycle') {
            const currentErpReady = Number(task.erpReadyCount) || 0;
            const prevRecycleErpReady = Number(task.lastRecycleErpReadyCount);
            const erpGain = currentErpReady - prevRecycleErpReady;
            if (Number.isFinite(prevRecycleErpReady) && prevRecycleErpReady > 0 && erpGain < MEMORY_RECYCLE_MIN_GAIN) {
              const split=await splitMemoryLimitedSegment(batch,task);if(split)return split;
              task.zeroGainRecycleCount = (Number(task.zeroGainRecycleCount) || 0) + 1;
              await stopScanner(batch);
              delete task.waitSince; delete task.waitReason; delete task.syntheticPage;
              task.status = 'partial'; batch.status = 'paused';
              task.note = erpGain <= 0
                ? `同页内存重建后无新增 ERP 就绪商品（已就绪 ${currentErpReady} 件），单页无限流已达内存上限，已保留进度`
                : `同页内存重建后仅新增 ${erpGain} 件 ERP 就绪商品（不足 ${MEMORY_RECYCLE_MIN_GAIN} 件，已就绪 ${currentErpReady} 件），单页无限流已达内存上限，已保留进度`;
              batch.message = `${task.note}；建议添加价格区间缩小单页商品量，或跳过此类目。`;
              diagnosticEvent(batch, erpGain <= 0 ? 'memory_recycle_no_progress' : 'memory_recycle_low_progress', task.note);
              await save(batch);
              await notifyHud(batch);
              return { ok: true, batch: clone(batch), hud: hudSummary(batch) };
            }
            if ((Number(task.memoryRecycleCount) || 0) >= MEMORY_RECYCLE_LIMIT) {
              const split=await splitMemoryLimitedSegment(batch,task);if(split)return split;
              await stopScanner(batch);
              delete task.waitSince; delete task.waitReason;
              task.status = 'partial'; batch.status = 'paused';
              task.note = '单页内存保护自动重建已达上限，已保留进度';
              batch.message = `${task.note}，可关闭旧页面后点继续。`;
              diagnosticEvent(batch, 'memory_recycle_limit', task.note);
              await save(batch);
              await notifyHud(batch);
              return { ok: true, batch: clone(batch), hud: hudSummary(batch) };
            }
            const oldTab = batch.tabId == null ? null : await chrome.tabs.get(batch.tabId).catch(() => null);
            task.lastRecycleErpReadyCount = currentErpReady;
            task.memoryRecycleCount = (Number(task.memoryRecycleCount) || 0) + 1;
            task.crashRecoveryCount = 0; batch.noResponseCount = 0;
            delete task.waitSince; delete task.waitReason;
            phase(batch, 'recovering', `单页达到内存保护阈值，正在重建干净标签页继续扫（${task.memoryRecycleCount}/${MEMORY_RECYCLE_LIMIT}）`);
            await stopScanner(batch);
            diagnosticEvent(batch, 'memory_recycle', `重建干净标签页释内存 (${task.memoryRecycleCount}/${MEMORY_RECYCLE_LIMIT})`);
            batch.attemptId = uuid(); batch.watchdogSince = now(); batch.recoveryAttempts = 0;
            const fresh = await replaceTaskTab(batch, pageUrl(task), oldTab);
            await enableFocusExperiment(batch); await save(batch);
            const liveTab = await chrome.tabs.get(fresh.id).catch(() => null);
            if (liveTab?.status === 'complete' && pageMatches(liveTab.url, task) && !liveTab.pendingUrl && !liveTab.frozen && !liveTab.discarded) {
              try { await startScanner(batch, task); } catch { await waitStatus(batch, '新采集页等待读取器响应，正在自动检查。'); }
            }
            return { ok: true, batch: clone(batch) };
          }
          const effectivelyHidden=batch.backgroundExperiment && (m.pageHidden===true || await nativePageHidden(batch.tabId));
          if (m.complete === true && m.reason === "visible_catalog_end" && effectivelyHidden) {
            await waitStatus(batch,'后台页面报告列表结束，但标签页或窗口仍未获得原生焦点；保留进度并等待可见确认。');
            return {ok:true,batch:clone(batch)};
          }
          if (m.complete === true && m.reason === "visible_catalog_end" && !effectivelyHidden) {
            return completeCatalogEnd(batch, task);
          } else { await retireOldTab(batch, { activateNew: true }); await stopScanner(batch);delete task.waitSince;delete task.waitReason;task.status = "partial";batch.status = "paused";const verificationWhy={http_denied:'检测到站点访问受限（HTTP 状态提示），需人工检查',access_restricted:'检测到站点访问受限，需人工检查',security_prompt:'检测到站点安全验证，需人工完成',login_required:'页面要求登录，请在采集页人工处理'};
            const activeRange=pagePriceRangeOf(activeOptions(batch,task));
            const expectedCurrency=activeRange?.currency==='CNY'?'人民币（¥）':'卢布（₽）';
            if(activeRange&&['price_filter_unconfirmed','price_currency_mismatch','next_page_available'].includes(m.reason))task.pagePriceStatus='unconfirmed';
            const why=(m.reason==='manual-verification'&&Object.hasOwn(verificationWhy,m.verificationDetail)?verificationWhy[m.verificationDetail]:null)||{"manual-verification":"需人工完成站点验证或登录","catalog_list_unavailable":"商品列表未加载，点继续重试","scan_bound_reached":"达到单页扫描上限（非完成）","pending_cards":"仍有商品字段待复查","erp_not_loading":"毛子 ERP 持续未加载出卡片（可能限流或未登录）","reader_error":"页面读取失败","sample_not_persisted":"未确认数据已保存","price_filter_unconfirmed":`未确认 Ozon 页面${expectedCurrency}价格区间，未读取本页商品`,"price_currency_mismatch":`当前 Ozon 页面货币不是${expectedCurrency}，与「价格筛选区间」不匹配；请切换 Ozon 网页货币，或修改/清空上方「价格筛选区间」后用绿色「下一轮续扫」继续`,"next_page_available":"下一页未保留已确认的类目和价格条件","catalog_boundary_unconfirmed":"重复商品边界未确认，已保留当前页；检查后可继续此页"}[m.reason]||"未确认扫描完成";task.note=why;batch.message=why+"，已暂停，检查页面后可继续。";diagnosticEvent(batch,m.reason==='manual-verification'?'manual_verification':m.reason==='erp_not_loading'?'erp_not_loading':m.reason==='reader_error'?'reader_failure':'scan_paused',why); }
          await save(batch); await notifyHud(batch); return { ok: true, batch: clone(batch), hud: hudSummary(batch) };
        }
        case "categoryAddPool": {
          const selectedId = m.batchId || batch?.id;
          const source = batch?.id === selectedId ? batch : (await snapshotHistory()).find(x => x.id === selectedId);
          if (!source) throw Error("找不到要加入商品池的类目批次");
          if (typeof scope.addCapturedBatchToPool !== "function") throw Error("商品池安全写入接口不可用");
          const result = await scope.addCapturedBatchToPool(source, source.results);
          source.addedCount = result.added;
          if (source === batch) await save(batch);
          else { const archived = await snapshotHistory(); const index = archived.findIndex(x => x.id === source.id); if (index >= 0) { archived[index] = source; await chrome.storage.local.set({ [HISTORY_KEY]: archived }); } }
          return { ok: true, added: result.added, duplicates: result.duplicates, historySkipped: result.historySkipped, riskSkipped: result.riskSkipped, batch: clone(batch) };
        }
        case "categoryExport": {
          const id=m.batchId||batch?.id,source=batch?.id===id?batch:(await snapshotHistory()).find(x=>x.id===id);
          if(!source)throw Error('找不到类目批次');return {ok:true,csv:scanner.buildManualSourcingCsv({batch:source,stores:source.results||{}})};
        }
        case "categoryDiagnostic": {
          const id=m.batchId||batch?.id,rawSource=batch?.id===id?batch:(await snapshotHistory()).find(x=>x.id===id);
          if(!rawSource)throw Error('找不到类目批次');
          const source = pendingPerfOverlay?.batchId === rawSource.id ? (() => { const view = clone(rawSource); applyPerfOverlayTo(view, { clearOverlay: false, forceMilestone: false }); return view; })() : rawSource;
          const tasks=(source.stores||[]).map(t=>{
            const counts=diagnosisCounts(t),examples={};
            for(const [sku,outcome] of Object.entries(t.diagnosticDecisions||{}))if(/^\d{1,24}$/.test(sku)&&diagnosticOutcomes.has(outcome)){const list=examples[outcome]||=[];if(list.length<5)list.push(sku);}
            const pendingByPageSummary = Object.fromEntries(Object.entries(t.pendingByPage || {}).map(([pUrl, entry]) => [pUrl, { count: Array.isArray(entry?.skus) ? entry.skus.length : 0, revisitAttempts: Number(entry?.revisitAttempts) || 0 }]));
            const unresolvedList = Array.isArray(t.unresolvedErpSkus) ? t.unresolvedErpSkus.slice(0, 50) : allPendingSkus(t).slice(0, 50);
            const diagnosticDecisions=Object.fromEntries(Object.entries(t.diagnosticDecisions||{}).filter(([sku,outcome])=>/^\d{1,24}$/.test(sku)&&diagnosticOutcomes.has(outcome)));
            for(const rawSku of [...(t.observedSkus||[]),...(t.discoveredSkus||[]),...allPendingSkus(t)]){
              const sku=String(rawSku);
              if(/^\d{1,24}$/.test(sku)&&!Object.hasOwn(diagnosticDecisions,sku))diagnosticDecisions[sku]='unknown';
            }
             return {key:t.sellerKey,status:t.status,pagePriceStatus:t.pagePriceStatus||null,removedFromQueue:t.removedFromQueue===true,counts,funnel:summarizeTaskFunnel(source,t),priceSegments:segmentSummary(t),duplicateSources:duplicateSources(t),timing:t.timing||{pageLoadingMs:0,labelWaitMs:0,activeReadMs:0},perf:summarizePerf(t.perf),incompleteCandidateCount:(t.incompleteCandidates||[]).length,incompleteCandidates:(t.incompleteCandidates||[]).slice(0,200),examples,diagnosticDecisions,diagnosticDecisionsLimit:null,observedCount:t.observedCount||0,discoveredCount:t.discoveredCount??null,erpReadyCount:t.erpReadyCount??null,labelHitCount:t.labelHitCount??null,pendingCount:t.pendingCount||0,unresolvedErpCount:Number(t.unresolvedErpCount??t.pendingCount??0),unresolvedErpSkus:unresolvedList,pendingByPage:pendingByPageSummary,qualifiedCount:t.qualifiedCount||0,waitReason:waitLabels[t.waitReason]||null,lastDiscoveryAt:t.lastDiscoveryAt||null,lastErpReadyAt:t.lastErpReadyAt||null,lastLabelHitAt:t.lastLabelHitAt||null,lastAcceptedAt:t.lastAcceptedAt||null,unknownDiscoveredCount:counts.unknown||0};
          });
          const browser=rawSource===batch&&rawSource.status==='running'?await browserSnapshot(rawSource):rawSource.diagnosticBrowser||null;
          const totals={};for(const task of tasks)for(const [key,count] of Object.entries(task.counts))totals[key]=(totals[key]||0)+count;
          const batchFunnel=summarizeBatchFunnel(source);
          return {ok:true,diagnostic:{schemaVersion:1,version:'1.90',extensionVersion:chrome.runtime?.getManifest?.().version||'0.7.8',generatedAt:now(),batchId:source.id,funnel:batchFunnel,timing:source.timing||{pageLoadingMs:0,labelWaitMs:0,activeReadMs:0},perf:summarizePerf(source.perf),network:rawSource===batch?networkSnapshot(rawSource.tabId):(rawSource.networkStats||null),currentPageMetrics:source.currentPageMetrics?{at:source.currentPageMetrics.at||null,taskKey:String(source.currentPageMetrics.taskKey||''),pageUrl:String(source.currentPageMetrics.pageUrl||''),trigger:'scanning',newSkus:Number.isSafeInteger(source.currentPageMetrics.newSkus)?source.currentPageMetrics.newSkus:null,repeatSkus:Number.isSafeInteger(source.currentPageMetrics.repeatSkus)?source.currentPageMetrics.repeatSkus:null,discoveredSkus:Number.isSafeInteger(source.currentPageMetrics.discoveredSkus)?source.currentPageMetrics.discoveredSkus:null,newChecked:Number.isSafeInteger(source.currentPageMetrics.newChecked)?source.currentPageMetrics.newChecked:null,pendingSkus:Number.isSafeInteger(source.currentPageMetrics.pendingSkus)?source.currentPageMetrics.pendingSkus:null,scrolls:Number.isSafeInteger(source.currentPageMetrics.scrolls)?source.currentPageMetrics.scrolls:null,heapUsedMb:Number.isFinite(source.currentPageMetrics.heapUsedMb)?source.currentPageMetrics.heapUsedMb:null,heapLimitMb:Number.isFinite(source.currentPageMetrics.heapLimitMb)?source.currentPageMetrics.heapLimitMb:null,elapsedMs:Number.isSafeInteger(source.currentPageMetrics.elapsedMs)?source.currentPageMetrics.elapsedMs:null}:null,pageMetrics:(Array.isArray(source.pageMetrics)?source.pageMetrics.slice(-100).map(x=>({at:x.at||null,taskKey:String(x.taskKey||''),pageUrl:String(x.pageUrl||''),trigger:['native_next','stable_bottom_next','memory_pressure','repeat_boundary','catalog_end','unconfirmed_boundary','scanning'].includes(x.trigger)?x.trigger:'unknown',newSkus:Number.isSafeInteger(x.newSkus)?x.newSkus:null,repeatSkus:Number.isSafeInteger(x.repeatSkus)?x.repeatSkus:null,discoveredSkus:Number.isSafeInteger(x.discoveredSkus)?x.discoveredSkus:null,newChecked:Number.isSafeInteger(x.newChecked)?x.newChecked:null,pendingSkus:Number.isSafeInteger(x.pendingSkus)?x.pendingSkus:null,scrolls:Number.isSafeInteger(x.scrolls)?x.scrolls:null,heapUsedMb:Number.isFinite(x.heapUsedMb)?x.heapUsedMb:null,heapLimitMb:Number.isFinite(x.heapLimitMb)?x.heapLimitMb:null,elapsedMs:Number.isSafeInteger(x.elapsedMs)?x.elapsedMs:null})):[]),pageMetricSummary:(()=>{const p=Array.isArray(source.pageMetrics)?source.pageMetrics.slice(-100):[];return {pages:p.length,newSkus:p.reduce((n,x)=>n+(Number(x.newSkus)||0),0),repeatSkus:p.reduce((n,x)=>n+(Number(x.repeatSkus)||0),0),recycles:p.filter(x=>x.trigger==='memory_pressure').length}})(),status:source.status,currentIndex:source.currentIndex,noNewSkuMinutes:computeNoNewSkuMinutes(source,currentStore(source)),unresolvedErpCount:batchUnresolvedErpCount(source),options:{targetCount:source.options?.targetCount,priceSegmentWidth:source.options?.priceSegmentWidth||null,minPrice:source.options?.minPrice,maxPrice:source.options?.maxPrice,...(source.options?.minPriceRub!=null||source.options?.maxPriceRub!=null?{minPriceRub:source.options?.minPriceRub??null,maxPriceRub:source.options?.maxPriceRub??null}:{}),...(pagePriceRangeOf(source.options)||{})},experimentEnabled:source.backgroundExperiment===true,activityStatus:source.activityStatus||null,pageMode:source.pageMode||null,recentWaitReason:source.recentWaitReason||null,counters:{storeCount:tasks.length,observedCount:tasks.reduce((n,t)=>n+t.observedCount,0),discoveredCount:tasks.reduce((n,t)=>n+(t.discoveredCount||0),0),erpReadyCount:tasks.reduce((n,t)=>n+(t.erpReadyCount||0),0),labelHitCount:tasks.reduce((n,t)=>n+(t.labelHitCount||0),0),acceptedCount:(source.qualifiedSkuIds||[]).length,unresolvedErpCount:batchUnresolvedErpCount(source),unknownLegacyCount:totals.unknown||0,decisions:totals},lastProgressAt:source.lastProgressAt||null,lastNewSkuAt:source.lastNewSkuAt||null,lastDiscoveryAt:source.lastDiscoveryAt||null,lastErpReadyAt:source.lastErpReadyAt||null,lastLabelHitAt:source.lastLabelHitAt||null,lastAcceptedAt:source.lastAcceptedAt||null,tasks,browser,events:(source.diagnosticEvents||[]).slice(-120)}};
        }
        case "categoryDeleteBatch": {
          const id=String(m.batchId||"");
          if(!id)throw Error("请选择要删除的类目历史批次");
          if(batch?.id===id){
            if(["running","paused"].includes(batch.status))throw Error("运行中或暂停中的类目批次不能删除，请先结束任务");
            if(!finished(batch))throw Error("只能删除已结束的类目批次");
            await retireOldTab(batch, { activateNew: false });await stopScanner(batch);await chrome.storage.local.remove(KEY);batch=null;
          }else{
            const archived=await snapshotHistory(),target=archived.find(x=>x.id===id);
            if(!target)throw Error("找不到要删除的类目历史批次");
            if(["running","paused"].includes(target.status))throw Error("运行中或暂停中的类目批次不能删除");
            if(!finished(target))throw Error("只能删除已结束的类目批次");
            await chrome.storage.local.set({[HISTORY_KEY]:archived.filter(x=>x.id!==id)});
          }
          return {ok:true,batch:clone(batch),history:(await snapshotHistory()).map(historySummary),deletedCount:1,message:"已删除所选本机类目批次；商品池、SKU 历史和工作台云端数据未改动。"};
        }
        case "categoryCleanupEmpty": {
          const archived=await snapshotHistory(),kept=archived.filter(x=>!emptyFinished(x));
          const deletedHistory=archived.length-kept.length;
          if(deletedHistory!==0)await chrome.storage.local.set({[HISTORY_KEY]:kept});
          let deletedCurrent=0;
          if(emptyFinished(batch)){await retireOldTab(batch, { activateNew: false });await stopScanner(batch);await chrome.storage.local.remove(KEY);batch=null;deletedCurrent=1;}
          const deletedCount=deletedHistory+deletedCurrent;
          return {ok:true,batch:clone(batch),history:kept.map(historySummary),deletedCount,message:deletedCount?`已清理 ${deletedCount} 个已结束的 0 候选批次；商品池、SKU 历史和工作台云端数据未改动。`:"没有可清理的已结束 0 候选批次。"};
        }
        default: return null;
      }
    });
  }
  async function onUpdated(tabId, info, tab) {
    return queue(async () => {
      const batch = await read();
      if (!batch || batch.tabId !== tabId) return;
      if (info?.url) await releaseFocusExperiment(tabId);
      if (batch.status !== "running") return;
      if (info?.status !== "complete") return;
      const task = currentStore(batch);
      if (task?.syntheticPage === true && core.samePage(tab?.url || "", task.url)) {
        const actualUrl = core.exactPageUrl(tab?.url || ""), expectedUrl = pageUrl(task);
        if (actualUrl && expectedUrl) {
          const actualPage = Number(new URL(actualUrl).searchParams.get('page') || 1);
          const expectedPage = Number(new URL(expectedUrl).searchParams.get('page') || 1);
             if (actualPage < expectedPage && (!activeSegment(task)||inSegmentPage(actualUrl,task))) {
            diagnosticEvent(batch, 'synthetic_page_end', `page=${expectedPage} 已回退至 page=${actualPage}，判定类目到底`);
               await completeCatalogEnd(batch, task, true);
            return;
          }
        }
      }
      if (!task || !pageMatches(tab?.url || "", task)) { await retireOldTab(batch, { activateNew: true }); diagnosticEvent(batch,'tab_left_task');batch.status = "paused"; batch.message = navigationMismatch(batch,task); await stopScanner(batch); await save(batch); return; }
      try {
        await protectTab(tabId);
        await enableFocusExperiment(batch);
        await startScanner(batch,task);
      } catch { await waitStatus(batch,'页面读取器暂未响应，正在等待自动恢复。'); }
    });
  }
  async function onRemoved(tabId) {
    tabTraffic.delete(tabId);
    for (const [reqId, item] of inflightRequests) if (item.tabId === tabId) inflightRequests.delete(reqId);
    return queue(async () => { const batch = await read(); if (!batch) return; if (batch.retiringTabId === tabId) { await releaseFocusExperiment(tabId); await releaseTab(tabId); delete batch.retiringTabId; delete batch.retiringTabWasActive; delete batch.retiringWaitCount; await save(batch); return; } if (batch.tabId !== tabId) return; await releaseFocusExperiment(tabId);await releaseTab(tabId);if(batch.status !== "running")return;diagnosticEvent(batch,'tab_closed');batch.status = "paused"; batch.tabId = null; batch.message = "类目任务标签页已关闭，已暂停"; await save(batch); });
  }
  chrome.debugger?.onDetach?.addListener?.((source) => {
    if (source?.tabId !== experimentDebuggerTabId) return;
    experimentDebuggerTabId=null;
    void queue(async()=>{const batch=await read();if(!batch||batch.tabId!==source.tabId)return;diagnosticEvent(batch,'detach','焦点模拟已分离');batch.activityStatus='focus-emulation-detached';batch.backgroundExperiment=false;if(batch.status==='running'){await stopScanner(batch);batch.status='paused';batch.message='实验性焦点模拟已被分离，进度已保存并暂停';}await save(batch);});
  });
  async function onRestart() {
    return queue(async () => { const batch = await read(); if (!batch || batch.status !== "running") return; diagnosticEvent(batch,'browser_restart');batch.status = "paused"; batch.message = "浏览器重启后任务已暂停，请人工检查后继续"; await save(batch); });
  }
  async function onAlarm(alarm) {
    if(alarm?.name!==ALARM)return;
    await queue(async()=>{
      const b=await read();if(b?.status!=='running')return;
      const task=currentStore(b);let tab;
      try{tab=await chrome.tabs.get(b.tabId)}catch{await releaseTab(b.tabId);diagnosticEvent(b,'tab_closed');b.tabId=null;b.status='paused';b.message='类目任务标签页已关闭，已暂停';await save(b);return}
      if(!task||(!pageMatches(tab.url,task)&&!(tab.status==='loading'&&pageMatches(tab.pendingUrl,task)))){diagnosticEvent(b,'tab_left_task',tab.discarded?'原任务标签已丢弃':tab.frozen?'原任务标签已冻结':'无法核对任务地址');b.status='paused';b.message=navigationMismatch(b,task);await stopScanner(b);await save(b);return}
      // Browser lifecycle restrictions are not site verification. Do not reload,
      // activate, or change tabs to bypass browser/site restrictions.
      b.diagnosticBrowser=await browserSnapshot(b);
      if(tab.frozen||tab.discarded||tab.status==='loading'){if(tab.frozen||tab.discarded)diagnosticEvent(b,tab.discarded?'tab_discarded':'watchdog_frozen',tab.status||'');await save(b);await waitStatus(b,tab.frozen||tab.discarded?'浏览器暂缓后台页面执行，已保留进度，页面可用后自动检查。':'等待类目页面加载');return}
      const since=Math.max(Date.parse(b.lastProgressAt)||0,Date.parse(b.watchdogSince)||0);
      if(since&&Date.now()-since<STALE_MS){await save(b);return;}
      await protectTab(b.tabId);
      let ack;
      try{ack=await bounded(chrome.tabs.sendMessage(b.tabId,{type:'categoryScanTick',batchId:b.id,attemptId:b.attemptId,pageNativeHidden:b.backgroundExperiment?await nativePageHidden(b.tabId):false}))}catch{ack={missing:true}}
      if(ack===null){
        b.noResponseCount=(Number(b.noResponseCount)||0)+1;
        if(b.diagnosticEvents?.at(-1)?.type!=='watchdog_no_response')diagnosticEvent(b,'watchdog_no_response');
        if(b.noResponseCount>=RECOVERY_LIMIT){
          if(await recoverCrashedTab(b,task,tab,'后台持续无响应自动重建'))return;
        }
        await save(b);await waitStatus(b,'后台页面暂未响应，已保留进度并等待恢复。');return;
      }
      b.noResponseCount=0;
      if(ack?.ok&&ack.running===true){b.diagnosticBrowser=await browserSnapshot(b,ack.pageReportedHidden,ack.pageFocused);await save(b);await waitStatus(b,ack.pageHidden?'后台页面加载较慢，正在等待并检查采集进度。':'等待采集页面上报进度。');return}
      if((Number(b.recoveryAttempts)||0)>=RECOVERY_LIMIT){if(b.diagnosticEvents?.at(-1)?.type!=='watchdog_reader_unavailable')diagnosticEvent(b,'watchdog_reader_unavailable');await save(b);await waitStatus(b,'页面读取器暂未恢复，已保留进度；请检查采集页面。');return}
      delete task.waitSince;
      b.recoveryAttempts=(Number(b.recoveryAttempts)||0)+1;b.attemptId=uuid();b.watchdogSince=now();diagnosticEvent(b,'watchdog_recover',`尝试 ${b.recoveryAttempts}`);phase(b,'recovering','正在从已保存进度恢复同一类目页面。');await save(b);
      try{await startScanner(b,task)}
      catch{
        if((Number(b.recoveryAttempts)||0)>=RECOVERY_LIMIT && await recoverCrashedTab(b,task,tab,'注入失败自动重建'))return;
        await waitStatus(b,'页面读取器暂未响应，正在等待自动恢复。');
      }
    });
  }
  scope.OzonCategoryBackground = Object.freeze({ handle, onUpdated, onRemoved, onAlarm, onRestart, snapshot, snapshotHistory, exportTasksState, applyMergedTasksState });
})(globalThis);
