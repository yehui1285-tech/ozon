const core = globalThis.OzonProductPoolCore;
const $ = id => document.getElementById(id);
let pool = core.emptyPool();
let offset = 0;
const pageSize = 50;
let pageInfo = { items: [], total: 0, scopeTotal: 0, matched: 0, newCount: 0, historyCount: 0, offset: 0, limit: pageSize, batches: [], statusCounts: null };
let appliedQuery = core.normalizePageQuery();
let searchTimer;
let searchPending = false;
let exportBusy = false;
const drafts = new Map();
const saving = new Set();
const saveErrors = new Map();
const selected = new Set();
const selectionExpected = new Map();
let batchBusy = false;
let historyBusy = false;
let refreshBusy = false;
let quickStatusBusy = false;
let scopeCompletedOpen = false;
let scopeQuery = "";
let copiedSku = "";
let copyTimer = null;
const poolWriteOrLoadBusy = () => batchBusy || historyBusy || refreshBusy || quickStatusBusy || exportBusy || saving.size > 0;
const poolOperationBusy = () => searchPending || poolWriteOrLoadBusy();
function toggleSelected(item, checked) { if (checked) { selected.add(item.sku); if (!selectionExpected.has(item.sku)) selectionExpected.set(item.sku, core.productExpectation(item)); } else { selected.delete(item.sku); selectionExpected.delete(item.sku); } }
function clearSelection() { selected.clear(); selectionExpected.clear(); }
globalThis.ozonClearProductPoolSelection = clearSelection;
const saveTime = value => {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
};

async function send(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok) throw new Error(result?.error || "操作失败");
  return result;
}
function feedback(text, error = false) {
  $("message").textContent = text;
  $("message").style.color = error ? "#b4332a" : "#1f613b";
}
const showImagesKey = "ozonPoolShowImages";
let showImages = (() => { try { return localStorage.getItem(showImagesKey) !== "0"; } catch { return true; } })();
const failedImages = new Set();
if ($("showImages")) $("showImages").checked = showImages;

let hoverPreviewEl = null;
let hoverImgEl = null;
let lightboxEl = null;
let lightboxImgEl = null;
let lightboxTitleEl = null;

function ensureHoverPreview() {
  if (hoverPreviewEl) return hoverPreviewEl;
  hoverPreviewEl = document.createElement("div");
  hoverPreviewEl.className = "pool-hover-preview";
  hoverPreviewEl.hidden = true;
  hoverImgEl = document.createElement("img");
  hoverImgEl.alt = "";
  hoverImgEl.referrerPolicy = "no-referrer";
  hoverPreviewEl.append(hoverImgEl);
  document.body.append(hoverPreviewEl);
  return hoverPreviewEl;
}

function hideHoverPreview() {
  if (hoverPreviewEl) hoverPreviewEl.hidden = true;
}

function showHoverPreview(anchorEl, rawUrl) {
  const url = core.normalizeImageUrl ? core.normalizeImageUrl(rawUrl) : "";
  if (!url || failedImages.has(url)) return;
  const box = ensureHoverPreview();
  const hiRes = core.highResImageUrl ? core.highResImageUrl(url) : url;
  hoverImgEl.dataset.fallback = url;
  hoverImgEl.onerror = () => {
    if (hoverImgEl.src !== url) { hoverImgEl.src = url; return; }
    failedImages.add(url);
    hideHoverPreview();
  };
  if (hoverImgEl.src !== hiRes) hoverImgEl.src = hiRes;
  const rect = anchorEl.getBoundingClientRect();
  const size = Math.min(340, Math.max(200, window.innerWidth - 32));
  box.style.width = `${size}px`;
  box.style.height = `${size}px`;
  const left = rect.right + 12 + size <= window.innerWidth - 12 ? rect.right + 12 : Math.max(12, rect.left - size - 12);
  const top = Math.max(12, Math.min(rect.top - 24, window.innerHeight - size - 12));
  box.style.left = `${Math.round(left)}px`;
  box.style.top = `${Math.round(top)}px`;
  box.hidden = false;
}

function closeLightbox() {
  if (lightboxEl) lightboxEl.hidden = true;
}

function closeScopePopover() {
  if ($("scopePopover")) $("scopePopover").hidden = true;
  if ($("scopeTriggerBtn")) $("scopeTriggerBtn").setAttribute("aria-expanded", "false");
}

function openLightbox(item) {
  const url = core.normalizeImageUrl ? core.normalizeImageUrl(item?.imageUrl) : "";
  if (!url || failedImages.has(url)) return;
  hideHoverPreview();
  if (!lightboxEl) {
    lightboxEl = document.createElement("div");
    lightboxEl.className = "pool-lightbox";
    lightboxEl.hidden = true;
    lightboxEl.innerHTML = '<div class="pool-lightbox-card" role="dialog" aria-modal="true" aria-label="高清商品主图"><div class="pool-lightbox-stage"><img alt="" referrerpolicy="no-referrer"></div><div class="pool-lightbox-foot"><div class="pool-lightbox-meta"><strong data-lb="title"></strong><small>手机对准大图扫码找 1688 / 拼多多同款 · 按 Esc 或点空白处关闭</small></div><button type="button" data-lb="close">关闭</button></div></div>';
    lightboxImgEl = lightboxEl.querySelector("img");
    lightboxTitleEl = lightboxEl.querySelector('[data-lb="title"]');
    lightboxEl.querySelector('[data-lb="close"]').addEventListener("click", closeLightbox);
    lightboxEl.addEventListener("click", (e) => { if (e.target === lightboxEl) closeLightbox(); });
    document.body.append(lightboxEl);
  }
  const hiRes = core.highResImageUrl ? core.highResImageUrl(url) : url;
  lightboxImgEl.onerror = () => {
    if (lightboxImgEl.src !== url) { lightboxImgEl.src = url; return; }
    failedImages.add(url);
    closeLightbox();
  };
  lightboxImgEl.src = hiRes;
  lightboxTitleEl.textContent = `${item.sku || ""} · ${item.title || "商品主图"}`;
  lightboxEl.hidden = false;
}
globalThis.ozonOpenPoolImageLightbox = openLightbox;
document.querySelector(".table")?.addEventListener("scroll", hideHoverPreview, { passive: true });
window.addEventListener("scroll", hideHoverPreview, { passive: true });

function createThumb(item) {
  const box = document.createElement("span");
  box.className = "pool-thumb";
  const url = core.normalizeImageUrl ? core.normalizeImageUrl(item.imageUrl) : "";
  const fallback = text => {
    const label = document.createElement("span");
    label.className = "pool-thumb-fallback";
    label.textContent = text;
    return label;
  };
  if (!url || failedImages.has(url)) {
    box.append(fallback(url ? "加载失败" : "无图"));
    return box;
  }
  box.title = "悬停放大预览 · 点击打开扫码高清大图";
  const img = document.createElement("img");
  img.loading = "lazy";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.alt = item.title || item.sku || "商品缩略图";
  img.src = url;
  img.addEventListener("error", () => {
    failedImages.add(url);
    box.replaceChildren(fallback("加载失败"));
  }, { once: true });
  box.addEventListener("mouseenter", () => showHoverPreview(box, url));
  box.addEventListener("mouseleave", hideHoverPreview);
  box.addEventListener("click", (e) => {
    e.stopPropagation();
    globalThis.ozonLocalQuick?.select(item);
    openLightbox(item);
  });
  box.append(img);
  return box;
}

async function loadPage(at = offset) {
  const options = core.normalizePageQuery({ query: $("query").value, filter: $("filter").value, source: $("source")?.value || "", batchId: $("batchFilter")?.value || "", sort: $("sort").value, offset: at, limit: pageSize });
  const { page } = await send({ type: "getProductPoolPage", ...options });
  if (!Array.isArray(page?.items) || page.items.length > pageSize || !Number.isSafeInteger(page.offset) || !Number.isSafeInteger(page.matched)) throw Error("商品池分页响应异常");
  pageInfo = page; offset = page.offset; appliedQuery = options;
  pool = { ...core.emptyPool(), products: Object.fromEntries(page.items.map(p => [p.sku, p])) };
}

async function reloadAfterWrite() {
  try { await loadPage(); }
  catch (e) {
    // A confirmed write must not be retried automatically. Clear stale rows.
    pageInfo = { ...pageInfo, items: [] }; pool = core.emptyPool();
    feedback(`已保存，但列表刷新失败：${e.message}。请点击刷新。`, true);
  }
}

function option(select, value, text) {
  const item = document.createElement("option");
  item.value = value;
  item.textContent = text;
  select.append(item);
}
for (const [value, text] of Object.entries(core.statuses)) option($("filter"), value, text);

function renderStatusTabs() {
  const host = $("statusTabs");
  if (!host) return;
  const counts = pageInfo.statusCounts || null;
  const tabs = [["pending", "待处理", counts?.pending], ["", "全部", counts?.all], ...Object.entries(core.statuses).map(([k, v]) => [k, v, counts?.[k]])];
  const cur = $("filter")?.value ?? "pending";
  host.replaceChildren();
  for (const [key, label, cnt] of tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.role = "tab";
    btn.className = "status-tab" + (cur === key ? " active" : "");
    btn.disabled = poolOperationBusy();
    btn.setAttribute("aria-selected", String(cur === key));
    btn.textContent = label;
    if (typeof cnt === "number") {
      const num = document.createElement("span");
      num.className = "tab-count";
      num.textContent = String(cnt);
      btn.append(num);
    }
    btn.addEventListener("click", () => {
      if (poolOperationBusy() || !$("filter")) return;
      $("filter").value = key;
      clearSelection();
      void refresh(0);
    });
    host.append(btn);
  }
}

function renderScopePicker() {
  const triggerBtn = $("scopeTriggerBtn");
  const triggerText = $("scopeTriggerText");
  const clearChip = $("scopeClearChip");
  const caretIcon = $("scopeCaretIcon");
  const listHost = $("scopeBatchList");
  const batches = (pageInfo.batches || []).filter(item => Number(item.count) > 0);
  const currentBatch = $("batchFilter")?.value || appliedQuery.batchId || "";

  if ($("scopeTotalBatchesLabel")) $("scopeTotalBatchesLabel").textContent = `共 ${batches.length} 批`;
  if (triggerBtn && triggerText && clearChip && caretIcon) {
    if (!currentBatch) {
      triggerBtn.classList.remove("active");
      triggerText.textContent = "全部批次";
      clearChip.hidden = true;
      caretIcon.hidden = false;
    } else {
      const matchedBatch = batches.find(b => b.id === currentBatch);
      const prefix = currentBatch.startsWith("category-") ? "类目" : "店铺";
      const ts = matchedBatch?.updatedAt ? new Date(matchedBatch.updatedAt).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : currentBatch.slice(0, 14);
      triggerBtn.classList.add("active");
      triggerText.textContent = `${prefix} · ${ts}`;
      clearChip.hidden = false;
      caretIcon.hidden = true;
    }
    triggerBtn.disabled = poolOperationBusy();
  }

  if (!listHost) return;
  const sq = scopeQuery.trim().toLowerCase();
  const filtered = batches.filter(b => {
    if (!sq) return true;
    const prefix = String(b.id || "").startsWith("category-") ? "类目" : "店铺";
    const ts = b.updatedAt ? new Date(b.updatedAt).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
    return `${prefix} ${ts} ${b.id} ${b.count}件`.toLowerCase().includes(sq);
  });

  const active = filtered.filter(b => (b.pendingCount ?? b.count) > 0);
  const completed = filtered.filter(b => (b.pendingCount ?? b.count) === 0);
  const showCompleted = scopeCompletedOpen || Boolean(sq);

  listHost.replaceChildren();
  const makeBatchBtn = b => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "scope-batch-item" + (currentBatch === b.id ? " active" : "");
    const left = document.createElement("div");
    left.className = "scope-batch-top";
    const badge = document.createElement("span");
    badge.className = "pool-source-badge" + (String(b.id || "").startsWith("category-") ? "" : " store");
    badge.textContent = String(b.id || "").startsWith("category-") ? "类目" : "店铺";
    const ts = b.updatedAt ? new Date(b.updatedAt).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : String(b.id || "").slice(0, 16);
    const label = document.createElement("span");
    label.textContent = ts;
    left.append(badge, label);

    const right = document.createElement("span");
    const pv = b.pendingCount;
    if (typeof pv === "number" && pv > 0) {
      right.className = "scope-pending-pill";
      right.textContent = `待处理 ${pv}/${b.count}`;
    } else {
      right.className = "scope-done-pill";
      right.textContent = pv === 0 ? `✓ 已清完 · ${b.count}件` : `${b.count} 件`;
    }
    btn.append(left, right);
    btn.addEventListener("click", () => {
      if (poolOperationBusy() || !$("batchFilter")) return;
      $("batchFilter").value = currentBatch === b.id ? "" : b.id;
      closeScopePopover();
      clearSelection();
      void refresh(0);
    });
    return btn;
  };

  if (active.length) {
    const t = document.createElement("div");
    t.className = "scope-group-title";
    t.innerHTML = `<span>活跃待处理批次</span><span>${active.length} 批</span>`;
    listHost.append(t, ...active.map(makeBatchBtn));
  } else if (!completed.length) {
    const empty = document.createElement("div");
    empty.style.cssText = "padding:18px;text-align:center;color:#74847a;font-size:12px";
    empty.textContent = sq ? "未找到匹配批次" : "暂无批次记录";
    listHost.append(empty);
  } else {
    const doneNote = document.createElement("div");
    doneNote.style.cssText = "padding:8px;color:#74847a;font-size:12px";
    doneNote.textContent = "待处理批次已全部清完";
    listHost.append(doneNote);
  }

  if (completed.length) {
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "scope-collapse-btn";
    toggleBtn.innerHTML = `<span>已清完历史批次（待处理 0）</span><span>${completed.length} 批 ${showCompleted ? "▾" : "▸"}</span>`;
    toggleBtn.addEventListener("click", () => {
      scopeCompletedOpen = !scopeCompletedOpen;
      renderScopePicker();
    });
    listHost.append(toggleBtn);
    if (showCompleted) listHost.append(...completed.map(makeBatchBtn));
  }
}

function render() {
  const table = document.querySelector(".table"), scrollTop = table?.scrollTop || 0, scrollLeft = table?.scrollLeft || 0;
  $("total").textContent = pageInfo.total;
  $("newCount").textContent = pageInfo.newCount;
  $("historyCount").textContent = pageInfo.historyCount;
  if ($("matchedCount")) $("matchedCount").textContent = pageInfo.matched;
  if ($("scopeTotalCount")) $("scopeTotalCount").textContent = pageInfo.scopeTotal ?? pageInfo.total;
  if ($("clearQueryBtn")) $("clearQueryBtn").hidden = !$("query")?.value;

  const batchSel = $("batchFilter");
  if (batchSel) {
    const currentBatch = batchSel.value || appliedQuery.batchId || "";
    batchSel.replaceChildren();
    option(batchSel, "", "全部批次");
    for (const b of (pageInfo.batches || []).filter(item => Number(item.count) > 0)) {
      const prefix = String(b.id || "").startsWith("category-") ? "类目" : "店铺";
      const ts = b.updatedAt ? new Date(b.updatedAt).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : String(b.id || "").slice(0, 16);
      option(batchSel, b.id, `${prefix} · ${ts}（${b.count} 件）`);
    }
    if (currentBatch && !Array.from(batchSel.options).some(o => o.value === currentBatch)) option(batchSel, currentBatch, `当前批次（${currentBatch.slice(0, 18)}）`);
    batchSel.value = currentBatch;
  }
  if ($("scopeBadge")) {
    const hasBatch = Boolean(appliedQuery.batchId);
    $("scopeBadge").hidden = !hasBatch;
    if (hasBatch) $("scopeBadge").textContent = "单批次";
  }

  renderStatusTabs();
  renderScopePicker();

  const page = pageInfo.items;
  const visible = new Set(page.map(p => p.sku));
  for (const sku of selected) if (!visible.has(sku)) { selected.delete(sku); selectionExpected.delete(sku); }
  $("rows").replaceChildren();

  for (const p of page) {
    const row = $("rows").insertRow();
    row.dataset.status = p.status;
    row.dataset.sku = p.sku;
    if (globalThis.ozonLocalQuick?.selectedSku === p.sku) row.classList.add("qp-selected");

    row.addEventListener("click", e => {
      if (e.target.closest("input,select,textarea,button,a")) return;
      globalThis.ozonLocalQuick?.select(p);
    });

    // Col 1: 商品
    const productCell = row.insertCell();
    const wrap = document.createElement("div");
    wrap.className = "pool-product-cell";
    const check = document.createElement("input");
    check.type = "checkbox"; check.className = "row-check";
    check.checked = selected.has(p.sku); check.disabled = poolOperationBusy();
    check.setAttribute("aria-label", `选择 ${p.sku}`);
    check.addEventListener("change", () => { toggleSelected(p, check.checked); updateSelection(page); });
    wrap.append(check);
    if (showImages) wrap.append(createThumb(p));

    const meta = document.createElement("div");
    meta.className = "pool-product-meta";
    const skuRow = document.createElement("div");
    skuRow.className = "sku-row";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "sku-copy-btn" + (copiedSku === p.sku ? " copied" : "");
    copyBtn.title = "点击复制 SKU";
    copyBtn.innerHTML = copiedSku === p.sku
      ? `${p.sku} ✓ 已复制`
      : `${p.sku}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
    copyBtn.addEventListener("click", e => {
      e.stopPropagation();
      if (copyTimer) clearTimeout(copyTimer);
      navigator.clipboard?.writeText(p.sku).catch(() => {});
      copiedSku = p.sku;
      render();
      copyTimer = setTimeout(() => { if (copiedSku === p.sku) { copiedSku = ""; render(); } }, 1200);
    });
    skuRow.append(copyBtn);

    const link = document.createElement("a");
    link.textContent = p.title || "商品";
    if (/^https:\/\/www\.ozon\.ru\/product\//i.test(p.link)) { link.href = p.link; link.target = "_blank"; link.rel = "noopener noreferrer"; }
    if (globalThis.ozonLocalQuick) {
      const select = e => globalThis.OzonQuickPricingCore.selectBeforeOpen(e, () => globalThis.ozonLocalQuick.select(p));
      link.addEventListener("click", select); link.addEventListener("auxclick", select);
      link.title = "选中此 SKU 并打开 Ozon 商品页";
    }
    const subOrigin = document.createElement("div");
    subOrigin.className = "sub-origin-line";
    const sourceBadge = document.createElement("span");
    sourceBadge.className = "pool-source-badge" + (p.sourceMode === "category" ? "" : " store");
    sourceBadge.textContent = p.sourceMode === "category" ? "类目" : "店铺";
    const catOrStore = p.category || p.storeName || "";
    const dateShort = String(p.lastSeenAt || "").slice(5, 10);
    subOrigin.append(sourceBadge);
    if (catOrStore) subOrigin.append(document.createTextNode(catOrStore));
    if (dateShort) subOrigin.append(document.createTextNode(` · ${dateShort}`));
    meta.append(skuRow, link, subOrigin);
    wrap.append(meta);
    productCell.append(wrap);

    // Col 2: 售价 / 指标
    const metricsCell = row.insertCell();
    metricsCell.className = "pool-metrics-cell";
    const priceDiv = document.createElement("div");
    priceDiv.className = "pool-metrics-price";
    priceDiv.textContent = p.price || "—";
    const subDiv = document.createElement("div");
    subDiv.className = "pool-metrics-sub";
    const salesText = String(p.monthlySales || "").trim() || "—";
    const weightText = String(p.weight || "").trim() || "—";
    subDiv.textContent = `月销 ${salesText} · ${weightText}`;
    metricsCell.append(priceDiv, subDiv);
    if (p.blocked) {
      const warning = document.createElement("small");
      warning.className = "weight-warning"; warning.textContent = "⚠ 运输待复核"; warning.title = p.shippingRisk || "";
      metricsCell.append(warning);
    }

    // Col 3: 状态与备注
    const statusNoteCell = row.insertCell();
    const statusBox = document.createElement("div");
    statusBox.className = "status-note-cell";
    const pill = document.createElement("div");
    pill.className = "status-pill";
    const dot = document.createElement("span");
    dot.className = "status-dot";
    const select = document.createElement("select");
    select.setAttribute("aria-label", `${p.sku} 处理状态`);
    for (const [value, text] of Object.entries(core.statuses)) option(select, value, text);
    const draft = drafts.get(p.sku);
    select.value = draft?.status ?? p.status;
    pill.dataset.st = select.value;
    const caret = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    caret.setAttribute("viewBox", "0 0 24 24");
    caret.setAttribute("fill", "none");
    caret.setAttribute("stroke", "currentColor");
    caret.setAttribute("stroke-width", "2.4");
    caret.setAttribute("aria-hidden", "true");
    caret.classList.add("status-caret");
    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    poly.setAttribute("points", "6 9 12 15 18 9");
    caret.append(poly);
    pill.append(dot, select, caret);

    const currentNoteVal = draft?.notes ?? p.notes;
    const notes = currentNoteVal.includes("\n") ? document.createElement("textarea") : document.createElement("input");
    if (notes.tagName === "TEXTAREA") { notes.rows = 2; }
    else { notes.type = "text"; notes.className = "inline-note-input"; }
    notes.maxLength = 4000;
    notes.value = currentNoteVal;
    notes.placeholder = "添加备注…";
    notes.setAttribute("aria-label", `${p.sku} 备注`);
    const dirtyPrev = document.createElement("small");
    dirtyPrev.className = "dirty-prev";
    statusBox.append(pill, notes, dirtyPrev);
    statusNoteCell.append(statusBox);

    // Col 4: 操作
    const opCell = row.insertCell();
    opCell.className = "op-cell";
    const opActions = document.createElement("div");
    opActions.className = "op-actions";
    const save = document.createElement("button"); save.type = "button"; save.className = "primary compact";
    const reset = document.createElement("button"); reset.type = "button"; reset.className = "compact"; reset.textContent = "放弃";
    reset.title = "放弃未保存修改，恢复当前已保存状态";
    const receipt = document.createElement("small"); receipt.setAttribute("role", "status");
    opActions.append(save, reset, receipt);
    opCell.append(opActions);

    function showReceipt() {
      const isPending = saving.has(p.sku), error = saveErrors.get(p.sku), isDirty = drafts.has(p.sku);
      select.disabled = notes.disabled = save.disabled = reset.disabled = poolOperationBusy();
      pill.dataset.st = select.value;
      dirtyPrev.hidden = !isDirty;
      if (isDirty) dirtyPrev.textContent = select.value !== p.status ? `● 原：${core.statuses[p.status] || "待找品"}（未保存）` : "● 备注已改（未保存）";
      save.hidden = !(isDirty || isPending || error);
      reset.hidden = !(isDirty && !isPending);
      save.textContent = isPending ? "保存中…" : "保存";
      if (isPending) {
        receipt.className = "receipt-pending";
        receipt.textContent = "写入中…";
      } else if (error) {
        receipt.className = "receipt-error";
        receipt.textContent = error;
      } else if (isDirty) {
        receipt.className = "";
        receipt.textContent = "";
      } else if (p.manualSavedAt) {
        receipt.className = "receipt-quiet";
        receipt.textContent = `✓ ${saveTime(p.manualSavedAt)}`;
      } else {
        receipt.className = "receipt-empty";
        receipt.textContent = "—";
      }
    }

    function editDraft() {
      if (select.value === p.status && notes.value === p.notes) drafts.delete(p.sku);
      else drafts.set(p.sku, { status: select.value, notes: notes.value, expected: drafts.get(p.sku)?.expected || core.productExpectation(p) });
      saveErrors.delete(p.sku);
      showReceipt();
      updateSelection(page);
    }

    reset.addEventListener("click", () => { if (poolOperationBusy()) return; drafts.delete(p.sku); saveErrors.delete(p.sku); toggleSelected(p, false); render(); });
    select.addEventListener("change", editDraft);
    notes.addEventListener("input", editDraft);
    save.addEventListener("click", async () => {
      if (poolOperationBusy()) return;
      const patch = { status: select.value, notes: notes.value };
      const expected = drafts.get(p.sku)?.expected || core.productExpectation(p);
      saving.add(p.sku); saveErrors.delete(p.sku); render();
      try {
        const result = await send({ type: "updateProductPoolItem", sku: p.sku, patch, expected });
        const saved = result.state?.products?.[p.sku];
        if (!saved?.manualSavedAt || saved.status !== patch.status || saved.notes !== patch.notes) throw Error("保存结果未确认，请刷新核对。");
        drafts.delete(p.sku); toggleSelected(p, false);
        feedback(`SKU ${p.sku} · 已保存到本机 · ${core.statuses[saved.status]}${core.matchesStatus(saved, $("filter").value) ? "" : "（已从当前筛选视图移出）"}`);
        await reloadAfterWrite();
      } catch (e) {
        drafts.set(p.sku, { ...patch, expected }); saveErrors.set(p.sku, e.message); feedback(`SKU ${p.sku} · 保存未确认：${e.message}`, true);
      } finally { saving.delete(p.sku); render(); }
    });
    showReceipt();
  }

  if (!page.length) { const c = $("rows").insertRow().insertCell(); c.colSpan = 4; c.textContent = refreshBusy ? "正在读取…" : "暂无符合条件的商品。请刷新或先在批量扫描页加入本批商品。"; }
  updateSelection(page);
  $("page").textContent = pageInfo.matched ? `${offset + 1}–${Math.min(offset + pageSize, pageInfo.matched)} / ${pageInfo.matched}` : "0 件";
  $("previous").disabled = poolOperationBusy() || offset === 0;
  $("next").disabled = poolOperationBusy() || offset + pageSize >= pageInfo.matched;
  globalThis.ozonLocalQuick?.sync(page);
  if (table) { table.scrollTop = scrollTop; table.scrollLeft = scrollLeft; }
}

async function refresh(at = offset) {
  if (poolWriteOrLoadBusy()) return;
  clearTimeout(searchTimer); searchPending = false; refreshBusy = true; render();
  try { await loadPage(at); }
  catch (e) {
    $("query").value = appliedQuery.query; $("filter").value = appliedQuery.filter;
    if ($("source")) $("source").value = appliedQuery.source;
    if ($("batchFilter")) $("batchFilter").value = appliedQuery.batchId || "";
    $("sort").value = appliedQuery.sort;
    feedback(e.message, true);
  } finally { refreshBusy = false; render(); }
}

function updateSelection(page) {
  const count = selected.size, selectedOnPage = page.filter(p => selected.has(p.sku)).length;
  $("selectionCount").textContent = `已选 ${count} 件`;
  if ($("batchFloat")) $("batchFloat").hidden = count === 0;
  $("selectPage").checked = page.length > 0 && selectedOnPage === page.length;
  $("selectPage").indeterminate = selectedOnPage > 0 && selectedOnPage < page.length;
  $("selectPage").disabled = poolOperationBusy() || !page.length;
  $("saveSelected").disabled = poolOperationBusy() || !page.some(p => selected.has(p.sku) && drafts.has(p.sku));
  $("rejectSelected").disabled = poolOperationBusy() || !count;
  $("refresh").disabled = poolOperationBusy(); $("importHistory").disabled = poolOperationBusy();
  $("query").disabled = poolWriteOrLoadBusy(); $("filter").disabled = poolOperationBusy();
  if ($("source")) $("source").disabled = poolOperationBusy();
  if ($("batchFilter")) $("batchFilter").disabled = poolOperationBusy();
  if ($("scopeTriggerBtn")) $("scopeTriggerBtn").disabled = poolOperationBusy();
  $("sort").disabled = poolOperationBusy();
  for (const id of ["export", "backup", "exportHistory"]) $(id).disabled = poolOperationBusy();
}

function visiblePage() { return pageInfo.items; }
async function runBulk(mode) {
  if (poolOperationBusy()) return;
  const skus = visiblePage().filter(p => selected.has(p.sku)).map(p => p.sku);
  if (!skus.length) return;
  if (mode === "reject" && !confirm(`确认淘汰所选 ${skus.length} 件商品？已保存备注和未保存备注都会保留。`)) return;
  const targets = mode === "save" ? skus.filter(sku => drafts.has(sku)) : skus;
  if (!targets.length) { feedback("所选商品没有待保存修改。", true); return; }
  const changes = targets.map(sku => { const p = pool.products[sku], d = drafts.get(sku); return { sku, patch: { status: mode === "reject" ? "rejected" : d.status, notes: d?.notes ?? p.notes }, expected: d?.expected || selectionExpected.get(sku) || core.productExpectation(p) }; });
  batchBusy = true; globalThis.ozonProductPoolBatchBusy = true; render();
  try {
    const r = await send({ type: "updateProductPoolItems", changes });
    for (const change of changes) { const saved = r.state?.products?.[change.sku]; if (!saved?.manualSavedAt || saved.status !== change.patch.status || saved.notes !== change.patch.notes) throw Error(`SKU ${change.sku} 保存结果未确认`); }
    for (const change of changes) { drafts.delete(change.sku); saveErrors.delete(change.sku); toggleSelected(r.state.products[change.sku], false); }
    feedback(mode === "reject" ? `已淘汰 ${changes.length} 件商品，备注已保留。` : `已保存 ${changes.length} 件商品。`);
    await reloadAfterWrite();
  } catch (e) { feedback(`批量操作未确认，草稿和勾选已保留：${e.message}`, true); }
  finally { batchBusy = false; globalThis.ozonProductPoolBatchBusy = false; render(); }
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1500);
}

if ($("toggleDataDrawer")) $("toggleDataDrawer").addEventListener("click", () => {
  if ($("dataDrawer")) $("dataDrawer").hidden = !$("dataDrawer").hidden;
});
if ($("scopeTriggerBtn")) $("scopeTriggerBtn").addEventListener("click", e => {
  if (e.target.closest("#scopeClearChip")) {
    e.stopPropagation();
    if (poolOperationBusy() || !$("batchFilter")) return;
    $("batchFilter").value = "";
    closeScopePopover();
    clearSelection();
    void refresh(0);
    return;
  }
  const pop = $("scopePopover");
  if (!pop) return;
  const opening = pop.hidden;
  pop.hidden = !opening;
  $("scopeTriggerBtn").setAttribute("aria-expanded", String(opening));
  if (opening) setTimeout(() => $("scopeSearchInput")?.focus(), 20);
});
if ($("scopeClearChip")) $("scopeClearChip").addEventListener("keydown", e => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    e.stopPropagation();
    if (poolOperationBusy() || !$("batchFilter")) return;
    $("batchFilter").value = "";
    closeScopePopover();
    clearSelection();
    void refresh(0);
  }
});
if ($("scopeSearchInput")) $("scopeSearchInput").addEventListener("input", e => {
  scopeQuery = e.target.value;
  if ($("scopeSearchClear")) $("scopeSearchClear").hidden = !scopeQuery;
  renderScopePicker();
});
if ($("scopeSearchClear")) $("scopeSearchClear").addEventListener("click", () => {
  scopeQuery = "";
  if ($("scopeSearchInput")) { $("scopeSearchInput").value = ""; $("scopeSearchInput").focus(); }
  $("scopeSearchClear").hidden = true;
  renderScopePicker();
});
document.addEventListener("click", e => {
  const pop = $("scopePopover");
  if (pop && !pop.hidden && !e.target.closest("#scopePicker")) closeScopePopover();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape") {
    closeLightbox();
    closeScopePopover();
    return;
  }
  const tag = String(document.activeElement?.tagName || "").toUpperCase();
  if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || (lightboxEl && !lightboxEl.hidden) || ($("scopePopover") && !$("scopePopover").hidden)) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const items = visiblePage();
    if (!items.length || !globalThis.ozonLocalQuick) return;
    e.preventDefault();
    const curIdx = items.findIndex(r => r.sku === globalThis.ozonLocalQuick.selectedSku);
    const nextIdx = e.key === "ArrowDown" ? (curIdx + 1) % items.length : (curIdx <= 0 ? items.length - 1 : curIdx - 1);
    const target = items[nextIdx];
    if (target && globalThis.ozonLocalQuick.select(target)) {
      document.querySelector(`tr[data-sku="${target.sku}"]`)?.scrollIntoView({ block: "nearest" });
    }
  }
});
if ($("clearQueryBtn")) $("clearQueryBtn").addEventListener("click", () => {
  if (poolWriteOrLoadBusy()) return;
  $("query").value = "";
  $("clearQueryBtn").hidden = true;
  clearSelection();
  void refresh(0);
});
$("query").addEventListener("input", () => { if ($("clearQueryBtn")) $("clearQueryBtn").hidden = !$("query").value; if (poolWriteOrLoadBusy()) return; clearTimeout(searchTimer); clearSelection(); searchPending = true; render(); searchTimer = setTimeout(() => void refresh(0), 180); });
for (const id of ["filter", "source", "batchFilter", "sort"]) if ($(id)) $(id).addEventListener("change", () => { if (poolOperationBusy()) return; clearSelection(); void refresh(0); });
if ($("showImages")) $("showImages").addEventListener("change", () => { showImages = $("showImages").checked; try { localStorage.setItem(showImagesKey, showImages ? "1" : "0"); } catch {} render(); });
$("previous").addEventListener("click", () => { if (poolOperationBusy()) return; clearSelection(); void refresh(Math.max(0, offset - pageSize)); });
$("next").addEventListener("click", () => { if (poolOperationBusy()) return; clearSelection(); void refresh(offset + pageSize); });
$("selectPage").addEventListener("change", () => { if (poolOperationBusy()) return; for (const p of visiblePage()) toggleSelected(p, $("selectPage").checked); render(); });
if ($("clearSelectionBtn")) $("clearSelectionBtn").addEventListener("click", () => { clearSelection(); render(); });
$("saveSelected").addEventListener("click", () => runBulk("save"));
$("rejectSelected").addEventListener("click", () => runBulk("reject"));
$("refresh").addEventListener("click", () => void refresh());
async function exportAll(id) { if (poolOperationBusy()) return; exportBusy = true; render(); try { const full = (await send({ type: "getProductPool" })).pool; if (!full?.products || !full?.history) throw Error("导出读取失败"); if (id === "export") download("Ozon商品池.csv", "\ufeff" + core.exportPoolCsv(full), "text/csv;charset=utf-8"); else if (id === "backup") download("Ozon商品池备份.json", JSON.stringify(full, null, 2), "application/json"); else download("Ozon历史SKU.txt", Object.keys(full.history).join("\n"), "text/plain;charset=utf-8"); } catch (e) { feedback(e.message, true); } finally { exportBusy = false; render(); } }
for (const id of ["export", "backup", "exportHistory"]) $(id).addEventListener("click", () => void exportAll(id));
$("importHistory").addEventListener("click", async () => {
  if (poolOperationBusy()) return; historyBusy = true; const button = $("importHistory"); button.disabled = true; render();
  try { const r = await send({ type: "importProductPoolHistory", text: $("history").value }); $("history").value = ""; feedback(`新增历史 SKU ${r.added} 个，忽略无效项 ${r.invalid} 个`); await reloadAfterWrite(); }
  catch (e) { feedback(e.message, true); } finally { historyBusy = false; button.disabled = false; render(); }
});

const urlParams = new URLSearchParams(location.search);
const initialBatchId = String(urlParams.get("batchId") || "").trim();
if (urlParams.get("filter") === "all" && $("filter")) $("filter").value = "";
if (initialBatchId && $("batchFilter")) { option($("batchFilter"), initialBatchId, `刚入池批次（${initialBatchId.slice(0, 18)}）`); $("batchFilter").value = initialBatchId; }
refresh();
