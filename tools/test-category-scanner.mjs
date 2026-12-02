import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
const [scannerCore, categoryCore, categoryScanner] = await Promise.all([
  read('../ozon-erp-collector-extension/store-scanner-core.js'),
  read('../ozon-erp-collector-extension/category-core.js'),
  read('../ozon-erp-collector-extension/category-scanner.js'),
]);
const makeEl = ({ text = '', href = '', cls = '', widget = '', children = [], tag = 'DIV', attrs = {}, src = '', naturalWidth = 0, naturalHeight = 0 } = {}) => {
  const el = { innerText: text, textContent: text, href, className: cls, tagName: tag, parentElement: null, children, hidden: false, currentSrc: src, naturalWidth, naturalHeight, width: naturalWidth, height: naturalHeight,
    getAttribute(name) { return attrs[name] ?? (name === 'data-widget' ? widget : name === 'src' ? src : null); },
    setAttribute(name, value) { attrs[name] = String(value); },
    removeAttribute(name) { delete attrs[name]; },
    getBoundingClientRect() { return { width: 200, height: 100, top: 0, bottom: 100 }; },
    contains(other) { return other === this || this.children.some((child) => child.contains(other)); },
    querySelectorAll(selector) { return this.children.flatMap((c) => [...((selector.includes('a[href') && c.tagName === 'A') || (selector === 'img' && c.tagName === 'IMG') ? [c] : []), ...c.querySelectorAll(selector)]); },
    querySelector() { return null; }, closest(sel) { if (sel?.includes('a[href') && this.parentElement?.tagName === 'A') return this.parentElement; return null; } };
  children.forEach((child) => { child.parentElement = el; }); return el;
};
const card = (sku, name, label = '符合要求', category = '家居') => makeEl({
  text: `${label}\n399.00 ¥\n类目：${category}\nrFBS佣金：10%\nSKU：${sku}\nSKU：${sku}\n月销量：20\n发货模式：FBS\n长宽高：10×10×10\n重量：500g\n跟卖最低价：300`,
  children: [makeEl({ tag: 'A', href: `https://www.ozon.ru/product/${name}-${sku}/`, text: name, children: sku === '10001' ? [makeEl({ tag: 'IMG', src: 'https://ir.ozone.ru/s3/m/wc250/10001.jpg', naturalWidth: 250, naturalHeight: 250 })] : [] }), makeEl({ text: label })],
});
const incomplete = card('10005', 'incomplete-item');
incomplete.innerText = incomplete.textContent = incomplete.innerText.replace(/\n跟卖最低价：300/, '');
const screenshotCard = (sku, name, tag = '选品标签： 符合要求', extra = '') => makeEl({
  text: `${tag}\n648,71 ¥\n毛子ERP\nrFBS佣金 12% 14.5% 14.5%\n月销量 24\n发货模式 FBO,FBS\n长 宽 高 250 x 180 x 100mm\n重 量 650g\n跟卖列表 33个卖家${extra}`,
  children: [makeEl({ tag: 'A', href: `https://www.ozon.ru/product/${name}-${sku}/`, text: name }), makeEl({ text: `毛子ERP\n${tag}`, children: [makeEl({ text: tag })] })],
});
const screenshotPositive = screenshotCard('20001', 'screenshot-positive');
const screenshotNegative = screenshotCard('20002', 'screenshot-negative', '选品标签： 不符合要求');
const pendingPanel = makeEl({ text: '毛子ERP\n选品标签： 符合要求\nrFBS佣金 12%\n月销量 24\n发货模式： 加载中', children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/pending-panel-20003/', text: 'pending-panel' }), makeEl({ text: '毛子ERP\n选品标签： 符合要求', children: [makeEl({ text: '选品标签： 符合要求' })] })] });
const missingRequired = makeEl({ text: '毛子ERP\n选品标签： 符合要求\n月销量：24\n发货模式：FBO\n长 宽 高：250 x 180 x 100mm\n重 量：650g', children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/missing-required-20005/', text: 'missing-required' }), makeEl({ text: '毛子ERP\n选品标签： 符合要求', children: [makeEl({ text: '选品标签： 符合要求' })] })] });
const staleSkuCard = makeEl({ text: '毛子ERP\n选品标签： 符合要求\nrFBS佣金 12%\nSKU：29999\n月销量 24\n发货模式 FBO', children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/stale-sku-20004/', text: 'stale-sku' })] });
const mainList = makeEl({ widget: 'tileGridDesktop', children: [card('10001', 'valid-item'), card('10002', 'bad-item', '无标签'), card('10003', 'danger-item', '符合要求', '枪支用品'), card('10004', 'wrong-sku'), incomplete, screenshotPositive, screenshotNegative, pendingPanel, staleSkuCard, missingRequired ] });
// The final card deliberately has a SKU/link mismatch.
mainList.children[3].children[0].href = 'https://www.ozon.ru/product/wrong-item-99999/';
const recommendation = makeEl({ widget: 'tileGridDesktop', cls: 'recommendations', children: [card('99901', 'recommended')] });
const context = { URL, location: { href: 'https://www.ozon.ru/category/demo-123/?page=2' }, document: {},
  getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) };
context.globalThis = context;
let listener;
context.chrome = { runtime: { onMessage: { addListener(fn) { listener = fn; } }, sendMessage(_msg, cb) { cb?.({ ok: true }); } } };
for (const src of [scannerCore, categoryCore, categoryScanner]) vm.runInNewContext(src, context);
context.document.querySelectorAll = (selector) => selector.includes('tileGridDesktop') ? [mainList] : [];
context.document.querySelector = () => null;
let ack;
assert.equal(listener({ type: 'categoryScanStart', batchId: 'b', attemptId: 'a', categoryUrl: 'https://www.ozon.ru/category/demo-123/' }, {}, (v) => { ack = v; }), false);
assert.equal(ack?.accepted, true, 'start must be acknowledged immediately');
const reader = context.OzonCategoryScanner.createReader(context.document, context.OzonCategoryCore);
const result = reader.read(context.location.href, {});
assert.deepEqual(Array.from(result.products, (p) => p.sku).sort(), ['10001', '10005', '20001']);
assert.equal(result.products.find(p => p.sku === '10001')?.imageUrl, 'https://ir.ozone.ru/s3/m/wc250/10001.jpg');
assert.equal(result.products.find(p => p.sku === '20001')?.imageUrl, '');
assert.deepEqual(Array.from(result.observedSkus).sort(), ['10001', '10002', '10003', '10005', '20001', '20002']);
assert.deepEqual(Array.from(result.discoverSkus).sort(), ['10001', '10002', '10003', '10005', '20001', '20002', '20003', '20004', '20005', '99999']);
assert.deepEqual(Array.from(result.erpReadySkus).sort(), ['10001', '10002', '10003', '10005', '20001', '20002', '20005']);
assert.deepEqual(Array.from(result.labelHitSkus).sort(), ['10001', '10003', '10005', '20001', '20003', '20005']);
assert.equal(result.skuDecisions['10001'], 'eligible');
assert.equal(result.skuDecisions['10002'], 'no_label');
assert.equal(result.skuDecisions['10003'], 'transport_blocked');
assert.equal(result.skuDecisions['20003'], 'erp_pending');
assert.equal(result.skuDecisions['20005'], 'data_pending');
assert.equal(reader.read(context.location.href, { minPrice: 500 }).skuDecisions['10001'], 'price_outside');
assert.equal(result.products.find((p) => p.sku === '20001')?.competitor, '', 'missing competitor price remains blank');
assert.equal(result.products.find((p) => p.sku === '20001')?.competitorReady, false, 'missing competitor price is not marked ready');
assert.ok(result.pendingSkus.includes('20003'), 'incomplete ERP panel remains pending');
assert.ok(result.pendingSkus.includes('20004'), 'panel with conflicting stale SKU is rejected');
assert.ok(result.pendingSkus.includes('20005'), 'ERP panel missing required commission stays pending');
assert.ok(!result.observedSkus.includes('20005'), 'incomplete required fields do not count as observed');
assert.equal(result.products[0].link, 'https://www.ozon.ru/product/valid-item-10001/');
assert.equal(context.OzonCategoryCore.paginationUrl(context.location.href, 'https://www.ozon.ru/category/demo-123/'), 'https://www.ozon.ru/category/demo-123/?page=2');
const next = makeEl({ tag: 'A', href: 'https://www.ozon.ru/category/demo-123/?page=3', text: '›', attrs: { 'aria-label': 'Next page' } });
context.document.querySelectorAll = (selector) => selector.includes('tileGridDesktop') ? [mainList] : selector.includes('rel="next"') ? [next] : [];
assert.equal(reader.next(context.location.href), next.href, 'only an explicit same-category next URL is accepted');
context.document.querySelectorAll = (selector) => selector.includes('tileGridDesktop') ? [mainList, makeEl({ widget: 'searchResults' })] : [];
assert.equal(context.OzonCategoryScanner.pickList(context.document), null, 'ambiguous list scope must be rejected');
context.document.querySelectorAll = (selector) => selector.includes('tileGridDesktop') ? [recommendation] : [];
assert.equal(context.OzonCategoryScanner.pickList(context.document), null, 'recommendation list must be rejected');
// Simulate an eligible hidden page whose scheduled timer has not been delivered.
// A task-scoped watchdog event may wake the due wait, without a duplicate run
// or bypassing the normal loading interval.
let fakeNow=1000,timerId=0,backgroundListener;const timers=new Map(),reported=[];
class ClockDate extends Date{static now(){return fakeNow}}
const bg={URL,Date:ClockDate,location:{href:'https://www.ozon.ru/category/demo-123/'},innerHeight:800,scrollY:0,
 document:{hidden:true,documentElement:{scrollHeight:100000},querySelectorAll:s=>s.includes('tileGridDesktop')?[mainList]:[],querySelector:()=>null},
 getComputedStyle:()=>({display:'block',visibility:'visible'}),scrollBy(_x,y){this.scrollY+=y},scrollTo(){},
 setTimeout(fn,ms){const id=++timerId;timers.set(id,{fn,ms});return id},clearTimeout(id){timers.delete(id)},
 chrome:{runtime:{onMessage:{addListener(fn){backgroundListener=fn}},sendMessage(msg,cb){reported.push(msg);cb({ok:true,stop:reported.filter(m=>m.type==='categorySample').length>=2})}}}};
bg.globalThis=bg;for(const src of [scannerCore,categoryCore,categoryScanner])vm.runInNewContext(src,bg);
backgroundListener({type:'categoryScanStart',batchId:'hidden-b',attemptId:'hidden-a',categoryUrl:bg.location.href},{},()=>{});
await new Promise(setImmediate);
assert.equal(reported.filter(m=>m.type==='categorySample').length,1);assert.equal(reported[0].pageHidden,true);assert.equal(reported[0].pageReportedHidden,true);assert.ok(reported[0].skuDecisions&&typeof reported[0].skuDecisions==='object');assert.deepEqual([...timers.values()].map(t=>t.ms),[4000]);
let tick;const wake=(attemptId)=>backgroundListener({type:'categoryScanTick',batchId:'hidden-b',attemptId},{},r=>tick=r);
wake('hidden-a');await new Promise(setImmediate);assert.equal(tick.running,true);assert.equal(reported.length,1,'early tick must preserve the settling interval');
fakeNow+=5000;wake('wrong-attempt');await new Promise(setImmediate);assert.equal(tick.running,false);assert.equal(reported.length,1,'stale attempt cannot wake scanner');
wake('hidden-a');await new Promise(setImmediate);assert.equal(reported.filter(m=>m.type==='categorySample').length,2);assert.equal(timers.size,0);
// Hidden bottom with no explicit end is not completion or a reason to scroll
// repeatedly against an unloaded lazy-list boundary. A real challenge still stops.
reported.length=0;bg.document.documentElement.scrollHeight=600;bg.scrollY=0;let hiddenScrolls=0;bg.scrollBy=()=>{hiddenScrolls++};bg.chrome.runtime.sendMessage=(m,cb)=>{reported.push(m);cb({ok:true})};
backgroundListener({type:'categoryScanStart',batchId:'hidden-b',attemptId:'hidden-end',categoryUrl:bg.location.href},{},()=>{});await new Promise(setImmediate);
for(let i=0;i<10;i++){fakeNow+=12000;wake('hidden-end');await new Promise(setImmediate);}
assert.equal(hiddenScrolls,0);assert.ok(reported.some(m=>m.type==='categoryWait'&&m.reason==='hidden_bottom'));assert.ok(!reported.some(m=>m.type==='categoryPageDone'));
bg.document.title='captcha';fakeNow+=12000;wake('hidden-end');await new Promise(setImmediate);
assert.equal(reported.at(-1).reason,'manual-verification');assert.equal(timers.size,0);
// Repeated readable products while the hidden page scrolls forward are a
// separate scheduler signal from a scroll that cannot move.
reported.length=0;bg.document.title='Ozon';bg.document.documentElement.scrollHeight=100000;bg.scrollY=0;bg.scrollBy=function(_x,y){this.scrollY+=y};
bg.chrome.runtime.sendMessage=(m,cb)=>{reported.push(m);cb({ok:true})};
backgroundListener({type:'categoryScanStart',batchId:'hidden-b',attemptId:'no-new-sku',categoryUrl:bg.location.href},{},()=>{});await new Promise(setImmediate);
for(let i=0;i<10&&!reported.some(m=>m.type==='categoryWait'&&m.reason==='no_new_sku');i++){fakeNow+=5000;wake('no-new-sku');await new Promise(setImmediate);}
assert.ok(reported.some(m=>m.type==='categoryWait'&&m.reason==='no_new_sku'));
assert.ok(!reported.some(m=>m.type==='categoryPageDone'),'repeated observed items must not imply catalog completion');
// Two plausible visible main lists produce an explicit ambiguity wait and
// never get scrolled or treated as a catalog end.
reported.length=0;bg.scrollY=0;let ambiguousScrolls=0;bg.scrollBy=()=>{ambiguousScrolls++};
bg.document.querySelectorAll=s=>s.includes('tileGridDesktop')?[mainList,makeEl({widget:'tileGridDesktop',children:[card('77777','other-list')]})]:[];
backgroundListener({type:'categoryScanStart',batchId:'hidden-b',attemptId:'ambiguous',categoryUrl:bg.location.href},{},()=>{});await new Promise(setImmediate);
assert.ok(reported.some(m=>m.type==='categoryWait'&&m.reason==='list_ambiguous'));
assert.equal(ambiguousScrolls,0);
assert.ok(!reported.some(m=>m.type==='categoryPageDone'),'ambiguity waits before its independent retry bound');
backgroundListener({type:'categoryScanStop',batchId:'hidden-b',attemptId:'ambiguous'},{},()=>{});await new Promise(setImmediate);
reported.length=0;bg.chrome.runtime.sendMessage=(m,cb)=>{reported.push(m);cb(m.type==='categoryWait'?{ok:true,stop:true}:{ok:true})};
backgroundListener({type:'categoryScanStart',batchId:'hidden-b',attemptId:'wait-stop',categoryUrl:bg.location.href},{},()=>{});await new Promise(setImmediate);
assert.ok(reported.some(m=>m.type==='categoryWait'&&m.reason==='list_ambiguous'));
assert.ok(!reported.some(m=>m.type==='categoryPageDone'),'categoryWait stop acknowledgement must terminate without a done event');
assert.equal(timers.size,0);
reported.length=0;bg.chrome.runtime.sendMessage=(m,cb)=>{reported.push(m);cb({ok:true})};
backgroundListener({type:'categoryScanStart',batchId:'hidden-b',attemptId:'ambiguous-bound',categoryUrl:bg.location.href},{},()=>{});await new Promise(setImmediate);
for(let i=0;i<35&&!reported.some(m=>m.type==='categoryPageDone');i++){fakeNow+=12000;wake('ambiguous-bound');await new Promise(setImmediate);}
assert.equal(reported.find(m=>m.type==='categoryPageDone')?.reason,'catalog_list_unavailable','persistent ambiguity must pause after its own bounded retries');
assert.equal(ambiguousScrolls,0);
reported.length=0;
const loginDialog=makeEl();
loginDialog.querySelector=()=>makeEl({text:'登录'});
bg.document.querySelectorAll=selector=>selector.includes('role="dialog"')?[loginDialog]:[mainList];
backgroundListener({type:'categoryScanStart',batchId:'hidden-b',attemptId:'login',categoryUrl:bg.location.href},{},()=>{});
await new Promise(setImmediate);
assert.equal(reported.at(-1).reason,'manual-verification');
assert.equal(reported.at(-1).verificationDetail,'login_required');
// Real Ozon filter labels and controls in the same price group; currency is
// explicit, never inferred from a product or a different sidebar field.
const lo=makeEl({tag:'INPUT'}),hi=makeEl({tag:'INPUT'}),radio=makeEl({tag:'INPUT'});
lo.value='500';hi.value='2\u202f500';
const priceGroup=makeEl({text:'价格\n到250 ₽\n500–2 500 ₽\n不重要',children:[lo,hi,radio]});
priceGroup.querySelectorAll=selector=>selector.includes('input[type="radio"]')?[radio]:selector.includes('input[type="text"]')?[lo,hi]:[];
const priceDocument={querySelectorAll:selector=>selector.includes('input[type="text"]')?[lo,hi]:[]};
const range={pageMinRub:500,pageMaxRub:2500};
assert.equal(context.OzonCategoryScanner.confirmRubPrice(priceDocument,range),true);
hi.value='3 000';assert.equal(context.OzonCategoryScanner.confirmRubPrice(priceDocument,range),false);
hi.value='2500';priceGroup.innerText='价格\n500–2500 ¥';assert.equal(context.OzonCategoryScanner.confirmRubPrice(priceDocument,range),false);
priceGroup.innerText='Цена\n500–2 500 ₽';assert.equal(context.OzonCategoryScanner.confirmRubPrice(priceDocument,range),true);
reported.length=0;bg.location.href='https://www.ozon.ru/category/demo-123/?currency_price=500.000%3B2500.000';
bg.document.querySelectorAll=s=>s.includes('tileGridDesktop')?[mainList]:[];
backgroundListener({type:'categoryScanStart',batchId:'hidden-b',attemptId:'price-unconfirmed',categoryUrl:bg.location.href,options:range},{},()=>{});
await new Promise(setImmediate);assert.equal(reported[0].reason,'price_filter_loading');assert.ok(!reported.some(m=>m.type==='categorySample'));
for(let i=0;i<35&&!reported.some(m=>m.type==='categoryPageDone');i++){fakeNow+=12000;wake('price-unconfirmed');await new Promise(setImmediate)}
assert.equal(reported.at(-1).reason,'price_filter_unconfirmed');assert.ok(!reported.some(m=>m.type==='categorySample'));
reported.length=0;
bg.document.querySelectorAll=s=>s.includes('input[type="text"]')?[lo,hi]:s.includes('tileGridDesktop')?[mainList]:[];
bg.chrome.runtime.sendMessage=(m,cb)=>{reported.push(m);cb({ok:true,stop:m.type==='categorySample'})};
backgroundListener({type:'categoryScanStart',batchId:'hidden-b',attemptId:'price-confirmed',categoryUrl:bg.location.href,options:range},{},()=>{});
await new Promise(setImmediate);assert.equal(reported[0].type,'categorySample');assert.equal(reported[0].pagePriceConfirmed,true);

// Delta-only reporting is preserved, but a visible next-page link must not
// interrupt a long page before the actual bottom is reached.
context.document.querySelectorAll = (selector) => selector.includes('tileGridDesktop') ? [mainList] : [];
const skippedResult = reader.read(context.location.href, {}, undefined, new Set(['10001', '10002']), new Set(['10001']));
assert.equal(skippedResult.available, true, 'skipped page still marks catalog available');
assert.ok(!skippedResult.products.some(p => p.sku === '10001'), 'skipped observed SKU must not be re-parsed into products');
assert.ok(skippedResult.observedSkus.includes('10001') && skippedResult.observedSkus.includes('10002'), 'skipped SKUs stay observed');
assert.deepEqual(Array.from(skippedResult.products, p => p.sku).sort(), ['10005', '20001'], 'unskipped cards still parse normally');

reported.length = 0;
const cleanList = makeEl({ widget: 'tileGridDesktop', children: [card('30001', 'clean-a'), card('30002', 'clean-b')] });
const nextPage2 = makeEl({ tag: 'A', href: 'https://www.ozon.ru/category/demo-123/?page=2', text: '›', attrs: { 'aria-label': 'Next page' } });
bg.location.href = 'https://www.ozon.ru/category/demo-123/';
bg.document.hidden = false;
bg.document.documentElement.scrollHeight = 200000;
bg.scrollY = 0;
bg.scrollBy = function (_x, y) { this.scrollY += y; };
bg.document.querySelectorAll = (s) => s.includes('tileGridDesktop') ? [cleanList] : s.includes('rel="next"') ? [nextPage2] : [];
bg.chrome.runtime.sendMessage = (m, cb) => { reported.push(m); cb({ ok: true }); };
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'delta-a', categoryUrl: bg.location.href }, {}, () => {});
await new Promise(setImmediate);
const firstSample = reported.find(m => m.type === 'categorySample');
assert.equal(firstSample.compactAck, true, 'scanner requests compact ack to avoid megabyte batch clones');
assert.deepEqual(Array.from(firstSample.observedSkus).sort(), ['30001', '30002']);
assert.equal(firstSample.skuDecisions['30001'], 'eligible');
assert.equal(firstSample.currentPageMetrics?.trigger,'scanning');
assert.equal(firstSample.currentPageMetrics?.newChecked,2);
assert.equal(firstSample.currentPageMetrics?.heapUsedMb,null);
fakeNow += 2000;
wake('delta-a');
await new Promise(setImmediate);
const samplesAfterTick2 = reported.filter(m => m.type === 'categorySample');
assert.equal(samplesAfterTick2.length, 2);
assert.deepEqual(Array.from(samplesAfterTick2[1].observedSkus), [], 'second tick must send delta-only observedSkus');
assert.deepEqual(Array.from(samplesAfterTick2[1].discoverSkus), [], 'second tick must send delta-only discoverSkus');
assert.deepEqual({ ...samplesAfterTick2[1].skuDecisions }, {}, 'second tick must send delta-only skuDecisions');
for (let i = 0; i < 75 && !reported.some(m => m.type === 'categoryPageDone'); i++) {
  fakeNow += 2000;
  wake('delta-a');
  await new Promise(setImmediate);
}
assert.equal(reported.some(m=>m.type==='categoryPageDone'),false,'visible next link does not interrupt an unfinished page after >65 scrolls');
bg.document.documentElement.scrollHeight=bg.scrollY+bg.innerHeight;
for(let i=0;i<5&&!reported.some(m=>m.type==='categoryPageDone');i++){fakeNow+=2000;wake('delta-a');await new Promise(setImmediate);}
const proactiveDone = reported.find(m => m.type === 'categoryPageDone');
assert.equal(proactiveDone?.reason, 'next_page_available', 'confirmed bottom advances through the native next-page link');
assert.equal(proactiveDone?.nextUrl, nextPage2.href);
assert.equal(proactiveDone?.pageMetrics?.trigger,'native_next');
assert.equal(proactiveDone?.pageMetrics?.newSkus,2);
assert.equal(proactiveDone?.pageMetrics?.repeatSkus,0);

// V1.62: Sidebar price filter with blank radio presets confirms via main RUB cards
// (ignoring competitor lines inside 毛子ERP), and RUB cards scan into products cleanly.
const loBlank = makeEl({ tag: 'INPUT' }), hiBlank = makeEl({ tag: 'INPUT' }), blankRadio = makeEl({ tag: 'INPUT' });
loBlank.value = '1 300'; hiBlank.value = '30 000';
const blankPriceGroup = makeEl({ text: '价格 ⓘ', children: [loBlank, hiBlank, blankRadio] });
blankPriceGroup.querySelectorAll = s => s.includes('input[type="radio"]') ? [blankRadio] : s.includes('input[type="text"]') ? [loBlank, hiBlank] : [];
const rubCard = makeEl({
  text: '1 480 ₽ 7 492 ₽ -80%\n毛子ERP\n选品标签： 符合要求\nrFBS佣金：10% 10% 10%\nSKU：1979786266\n月销量：258\n发货模式：FBO,FBS\n长 宽 高：600 x 350 x 200mm\n重 量：1985g\n跟卖最低价：₽1508.00 ≈ ¥122.30',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/matras-1979786266/', text: 'bed-matras' }), makeEl({ text: '毛子ERP\n选品标签： 符合要求', children: [makeEl({ text: '选品标签： 符合要求' })] })],
});
const rubList = makeEl({ widget: 'tileGridDesktop', children: [rubCard] });
const blankDoc = { querySelectorAll: s => s.includes('input[type="text"]') ? [loBlank, hiBlank] : s.includes('tileGridDesktop') ? [rubList] : [] };
assert.equal(context.OzonCategoryScanner.confirmRubPrice(blankDoc, { pageMinRub: 1300, pageMaxRub: 30000 }), true, 'blank radio labels confirm via RUB list prices');
const cnyCardInList = makeEl({ widget: 'tileGridDesktop', children: [card('44444', 'cny-only')] });
const cnyMismatchDoc = { querySelectorAll: s => s.includes('input[type="text"]') ? [loBlank, hiBlank] : s.includes('tileGridDesktop') ? [cnyCardInList] : [] };
assert.equal(context.OzonCategoryScanner.confirmRubPrice(cnyMismatchDoc, { pageMinRub: 1300, pageMaxRub: 30000 }), false, 'CNY card prices must reject RUB confirmation');
assert.equal(context.OzonCategoryScanner.detectNonRubCurrency(cnyMismatchDoc), true, 'CNY list prices indicate non-RUB currency mismatch');
assert.equal(context.OzonCategoryScanner.detectNonRubCurrency(blankDoc), false, 'RUB list prices must not trigger non-RUB currency mismatch');
const cnySideLo = makeEl({ tag: 'INPUT' }), cnySideHi = makeEl({ tag: 'INPUT' });
cnySideLo.value = '100'; cnySideHi.value = '500';
const cnySidebarGroup = makeEl({ text: '价格 ⓘ\n¥ 100 - ¥ 500', children: [cnySideLo, cnySideHi] });
cnySidebarGroup.querySelectorAll = s => s.includes('input[type="text"]') ? [cnySideLo, cnySideHi] : [];
const cnySidebarDoc = { querySelectorAll: s => s.includes('input[type="text"]') ? [cnySideLo, cnySideHi] : [] };
assert.equal(context.OzonCategoryScanner.detectNonRubCurrency(cnySidebarDoc), true, 'sidebar CNY price group triggers non-RUB currency mismatch');
const rubReadResult = reader.read('https://www.ozon.ru/category/demo-123/', { minPrice: 100, fxRate: 12 }, rubList);
assert.equal(rubReadResult.products.length, 1);
assert.equal(rubReadResult.products[0].sku, '1979786266');
assert.equal(rubReadResult.products[0].price, '1 480 ₽');

// V1.67: CNY pagePrice confirmation & mismatch detection + scroll card pruning + force pagination with pending>0.
const cnyValLo = makeEl({ tag: 'INPUT' }), cnyValHi = makeEl({ tag: 'INPUT' });
cnyValLo.value = '100'; cnyValHi.value = '500';
const cnyValGroup = makeEl({ text: '价格 ⓘ\n¥ 100 - ¥ 500', children: [cnyValLo, cnyValHi] });
cnyValGroup.querySelectorAll = s => s.includes('input[type="text"]') ? [cnyValLo, cnyValHi] : [];
const cnyConfirmDoc = { querySelectorAll: s => s.includes('input[type="text"]') ? [cnyValLo, cnyValHi] : [] };
assert.equal(context.OzonCategoryScanner.confirmPagePrice(cnyConfirmDoc, { pageMinCny: 100, pageMaxCny: 500 }), true, 'CNY sidebar filter confirms CNY pagePrice');
assert.equal(context.OzonCategoryScanner.detectCurrencyMismatch(cnyConfirmDoc, { pageMinCny: 100, pageMaxCny: 500 }), false);
assert.equal(context.OzonCategoryScanner.confirmPagePrice(blankDoc, { pageMinCny: 100, pageMaxCny: 500 }), false, 'RUB page rejects CNY pagePrice');
assert.equal(context.OzonCategoryScanner.detectCurrencyMismatch(blankDoc, { pageMinCny: 100, pageMaxCny: 500 }), true, 'RUB page reports currency mismatch when CNY expected');

// Scroll card pruning: off-screen observed card images get blanked while pending & visible cards stay intact.
const makePruneImg = (initial) => {
  const attrs = { src: initial, srcset: initial + ' 2x', 'data-src': initial };
  return {
    src: initial,
    getAttribute: k => attrs[k] ?? '',
    setAttribute: (k, v) => { attrs[k] = v; },
    removeAttribute: k => { delete attrs[k]; },
  };
};
const offObsImg = makePruneImg('https://cdn.example/obs.jpg');
const offPendingImg = makePruneImg('https://cdn.example/pending.jpg');
const onViewImg = makePruneImg('https://cdn.example/view.jpg');
const makePruneCard = (sku, img, rectBottom) => {
  const link = makeEl({ tag: 'A', href: `https://www.ozon.ru/product/item-${sku}/`, text: `item-${sku}` });
  const attrs = {};
  let cardEl;
  link.closest = sel => sel === '[data-ozon-pruned="1"]' && attrs['data-ozon-pruned'] === '1' ? cardEl : null;
  cardEl = makeEl({ text: `SKU：${sku}`, children: [link, img] });
  cardEl.style = {};
  cardEl.getBoundingClientRect = () => ({ width: 200, height: 320, bottom: rectBottom });
  cardEl.getAttribute = k => attrs[k] ?? '';
  cardEl.setAttribute = (k, v) => { attrs[k] = v; };
  cardEl.querySelectorAll = s => s.includes('a[href*="/product/"]') ? [link] : s.includes('img') ? [img] : [];
  return cardEl;
};
const cOffObs = makePruneCard('77001', offObsImg, -2200);
const cOffPending = makePruneCard('77002', offPendingImg, -2200);
const cOnView = makePruneCard('77003', onViewImg, 300);
const pruneList = makeEl({ widget: 'tileGridDesktop', children: [cOffObs, cOffPending, cOnView] });
pruneList.querySelectorAll = s => s.includes('a[href*="/product/"]') ? [...cOffObs.querySelectorAll(s), ...cOffPending.querySelectorAll(s), ...cOnView.querySelectorAll(s)] : [];
const prunedCount = context.OzonCategoryScanner.pruneScrolledCards(pruneList, new Set(['77001', '77002', '77003']), new Set(['77002']));
assert.equal(prunedCount, 1, 'only far-above-viewport observed & non-pending card is pruned');
assert.match(offObsImg.src, /^data:image\/gif;base64,/);
assert.equal(cOffObs.getAttribute('data-ozon-pruned'), '1');
assert.equal(cOffObs.style.contentVisibility, 'hidden');
assert.equal(offPendingImg.src, 'https://cdn.example/pending.jpg');
assert.equal(onViewImg.src, 'https://cdn.example/view.jpg');

// Scroll count alone must not force a page switch with unresolved ERP.
const readyFillerEl = card('66000', 'ready-filler', '无标签');
const pendingCardEl = makeEl({
  text: '100,00 ¥\n毛子ERP\nSKU：66001\n月销量：加载中',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/p-66001/', text: 'pending-item' })],
});
const forceList = makeEl({ widget: 'tileGridDesktop', children: [readyFillerEl, pendingCardEl] });
reported.length = 0;
bg.scrollY = 0;
bg.document.documentElement.scrollHeight = 200000;
bg.location.href = 'https://www.ozon.ru/category/demo-123/';
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [forceList] : s.includes('rel="next"') ? [nextPage2] : [];
bg.chrome.runtime.sendMessage = (m, cb) => { reported.push(m); cb({ ok: true }); };
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'force-1', categoryUrl: bg.location.href }, {}, () => {});
await new Promise(setImmediate);
for (let i = 0; i < 80 && !reported.some(m => m.type === 'categoryPageDone'); i++) {
  fakeNow += 2000;
  wake('force-1');
  await new Promise(setImmediate);
}
assert.equal(reported.some(m=>m.type==='categoryPageDone'),false,'unresolved ERP remains on this page despite >65 scrolls');
backgroundListener({type:'categoryScanStop',batchId:'hidden-b',attemptId:'force-1'},{},()=>{});

// V1.69: Chinese pagination ('下一页'), exact numeric page link ('2'), no blind Page-1 memory_recycle on scroll count, and fastSkip.
const cnNext = makeEl({ tag: 'A', href: 'https://www.ozon.ru/category/demo-123/?page=2', text: '下一页' });
const numNext2 = makeEl({ tag: 'A', href: 'https://www.ozon.ru/category/demo-123/?page=2', text: '2' });
const numWrong3 = makeEl({ tag: 'A', href: 'https://www.ozon.ru/category/demo-123/?page=3', text: '3' });
context.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [mainList] : s.includes('rel="next"') ? [cnNext] : [];
assert.equal(reader.next('https://www.ozon.ru/category/demo-123/'), cnNext.href, 'recognizes Chinese 下一页');
context.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [mainList] : s.includes('rel="next"') ? [numWrong3, numNext2] : [];
assert.equal(reader.next('https://www.ozon.ru/category/demo-123/'), numNext2.href, 'recognizes exact numeric page+1 link');

// High scroll count without next-page link and normal memory must NOT fire memory_recycle.
reported.length = 0;
bg.scrollY = 0;
bg.document.hidden = true;
bg.document.documentElement.scrollHeight = 500000;
bg.location.href = 'https://www.ozon.ru/category/demo-123/';
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [forceList] : [];
bg.chrome.runtime.sendMessage = (m, cb) => { reported.push(m); cb({ ok: true }); };
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'no-blind-recycle', categoryUrl: bg.location.href }, {}, () => {});
await new Promise(setImmediate);
for (let i = 0; i < 175 && !reported.some(m => m.type === 'categoryPageDone'); i++) {
  fakeNow += 2000;
  wake('no-blind-recycle');
  await new Promise(setImmediate);
}
assert.equal(reported.some(m => m.type === 'categoryPageDone' && m.reason === 'memory_recycle'), false, 'must not trigger memory_recycle merely on scroll count');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'no-blind-recycle' }, {}, () => {});

// Foreground fast-skip on already-observed viewport cards uses 0.75x viewport step and 700ms settle.
reported.length = 0;
timers.clear();
let scrollSteps = [];
bg.scrollBy = (_x, y) => { scrollSteps.push(y); bg.scrollY += y; };
bg.scrollY = 0;
bg.document.hidden = false;
bg.innerHeight = 800;
bg.document.documentElement.scrollHeight = 100000;
const fastCard = makeEl({
  text: '选品标签： 符合要求\n100,00 ¥\n毛子ERP\nrFBS佣金：10%\nSKU：88001\n月销量：20\n发货模式：FBS\n长宽高：10×10×10\n重量：500g',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/p-88001/', text: 'fast-item' })],
});
const fastList = makeEl({ widget: 'tileGridDesktop', children: [fastCard] });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [fastList] : [];
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'fast-skip-1', categoryUrl: bg.location.href, observedSkus: ['88001'], settledPositiveSkus: ['88001'] }, {}, () => {});
await new Promise(setImmediate);
assert.equal(scrollSteps[0], 600, 'fastSkip scrolls 0.75x innerHeight (600px for 800px height)');
let lastTimer = [...timers.values()].at(-1);
assert.equal(lastTimer?.ms, context.OzonCategoryScanner.FAST_SKIP_SETTLE_MS, 'fastSkip waits 700ms');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'fast-skip-1' }, {}, () => {});

// V1.74: Off-screen observed card only (no cards inside viewport) must NOT fastSkip.
reported.length = 0;
timers.clear();
scrollSteps = [];
bg.scrollY = 0;
const offscreenCard = makeEl({
  text: '选品标签： 符合要求\n100,00 ¥\n毛子ERP\nrFBS佣金：10%\nSKU：88002\n月销量：20\n发货模式：FBS\n长宽高：10×10×10\n重量：500g',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/p-88002/', text: 'offscreen-item' })],
});
offscreenCard.children[0].getBoundingClientRect = () => ({ width: 200, height: 100, top: 1200, bottom: 1300 });
const offscreenList = makeEl({ widget: 'tileGridDesktop', children: [offscreenCard] });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [offscreenList] : [];
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'no-fast-offscreen', categoryUrl: bg.location.href, observedSkus: ['88002'] }, {}, () => {});
await new Promise(setImmediate);
assert.equal(scrollSteps[0], 480, 'empty viewport uses normal 0.60x scroll instead of fastSkip');
lastTimer = [...timers.values()].at(-1);
assert.equal(lastTimer?.ms, 1600, 'empty viewport uses normal foreground settle');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'no-fast-offscreen' }, {}, () => {});

// V1.74: Mixed page (red-label + no-label + delayed ERP) waits in place at 500ms until delayed ERP renders, then scrolls.
reported.length = 0;
timers.clear();
scrollSteps = [];
bg.scrollY = 0;
let delayedReady = false;
const makeDelayedCard = () => makeEl({
  text: delayedReady
    ? '选品标签： 符合要求\n200,00 ¥\n毛子ERP\nrFBS佣金：10%\nSKU：89003\n月销量：30\n发货模式：FBS\n长宽高：10×10×10\n重量：500g'
    : '200,00 ¥\n毛子ERP\nSKU：89003\n月销量：加载中',
  children: [
    makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/p-89003/', text: 'delayed-item' }),
    ...(delayedReady ? [makeEl({ text: '毛子ERP\n选品标签： 符合要求', children: [makeEl({ text: '选品标签： 符合要求' })] })] : []),
  ],
});
const mixRed = card('89001', 'mix-red', '选品标签： 符合要求');
const mixNoLabel = card('89002', 'mix-no', '选品标签： 不符合要求');
const viewportWaitList = () => makeEl({ widget: 'tileGridDesktop', children: [mixRed, mixNoLabel, makeDelayedCard()] });
let activeViewportList = viewportWaitList();
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [activeViewportList] : [];
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'viewport-wait-1', categoryUrl: bg.location.href }, {}, () => {});
await new Promise(setImmediate);
assert.equal(scrollSteps.length, 0, 'scanner waits in place when viewport has unready Maozi ERP card');
assert.equal([...timers.values()].at(-1)?.ms, context.OzonCategoryScanner.VIEWPORT_POLL_MS, 'viewport wait polls at 500ms');
delayedReady = true;
activeViewportList = viewportWaitList();
fakeNow += 600;
wake('viewport-wait-1');
await new Promise(setImmediate);
assert.equal(scrollSteps.length, 1, 'scanner scrolls immediately after delayed viewport ERP loads');
assert.ok(reported.flatMap(m => m.products || []).some(p => p.sku === '89003'), 'delayed SKU 89003 is captured once ERP finishes loading');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'viewport-wait-1' }, {}, () => {});

// V1.74: Viewport wait times out cleanly after VIEWPORT_ERP_MAX_WAIT_MS without permanently stalling, and revisitPendingOnly finishes cleanly.
reported.length = 0;
timers.clear();
scrollSteps = [];
bg.scrollY = 0;
delayedReady = false;
const timeoutList = makeEl({ widget: 'tileGridDesktop', children: [mixNoLabel, makeDelayedCard()] });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [timeoutList] : [];
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'viewport-timeout-1', categoryUrl: bg.location.href }, {}, () => {});
await new Promise(setImmediate);
assert.equal(scrollSteps.length, 0);
fakeNow += context.OzonCategoryScanner.VIEWPORT_ERP_MAX_WAIT_MS + 100;
wake('viewport-timeout-1');
await new Promise(setImmediate);
assert.equal(scrollSteps.length, 1, 'viewport wait advances after VIEWPORT_ERP_MAX_WAIT_MS timeout');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'viewport-timeout-1' }, {}, () => {});

// V1.74: revisitPendingOnly mode completes with pending_revisit_done as soon as pending resolves, and returns remaining pendingSkus if unresolved.
reported.length = 0;
bg.scrollY = 0;
delayedReady = true;
const revisitOkList = makeEl({ widget: 'tileGridDesktop', children: [makeDelayedCard()] });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [revisitOkList] : [];
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'revisit-ok', categoryUrl: bg.location.href, revisitPendingOnly: true }, {}, () => {});
await new Promise(setImmediate);
const revisitDoneOk = reported.find(m => m.type === 'categoryPageDone');
assert.equal(revisitDoneOk?.reason, 'pending_revisit_done');
assert.equal(revisitDoneOk?.complete, true);
assert.deepEqual(Array.from(revisitDoneOk?.pendingSkus || []), []);

// V1.76: Deep-page revisitPendingOnly (>45 scrolls) uses safe fastSkip across observed rows and still captures deep delayed red-label SKUs.
reported.length = 0;
timers.clear();
const deepSteps = [];
bg.scrollBy = (_x, y) => { deepSteps.push(y); bg.scrollY += y; };
bg.scrollY = 0;
bg.innerHeight = 800;
bg.document.hidden = false;
bg.document.documentElement.scrollHeight = 100000;
const observedFiller = card('89010', 'seen-filler', '符合要求');
const deepRedCard = screenshotCard('89011', 'deep-red');
const shallowOnlyList = makeEl({ widget: 'tileGridDesktop', children: [observedFiller] });
const deepHitList = makeEl({ widget: 'tileGridDesktop', children: [observedFiller, deepRedCard] });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [bg.scrollY >= 38000 ? deepHitList : shallowOnlyList] : [];
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'revisit-deep', categoryUrl: bg.location.href, observedSkus: ['89010'], settledPositiveSkus: ['89010'], pendingSkus: ['89011'], revisitPendingOnly: true }, {}, () => {});
await new Promise(setImmediate);
assert.equal(deepSteps[0], 600, 'revisit uses 0.75x fastSkip on observed-only viewports without target pending');
for (let i = 0; i < 65 && !reported.some(m => m.type === 'categoryPageDone'); i++) {
  fakeNow += 1000;
  wake('revisit-deep');
  await new Promise(setImmediate);
}
assert.ok(deepSteps.length >= 50, `expected >45 scrolls before hitting deep item (got ${deepSteps.length})`);
assert.ok(reported.flatMap(m => m.products || []).some(p => p.sku === '89011'), 'captures deep red-label SKU past 45 scrolls');
const revisitDeepDone = reported.find(m => m.type === 'categoryPageDone');
assert.equal(revisitDeepDone?.reason, 'pending_revisit_done');
assert.equal(revisitDeepDone?.complete, true);
assert.deepEqual(Array.from(revisitDeepDone?.pendingSkus || []), []);

// V1.77-1: Whole-viewport 0 Maozi ERP ready stays in place past VIEWPORT_ERP_MAX_WAIT_MS and pauses cleanly with erp_not_loading at WHOLE_VIEWPORT_ERP_PAUSE_MS.
reported.length = 0;
timers.clear();
scrollSteps = [];
bg.scrollBy = (_x, y) => { scrollSteps.push(y); bg.scrollY += y; };
bg.scrollY = 0;
bg.document.hidden = false;
const unreadyA = makeEl({
  text: '150,00 ¥\n毛子ERP\nSKU：91001\n月销量：加载中',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/p-91001/', text: 'unready-a' })],
});
const unreadyB = makeEl({
  text: '160,00 ¥\n毛子ERP\nSKU：91002\n月销量：加载中',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/p-91002/', text: 'unready-b' })],
});
const zeroErpList = makeEl({ widget: 'tileGridDesktop', children: [unreadyA, unreadyB] });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [zeroErpList] : [];
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'zero-erp-pause', categoryUrl: bg.location.href }, {}, () => {});
await new Promise(setImmediate);
assert.equal(scrollSteps.length, 0);
fakeNow += context.OzonCategoryScanner.VIEWPORT_ERP_MAX_WAIT_MS + 1000;
wake('zero-erp-pause');
await new Promise(setImmediate);
assert.equal(scrollSteps.length, 0, 'whole-viewport 0-ERP stall must NOT scroll after 8s single-card timeout');
assert.equal(reported.some(m => m.type === 'categoryPageDone'), false, 'still waiting before WHOLE_VIEWPORT_ERP_PAUSE_MS');
fakeNow += context.OzonCategoryScanner.WHOLE_VIEWPORT_ERP_PAUSE_MS;
wake('zero-erp-pause');
await new Promise(setImmediate);
assert.equal(scrollSteps.length, 0, 'whole-viewport 0-ERP stall never scrolls blindly before pausing');
const zeroErpDone = reported.find(m => m.type === 'categoryPageDone');
assert.equal(zeroErpDone?.reason, 'erp_not_loading');
assert.equal(zeroErpDone?.complete, false);
assert.deepEqual(Array.from(zeroErpDone?.pendingSkus || []).sort(), ['91001', '91002']);

// V1.77-2: Cumulative viewport waits beyond 600 polls never disable waiting on subsequent cards.
reported.length = 0;
timers.clear();
scrollSteps = [];
bg.scrollY = 0;
let pollScreenReady = false;
let currentPairIndex = 0;
const makeScreenPair = (idx, ready) => [
  card(String(92000 + idx * 2), `ready-${idx}`, '选品标签： 不符合要求'),
  makeEl({
    text: ready
      ? `选品标签： 不符合要求\n200,00 ¥\n毛子ERP\nrFBS佣金：10%\nSKU：${92001 + idx * 2}\n月销量：20\n发货模式：FBS\n长宽高：10×10×10\n重量：500g`
      : `200,00 ¥\n毛子ERP\nSKU：${92001 + idx * 2}\n月销量：加载中`,
    children: [makeEl({ tag: 'A', href: `https://www.ozon.ru/product/p-${92001 + idx * 2}/`, text: `delayed-${idx}` })],
  }),
];
const pollListEl = makeEl({ widget: 'tileGridDesktop', children: [] });
const updatePollList = (idx, ready) => {
  pollListEl.children = makeScreenPair(idx, ready);
  pollListEl.children.forEach(c => { c.parentElement = pollListEl; });
};
updatePollList(0, false);
bg.location.href = 'https://www.ozon.ru/category/demo-123/?page=1000';
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [pollListEl] : [];
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'no-600-cap', categoryUrl: bg.location.href }, {}, () => {});
await new Promise(setImmediate);
for (let k = 0; k < 45; k++) {
  for (let p = 0; p < 15; p++) {
    updatePollList(k, p === 14);
    fakeNow += 500;
    wake('no-600-cap');
    await new Promise(setImmediate);
  }
  fakeNow += 1600;
  wake('no-600-cap');
  await new Promise(setImmediate);
}
assert.ok(scrollSteps.length >= 45, 'completed >610 viewport waits (45 screens * 14 waits) without disabling wait');
updatePollList(999, false);
const scrollsBefore611 = scrollSteps.length;
fakeNow += 1000;
wake('no-600-cap');
await new Promise(setImmediate);
fakeNow += 500;
wake('no-600-cap');
await new Promise(setImmediate);
assert.equal(scrollSteps.length, scrollsBefore611, 'still waits on delayed card even after >610 cumulative viewport polls');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'no-600-cap' }, {}, () => {});
bg.location.href = 'https://www.ozon.ru/category/demo-123/';

// V1.77-3: Observed-only catch-up fastSkip works even when off-screen pending.size > 0, and brakes cleanly on unobserved card.
reported.length = 0;
timers.clear();
scrollSteps = [];
bg.scrollY = 0;
bg.innerHeight = 800;
bg.document.hidden = false;
let catchupScreen = 'observed';
const observedOnlyCard = card('93001', 'seen-only', '符合要求');
const freshUnobservedCard = card('93002', 'fresh-item', '符合要求');
const catchupObservedList = makeEl({ widget: 'tileGridDesktop', children: [observedOnlyCard] });
const catchupFreshList = makeEl({ widget: 'tileGridDesktop', children: [freshUnobservedCard] });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [catchupScreen === 'observed' ? catchupObservedList : catchupFreshList] : [];
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'catchup-fast', categoryUrl: bg.location.href, observedSkus: ['93001'], settledPositiveSkus: ['93001'], pendingSkus: ['99999'] }, {}, () => {});
await new Promise(setImmediate);
assert.equal(scrollSteps[0], 600, 'catch-up fastSkip uses 0.75x scroll step even when off-screen pending.size > 0');
assert.equal([...timers.values()].at(-1)?.ms, context.OzonCategoryScanner.FAST_SKIP_SETTLE_MS);
catchupScreen = 'fresh';
fakeNow += 800;
wake('catchup-fast');
await new Promise(setImmediate);
assert.equal(scrollSteps[1], 480, 'catch-up brakes immediately to normal 0.60x scroll when an unobserved card enters viewport');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'catchup-fast' }, {}, () => {});

// V1.77-4: Mounted HUD Pause button immediately cancels local scrolling before background replies, and keeps error visible on failure.
let mockPauseCb = null;
let hudSkipSegment = false;
const listenersByKey = new Map();
const nodesByAttr = new Map();
const fakeHost = { style: {}, offsetWidth: 304, offsetHeight: 220, getBoundingClientRect: () => ({ left: 18, top: 18 }), appendChild() {} };
fakeHost.attachShadow = () => fakeHost;
const makeHudNode = (key) => ({
  textContent: '', hidden: false, disabled: false,
  classList: { _s: new Set(), toggle(c, v) { if (v) this._s.add(c); else this._s.delete(c); }, contains(c) { return this._s.has(c); } },
  addEventListener(ev, fn) { if (key) listenersByKey.set(`${key}:${ev}`, fn); }
});
const hudBox = {
  innerHTML: '',
  querySelector(sel) {
    const k = sel.match(/data-chud="([^"]+)"/)?.[1];
    if (!k) return null;
    if (!nodesByAttr.has(k)) nodesByAttr.set(k, makeHudNode(k));
    return nodesByAttr.get(k);
  }
};
const hudDoc = {
  hidden: false,
  documentElement: { scrollHeight: 100000, appendChild() {} },
  getElementById: () => null,
  createElement: (tag) => tag === 'section' ? hudBox : fakeHost,
  querySelectorAll: s => s.includes('tileGridDesktop') ? [catchupObservedList] : s.includes('a[href*="/product/"]') ? catchupObservedList.querySelectorAll('a[href*="/product/"]') : [],
  querySelector: () => null,
  addEventListener() {}, removeEventListener() {}
};
const hudTimers = new Map();
let hudTid = 0, hudListener, hudScrollCount = 0;
const hudCtx = {
  URL, Date: ClockDate, location: { href: 'https://www.ozon.ru/category/demo-123/' }, innerHeight: 800, scrollY: 0,
  document: hudDoc, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
  scrollBy() { hudScrollCount++; }, scrollTo() {},
  setTimeout(fn, ms) { const id = ++hudTid; hudTimers.set(id, { fn, ms }); return id; },
  clearTimeout(id) { hudTimers.delete(id); },
  chrome: {
    runtime: {
      onMessage: { addListener(fn) { hudListener = fn; } },
      sendMessage(m, cb) {
        if (m.type === 'categoryPause') { mockPauseCb = cb; return; }
        if (m.type === 'categorySkipSegment') { hudSkipSegment = true; cb?.({ ok: true }); return; }
        cb?.({ ok: true, hud: { batchId: 'b-hud', status: 'running', pageNum: 1, observed: 1, qualified: 0, targetCount: 10, pending: 0 } });
      }
    }
  }
};
hudCtx.globalThis = hudCtx;
for (const src of [scannerCore, categoryCore, categoryScanner]) vm.runInNewContext(src, hudCtx);
hudListener({ type: 'categoryScanStart', batchId: 'b-hud', attemptId: 'hud-1', categoryUrl: hudCtx.location.href, skuOutcomes: { '93001': 'accepted' }, hud: { batchId: 'b-hud', status: 'running', priceSegment: { index: 0, total: 2, min: 0, max: 1000, currency: 'RUB' } } }, {}, () => {});
await new Promise(setImmediate);
assert.equal(nodesByAttr.get('skipSegment').hidden, false, 'price-segment skip action is visible while a price segment is active');
assert.equal(observedOnlyCard.children[0].getAttribute('data-ozon-sku-outcome'), 'accepted', 'authoritative accepted outcome appears on the matching product link');
assert.equal(observedOnlyCard.children[0].getAttribute('data-ozon-sku-outcome-label'), '已采集');
assert.equal(hudScrollCount, 1);
assert.equal(hudTimers.size, 1);
listenersByKey.get('pauseResume:click')();
assert.equal(hudTimers.size, 0, 'clicking HUD Pause immediately cancels scheduled scroll timer before background reply');
assert.equal(nodesByAttr.get('status').textContent, '正在暂停…');
mockPauseCb({ ok: false, error: '后台拒绝测试错误' });
assert.equal(nodesByAttr.get('status').textContent, '后台拒绝测试错误', 'HUD error stays visible when background rejects');
assert.equal(nodesByAttr.get('status').classList.contains('warn'), true);
listenersByKey.get('skipSegment:click')();
assert.equal(hudSkipSegment, true, 'price-segment skip action sends categorySkipSegment');
hudListener({ type: 'categoryHudUpdate', hud: { batchId: 'b-hud', status: 'paused', message: '已暂停：等待价格筛选器确认' } }, {}, () => {});
assert.equal(nodesByAttr.get('status').textContent, '已暂停：等待价格筛选器确认', 'paused HUD preserves the actual background message');
hudListener({ type: 'categoryScanStart', batchId: 'b-hud-next', attemptId: 'hud-2', categoryUrl: hudCtx.location.href, skuOutcomes: {}, hud: { batchId: 'b-hud-next', status: 'running' } }, {}, () => {});
assert.equal(observedOnlyCard.children[0].getAttribute('data-ozon-sku-outcome'), null, 'a different batch cannot inherit old acceptance badges');
hudListener({ type: 'categoryScanStop', batchId: 'b-hud-next', attemptId: 'hud-2' }, {}, () => {});

// Infinite scroll may inspect hundreds of distinct products without a page switch.
reported.length = 0;
timers.clear();
bg.scrollY = 0;
bg.document.hidden = false;
bg.document.documentElement.scrollHeight = 100000;
bg.scrollBy = (_x, y) => { bg.scrollY += y; };
bg.location.href = 'https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=13500';
const syntheticCardsBatch1 = Array.from({ length: 504 }, (_, idx) => card(String(95000 + idx), `china-${idx}`, '选品标签： 不符合要求'));
const syntheticList = makeEl({ widget: 'tileGridDesktop', children: syntheticCardsBatch1.slice(0, 24) });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [syntheticList] : [];
bg.chrome.runtime.sendMessage = (m, cb) => { reported.push(m); cb({ ok: true }); };
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'syn-p1', categoryUrl: bg.location.href }, {}, () => {});
await new Promise(setImmediate);
assert.equal(reported.some(m => m.type === 'categoryPageDone'), false, 'must NOT paginate immediately on first pass');
for (let i = 1; i <= 25 && !reported.some(m => m.type === 'categoryPageDone'); i++) {
  const nextSlice = syntheticCardsBatch1.slice(i * 20, i * 20 + 24);
  if (nextSlice.length) { syntheticList.children = nextSlice; nextSlice.forEach(c => { c.parentElement = syntheticList; }); }
  fakeNow += 1700;
  wake('syn-p1');
  await new Promise(setImmediate);
}
assert.equal(reported.some(m=>m.type==='categoryPageDone'),false,'500 discovered and checked SKUs do not trigger a synthetic switch mid-page');
bg.document.documentElement.scrollHeight=bg.scrollY+bg.innerHeight;
for(let i=0;i<5;i++){fakeNow+=4000;wake('syn-p1');await new Promise(setImmediate);}
assert.equal(reported.some(m=>m.type==='categoryPageDone'),false,'slow infinite-scroll response gets the full bottom wait');
const lateBottomCard=card('95504','late-bottom','选品标签： 不符合要求');lateBottomCard.parentElement=syntheticList;syntheticList.children.push(lateBottomCard);
fakeNow+=4000;wake('syn-p1');await new Promise(setImmediate);
for(let i=0;i<5;i++){fakeNow+=4000;wake('syn-p1');await new Promise(setImmediate);}
assert.equal(reported.some(m=>m.type==='categoryPageDone'),false,'new SKU at unchanged document height resets the bottom wait');
for(let i=0;i<12&&!reported.some(m=>m.type==='categoryPageDone');i++){fakeNow+=4000;wake('syn-p1');await new Promise(setImmediate);}
const synDone1 = reported.find(m => m.type === 'categoryPageDone');
assert.equal(synDone1?.reason, 'next_page_available', 'only a sustained no-growth bottom permits a synthetic next-page probe');
assert.equal(synDone1?.nextUrl, 'https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=13500&page=2');
assert.equal(synDone1?.syntheticPagination, true);
assert.equal(synDone1?.pageMetrics?.trigger,'stable_bottom_next');
assert.equal(synDone1?.pageMetrics?.newSkus,505);
assert.equal(synDone1?.pageMetrics?.newChecked,505);

// A repeated synthetic page is not reliable evidence that the category ended.
reported.length = 0;
timers.clear();
bg.scrollY = 0;
bg.document.documentElement.scrollHeight = 600;
bg.location.href = 'https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=13500&page=2';
backgroundListener({
  type: 'categoryScanStart',
  batchId: 'hidden-b',
  attemptId: 'syn-p2-dup',
  categoryUrl: bg.location.href,
  syntheticPage: true,
  previousPageSkus: [...syntheticCardsBatch1.map((_, idx) => String(95000 + idx)),'95504'],
  observedSkus: [...syntheticCardsBatch1.map((_, idx) => String(95000 + idx)),'95504'],
}, {}, () => {});
await new Promise(setImmediate);
assert.equal(reported.some(m => m.type === 'categoryPageDone'), false, 'must NOT terminate on first sample before confirmed stable bottom');
for (let i = 0; i < 15 && !reported.some(m => m.type === 'categoryPageDone'); i++) {
  fakeNow += 4000;
  wake('syn-p2-dup');
  await new Promise(setImmediate);
}
const synDoneDup = reported.find(m => m.type === 'categoryPageDone');
assert.equal(synDoneDup?.complete, false, 'repeated bottom pauses rather than declaring completion');
assert.equal(synDoneDup?.reason, 'catalog_boundary_unconfirmed');
assert.equal(synDoneDup?.pageMetrics?.trigger,'repeat_boundary');
assert.ok(synDoneDup?.pageMetrics?.repeatSkus>0);
bg.document.documentElement.scrollHeight = 100000;

// V1.78-3: Synthetic page=5 redirected back to page=1 terminates category as visible_catalog_end rather than wrong_category_page.
reported.length = 0;
bg.location.href = 'https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=13500';
backgroundListener({
  type: 'categoryScanStart',
  batchId: 'hidden-b',
  attemptId: 'syn-bounce',
  categoryUrl: 'https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=13500&page=5',
  syntheticPage: true,
}, {}, () => {});
await new Promise(setImmediate);
const synBounceDone = reported.find(m => m.type === 'categoryPageDone');
assert.equal(synBounceDone?.complete, true);
assert.equal(synBounceDone?.reason, 'visible_catalog_end');

// V1.80-1 (Codex Scenario 2): Synthetic empty page stays patient past 8s (>12 polls) and captures delayed list; 30 polls pauses cleanly as catalog_list_unavailable (NOT visible_catalog_end).
reported.length = 0;
timers.clear();
bg.location.href = 'https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=13500&page=6';
bg.document.querySelectorAll = () => [];
backgroundListener({
  type: 'categoryScanStart',
  batchId: 'hidden-b',
  attemptId: 'syn-slow-list',
  categoryUrl: bg.location.href,
  syntheticPage: true,
}, {}, () => {});
await new Promise(setImmediate);
for (let i = 0; i < 12; i++) {
  fakeNow += 1050;
  wake('syn-slow-list');
  await new Promise(setImmediate);
}
assert.equal(reported.some(m => m.type === 'categoryPageDone'), false, 'synthetic page loading >12s (>8s) must NOT finish prematurely as catalog end');
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [mainList] : [];
fakeNow += 1050;
wake('syn-slow-list');
await new Promise(setImmediate);
assert.ok(reported.some(m => m.type === 'categorySample' && (m.products || []).some(p => p.sku === '10001')), 'captures products when synthetic page list arrives after 12s');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'syn-slow-list' }, {}, () => {});

reported.length = 0;
timers.clear();
bg.document.querySelectorAll = () => [];
backgroundListener({
  type: 'categoryScanStart',
  batchId: 'hidden-b',
  attemptId: 'syn-timeout-list',
  categoryUrl: bg.location.href,
  syntheticPage: true,
}, {}, () => {});
await new Promise(setImmediate);
for (let i = 0; i < 32 && !reported.some(m => m.type === 'categoryPageDone'); i++) {
  fakeNow += 1050;
  wake('syn-timeout-list');
  await new Promise(setImmediate);
}
const synTimeoutDone = reported.find(m => m.type === 'categoryPageDone');
assert.equal(synTimeoutDone?.complete, false, 'empty list past 30 polls must pause instead of marking catalog complete');
assert.equal(synTimeoutDone?.reason, 'catalog_list_unavailable');

// Resumed batch with historical SKUs must not advance by count alone.
reported.length = 0;
timers.clear();
bg.scrollY = 0;
bg.location.href = 'https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=13500&page=2';
const resumePage1Skus = Array.from({ length: 72 }, (_, idx) => String(96000 + idx));
const resumePage2Skus = Array.from({ length: 72 }, (_, idx) => String(96036 + idx));
const resumePage2Cards = resumePage2Skus.map((sku, idx) => card(sku, `resume-p2-${idx}`, '无标签'));
const resumePage2List = makeEl({ widget: 'tileGridDesktop', children: resumePage2Cards });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [resumePage2List] : [];
backgroundListener({
  type: 'categoryScanStart',
  batchId: 'hidden-b',
  attemptId: 'syn-resume-p2',
  categoryUrl: bg.location.href,
  syntheticPage: true,
  previousPageSkus: resumePage1Skus,
  observedSkus: [...resumePage1Skus, ...resumePage2Skus, ...Array.from({ length: 380 }, (_, idx) => String(97000 + idx))],
}, {}, () => {});
await new Promise(setImmediate);
for (let i = 0; i < 10 && !reported.some(m => m.type === 'categoryPageDone'); i++) {
  fakeNow += 1700;
  wake('syn-resume-p2');
  await new Promise(setImmediate);
}
assert.equal(reported.some(m=>m.type==='categoryPageDone'),false,'72 historical SKU overlap does not trigger immediate page switch');
backgroundListener({type:'categoryScanStop',batchId:'hidden-b',attemptId:'syn-resume-p2'},{},()=>{});

// A transient heap spike must not switch pages; sustained pressure recycles
// the original URL rather than guessing a different page number.
reported.length=0;timers.clear();bg.scrollY=0;bg.document.hidden=false;
bg.document.documentElement.scrollHeight=100000;
bg.location.href='https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=13500&page=2';
bg.document.querySelectorAll=s=>s.includes('tileGridDesktop')?[resumePage2List]:[];
const byteMb=1048576;
bg.performance={memory:{usedJSHeapSize:1900*byteMb,jsHeapSizeLimit:2048*byteMb}};
backgroundListener({type:'categoryScanStart',batchId:'hidden-b',attemptId:'memory-pressure',categoryUrl:bg.location.href,observedSkus:resumePage2Skus},{},()=>{});
await new Promise(setImmediate);
assert.equal(reported.some(m=>m.type==='categoryPageDone'),false,'first high-heap sample does not recycle');
bg.performance.memory.usedJSHeapSize=500*byteMb;
fakeNow+=6000;wake('memory-pressure');await new Promise(setImmediate);
assert.equal(reported.some(m=>m.type==='categoryPageDone'),false,'heap recovery cancels the pending pressure decision');
bg.performance.memory.usedJSHeapSize=1900*byteMb;
fakeNow+=2000;wake('memory-pressure');await new Promise(setImmediate);
assert.equal(reported.some(m=>m.type==='categoryPageDone'),false,'new high-heap interval starts from zero');
fakeNow+=6000;wake('memory-pressure');await new Promise(setImmediate);
const pressureDone=reported.find(m=>m.type==='categoryPageDone');
assert.equal(pressureDone?.reason,'memory_recycle');
assert.equal(pressureDone?.nextUrl,undefined,'recycle checkpoints the same page');
assert.equal(pressureDone?.pageMetrics?.trigger,'memory_pressure');
assert.equal(pressureDone?.pageMetrics?.heapUsedMb,1900);
assert.equal(pressureDone?.pageMetrics?.heapLimitMb,2048);
assert.equal(pressureDone?.pageMetrics?.repeatSkus,72);
assert.equal(pressureDone?.pageMetrics?.newSkus,0);
delete bg.performance;

// V1.80-2 (Codex Scenario 1): Whole-card reading zone (top < 0.78h & bottom > 40) excludes bottom-peeking cards without enabling fastSkip,
// retains top-clipped cards with visible ERP panel, preserves per-SKU wait time across gentle scroll, and ignores off-screen preloaded DOM nodes for pagination.
const peekingUnready = makeEl({
  text: '100,00 ¥\nSKU：98101',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/p-98101/', text: 'peeking-card' })],
});
peekingUnready.getBoundingClientRect = () => ({ width: 200, height: 320, top: 700, bottom: 1020 });
peekingUnready.children[0].getBoundingClientRect = () => ({ width: 200, height: 220, top: 700, bottom: 920 });
const peekingList = makeEl({ widget: 'tileGridDesktop', children: [card('98100', 'top-ready', '无标签'), peekingUnready] });
const peekingRead = reader.read('https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=13500', {}, peekingList);
assert.equal(peekingRead.viewportSkus.includes('98101'), true, 'bottom-peeking card stays in viewportSkus to block fastSkip');
assert.equal(peekingRead.viewportUnobservedSkus.includes('98101'), true, 'bottom-peeking card blocks fastSkip');
assert.equal(peekingRead.viewportPendingSkus.includes('98101'), false, 'bottom-peeking card must NOT deadlock in-place ERP wait');

// Card whose top scrolled above 0 while ERP panel bottom=140 remains visible stays inside waitViewportSkus.
const topClippedCard = makeEl({
  text: '100,00 ¥\n毛子ERP\nSKU：98102\n月销量：加载中',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/p-98102/', text: 'clipped-card' })],
});
topClippedCard.getBoundingClientRect = () => ({ width: 200, height: 320, top: -180, bottom: 140 });
topClippedCard.children[0].getBoundingClientRect = () => ({ width: 200, height: 120, top: -180, bottom: -60 });
const clippedRead = reader.read('https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=13500', {}, makeEl({ widget: 'tileGridDesktop', children: [topClippedCard] }));
assert.equal(clippedRead.viewportPendingSkus.includes('98102'), true, 'card with top above viewport and visible ERP bottom=140 remains tracked');

// Gentle scroll keeps per-SKU accumulated wait time rather than resetting to 0s, and does not trigger fastSkip.
reported.length = 0;
timers.clear();
const gentleSteps = [];
bg.scrollY = 0;
bg.innerHeight = 800;
bg.document.hidden = false;
bg.document.documentElement.scrollHeight = 100000;
bg.scrollBy = (_x, y) => { gentleSteps.push(y); bg.scrollY += y; };
const topReadyRow = card('98200', 'ready-row', '无标签');
const slowHeroCard = makeEl({
  text: '150,00 ¥\n毛子ERP\nSKU：98201\n月销量：加载中',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/p-98201/', text: 'slow-hero' })],
});
slowHeroCard.getBoundingClientRect = () => ({ width: 200, height: 320, top: 200, bottom: 520 });
slowHeroCard.children[0].getBoundingClientRect = () => ({ width: 200, height: 180, top: 200, bottom: 380 });
const offscreenPreloaded = Array.from({ length: 80 }, (_, idx) => {
  const el = makeEl({
    text: `150,00 ¥\nSKU：${98300 + idx}`,
    children: [makeEl({ tag: 'A', href: `https://www.ozon.ru/product/p-${98300 + idx}/`, text: `pre-${idx}` })],
  });
  el.getBoundingClientRect = () => ({ width: 200, height: 300, top: 2000, bottom: 2300 });
  el.children[0].getBoundingClientRect = () => ({ width: 200, height: 180, top: 2000, bottom: 2180 });
  return el;
});
const gentleList = makeEl({ widget: 'tileGridDesktop', children: [topReadyRow, slowHeroCard, ...offscreenPreloaded] });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [gentleList] : [];
bg.location.href = 'https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=13500';
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'gentle-wait', categoryUrl: bg.location.href }, {}, () => {});
await new Promise(setImmediate);
assert.equal(gentleSteps.length, 0, 'slow card starts waiting at t=0');
fakeNow += 5000;
// User gently nudges mouse scroll slightly, card shifts from top=200 to top=80 (still in reading zone)
slowHeroCard.getBoundingClientRect = () => ({ width: 200, height: 320, top: 80, bottom: 400 });
slowHeroCard.children[0].getBoundingClientRect = () => ({ width: 200, height: 180, top: 80, bottom: 260 });
wake('gentle-wait');
await new Promise(setImmediate);
assert.equal(gentleSteps.length, 0, 'at 5s wait after gentle nudge, still waiting and NOT fastSkipping');
fakeNow += 3200; // total elapsed for 98201 = 8200ms > 8000ms
wake('gentle-wait');
await new Promise(setImmediate);
assert.equal(gentleSteps[0], 480, 'after total 8.2s retained wait across gentle scroll, advances with normal 480px scroll (NOT 600px fastSkip)');
assert.equal(reported.some(m => m.type === 'categoryPageDone'), false, '80 off-screen preloaded DOM nodes must NOT trigger premature synthetic pagination');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'gentle-wait' }, {}, () => {});

// V1.79-2: HUD hover contrast guard keeps white text on primary blue gradient button.
assert.ok(categoryScanner.includes('button.chud-primary:hover:not(:disabled){color:#fff'), 'HUD primary button hover keeps readable white text');

// V1.81-1: Non-red-label card whose Maozi ERP panel settled with "暂无数据" resolves immediately (0s no_label) without 8s stall or pending pollution.
const noDataNonQualifiedCard = makeEl({
  text: '160,10 ¥\n车灯\n毛子ERP\nrFBS佣金： - -\nSKU：4756276546\n月销量：暂无数据\n发货模式：暂无数据\n长宽高：暂无数据\n重量：暂无数据\n上架时间：2025-10-17(410天)\n跟卖列表：zhenggua...等14个卖家\n跟卖最低价：¥16.01',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/item-4756276546/', text: 'car-lamp-4756276546' })],
});
const noDataRead = reader.read('https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=8678&page=4', {}, makeEl({ widget: 'tileGridDesktop', children: [noDataNonQualifiedCard] }));
assert.equal(noDataRead.observedSkus.includes('4756276546'), true, 'non-qualified 暂无数据 ERP card resolves immediately into observedSkus');
assert.equal(noDataRead.erpReadySkus.includes('4756276546'), true, 'non-qualified 暂无数据 ERP card counts as erpReady');
assert.equal(noDataRead.skuDecisions['4756276546'], 'no_label', 'non-qualified 暂无数据 card records no_label');
assert.equal(noDataRead.pendingSkus.includes('4756276546'), false, 'non-qualified 暂无数据 card must NOT pollute pendingSkus');
assert.equal(noDataRead.viewportPendingSkus.length, 0, 'non-qualified 暂无数据 card must NOT wait in viewportPendingSkus');

reported.length = 0;
timers.clear();
const noDataScrollSteps = [];
bg.scrollY = 0;
bg.innerHeight = 800;
bg.document.hidden = false;
bg.document.documentElement.scrollHeight = 100000;
bg.scrollBy = (_x, y) => { noDataScrollSteps.push(y); bg.scrollY += y; };
bg.location.href = 'https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=8678&page=4';
const noDataLiveList = makeEl({ widget: 'tileGridDesktop', children: [noDataNonQualifiedCard, card('4756276999', 'normal-ready', '选品标签： 不符合要求')] });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [noDataLiveList] : [];
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'v181-nodata-fastpass', categoryUrl: bg.location.href }, {}, () => {});
await new Promise(setImmediate);
assert.equal(noDataScrollSteps.length, 1, 'non-qualified 暂无数据 card scrolls immediately in 0s without 500ms/8s wait');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'v181-nodata-fastpass' }, {}, () => {});

// V1.81-2: Red-label card with "暂无数据" and non-qualified card with blank monthly sales STILL stay pending (strict quality bar preserved).
const qualifiedNoDataCard = makeEl({
  text: '选品标签： 符合要求\n200,00 ¥\n毛子ERP\nrFBS佣金：12%\nSKU：4756276547\n月销量：暂无数据\n发货模式：暂无数据\n长宽高：暂无数据\n重量：暂无数据',
  children: [
    makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/item-4756276547/', text: 'red-nodata-card' }),
    makeEl({ text: '毛子ERP\n选品标签： 符合要求', children: [makeEl({ text: '选品标签： 符合要求' })] }),
  ],
});
const blankMonthlyCard = makeEl({
  text: '160,00 ¥\n毛子ERP\nSKU：4756276548\n月销量：\n发货模式：',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/item-4756276548/', text: 'blank-erp-card' })],
});
const strictRead = reader.read('https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=8678&page=4', {}, makeEl({ widget: 'tileGridDesktop', children: [qualifiedNoDataCard, blankMonthlyCard] }));
assert.equal(strictRead.pendingSkus.includes('4756276547'), true, 'qualified red-label card with 暂无数据 still stays pending');
assert.equal(strictRead.observedSkus.includes('4756276547'), false, 'qualified red-label card with 暂无数据 must NOT pass as observed/no_label');
assert.equal(strictRead.pendingSkus.includes('4756276548'), true, 'blank unsettled ERP fields still stay pending');

// V1.81-3: Page=2 with 65 overlapping known SKUs + 10 brand-new SKUs does NOT prematurely paginate at 72 via legacyCatchupReady.
reported.length = 0;
timers.clear();
bg.scrollY = 0;
bg.document.hidden = false;
bg.document.documentElement.scrollHeight = 100000;
bg.scrollBy = (_x, y) => { bg.scrollY += y; };
bg.location.href = 'https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=8678&page=2';
const p1OverlapSkus = Array.from({ length: 65 }, (_, idx) => String(99100 + idx));
const p2MixedCards = [
  ...p1OverlapSkus.map((sku, idx) => card(sku, `overlap-${idx}`, '无标签')),
  ...Array.from({ length: 10 }, (_, idx) => card(String(99200 + idx), `fresh-${idx}`, '无标签')),
];
const p2MixedList = makeEl({ widget: 'tileGridDesktop', children: p2MixedCards });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [p2MixedList] : [];
backgroundListener({
  type: 'categoryScanStart',
  batchId: 'hidden-b',
  attemptId: 'v181-no-early-catchup',
  categoryUrl: bg.location.href,
  syntheticPage: true,
  previousPageSkus: [...p1OverlapSkus, ...Array.from({ length: 115 }, (_, idx) => String(99300 + idx))],
  observedSkus: [...p1OverlapSkus, ...Array.from({ length: 115 }, (_, idx) => String(99300 + idx))],
}, {}, () => {});
await new Promise(setImmediate);
for (let i = 0; i < 10 && !reported.some(m => m.type === 'categoryPageDone'); i++) {
  fakeNow += 1700;
  wake('v181-no-early-catchup');
  await new Promise(setImmediate);
}
assert.equal(reported.some(m => m.type === 'categoryPageDone'), false, 'page=2 with 10 fresh new SKUs + 65 overlaps must NOT cut early at 72 via legacyCatchupReady');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'v181-no-early-catchup' }, {}, () => {});

// V1.81-4: WeakMap card parse cache invalidates cleanly when card text mutates from loading to qualified.
let mutableReady = false;
const mutableLink = makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/item-998801/', text: 'mutable-card' });
const mutableCard = makeEl({
  text: '220,00 ¥\n毛子ERP\nSKU：998801\n月销量：加载中',
  children: [mutableLink],
});
const mutableList = makeEl({ widget: 'tileGridDesktop', children: [mutableCard] });
const firstCacheRead = reader.read('https://www.ozon.ru/category/demo-123/', {}, mutableList);
assert.equal(firstCacheRead.pendingSkus.includes('998801'), true);
mutableCard.innerText = '选品标签： 符合要求\n220,00 ¥\n毛子ERP\nrFBS佣金：15%\nSKU：998801\n月销量：50\n发货模式：FBS\n长宽高：10×10×10\n重量：300g';
mutableCard.children = [mutableLink, makeEl({ text: '毛子ERP\n选品标签： 符合要求', children: [makeEl({ text: '选品标签： 符合要求' })] })];
mutableCard.children.forEach(c => { c.parentElement = mutableCard; });
mutableReady = true;
const secondCacheRead = reader.read('https://www.ozon.ru/category/demo-123/', {}, mutableList);
assert.equal(secondCacheRead.products.some(p => p.sku === '998801'), mutableReady, 'WeakMap parse cache invalidates on DOM text change and captures qualified product');

// Nested wrappers describe one badge; two independent badge rows remain ambiguous.
const nestedLabel = '选品标签： 符合要求';
const nestedRed = screenshotCard('5468881009', 'inverter');
const nestedRow = makeEl({ text: nestedLabel, children: [makeEl({ text: nestedLabel })] });
nestedRed.children[1] = makeEl({ text: `毛子ERP\n${nestedLabel}`, children: [nestedRow] });
nestedRed.children[1].parentElement = nestedRed;
const nestedList = makeEl({ widget: 'tileGridDesktop', children: [nestedRed] });
assert.equal(reader.read(context.location.href, { minPrice: 100 }, nestedList).skuDecisions['5468881009'], 'eligible', 'one nested badge still identifies the matching product');
const imageLogoCard = screenshotCard('5468881012', 'image-logo');
imageLogoCard.innerText = imageLogoCard.textContent = imageLogoCard.innerText.replace('毛子ERP', 'SKU：5468881012').replace('rFBS佣金 ', 'rFBS佣金：');
imageLogoCard.children[1].innerText = imageLogoCard.children[1].textContent = nestedLabel;
assert.equal(reader.read(context.location.href, {}, makeEl({ widget: 'tileGridDesktop', children: [imageLogoCard] })).skuDecisions['5468881012'], 'eligible', 'explicitly matched ERP SKU supports textual badge even with image-only logo');
const duplicateRows = screenshotCard('5468881010', 'ambiguous-badge');
duplicateRows.children[1] = makeEl({ text: `毛子ERP\n${nestedLabel}\n${nestedLabel}`, children: [makeEl({ text: nestedLabel }), makeEl({ text: nestedLabel })] });
duplicateRows.children[1].parentElement = duplicateRows;
assert.equal(reader.read(context.location.href, {}, makeEl({ widget: 'tileGridDesktop', children: [duplicateRows] })).labelHitSkus.length, 0, 'independent duplicate badge rows are not trusted');

const priorNoLabel = new Set(['5468881009']);
assert.equal(reader.read(context.location.href, { minPrice: 100 }, nestedList, priorNoLabel).products[0]?.sku, '5468881009', 'previous no-label/legacy observed SKU can be collected when a red badge appears');
assert.equal(reader.read(context.location.href, { minPrice: 100 }, nestedList, priorNoLabel, new Set(['5468881009'])).products.length, 0, 'already resolved positive SKU is still skipped');

const delayedRed = screenshotCard('5468881011', 'late-erp');
delayedRed.innerText = delayedRed.textContent = delayedRed.innerText.replace('月销量 24', '月销量 暂无数据');
const delayedRedList = makeEl({ widget: 'tileGridDesktop', children: [delayedRed] });
assert.equal(reader.read(context.location.href, {}, delayedRedList, new Set(['5468881011'])).pendingSkus.includes('5468881011'), true, 'red badge on previously observed SKU reopens incomplete fields');

reported.length=0; timers.clear(); bg.scrollY=0; bg.document.hidden=false;
bg.location.href='https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=8678&page=4';
bg.document.querySelectorAll=s=>s.includes('tileGridDesktop')?[delayedRedList]:[];
backgroundListener({type:'categoryScanStart',batchId:'hidden-b',attemptId:'late-red-reopen',categoryUrl:bg.location.href,observedSkus:['5468881011']},{},()=>{});
await new Promise(setImmediate);
const reopenedReport=reported.find(m=>m.type==='categorySample');
assert.ok(reopenedReport.reopenedSkus.includes('5468881011')&&reopenedReport.pendingSkus.includes('5468881011'),'runner reports reopened red SKU for durable review');
delayedRed.innerText=delayedRed.textContent=delayedRed.innerText.replace('月销量 暂无数据','月销量 24');
fakeNow+=1000;wake('late-red-reopen');await new Promise(setImmediate);
assert.ok(reported.flatMap(m=>m.products||[]).some(p=>p.sku==='5468881011'),'runner captures later-complete red SKU even if it was observed before');
backgroundListener({type:'categoryScanStop',batchId:'hidden-b',attemptId:'late-red-reopen'},{},()=>{});

// V1.84: Visual red badge detection (custom label text + HSV red background), shadowRoot ERP panel, 3s no-label stability window, incomplete candidate capture, and bottom 400px recheck.
const visualBgMap = new WeakMap();
const prevGetComputedStyle = context.getComputedStyle;
context.getComputedStyle = (el) => ({ display: 'block', visibility: 'visible', backgroundColor: visualBgMap.get(el) || 'rgba(0, 0, 0, 0)' });
const redBadgePill = makeEl({ tag: 'SPAN', text: '高潜爆款' });
redBadgePill.getBoundingClientRect = () => ({ width: 68, height: 22, top: 10, bottom: 32 });
visualBgMap.set(redBadgePill, 'rgb(239, 68, 68)');
const labelKeyEl = makeEl({ tag: 'SPAN', text: '选品标签：' });
labelKeyEl.getBoundingClientRect = () => ({ width: 60, height: 22, top: 10, bottom: 32 });
const labelRowEl = makeEl({ tag: 'DIV', text: '选品标签： 高潜爆款', children: [labelKeyEl, redBadgePill] });
const visualRedCard = makeEl({
  text: '选品标签： 高潜爆款\n648,71 ¥\n毛子ERP\nrFBS佣金 12%\nSKU：840001\n月销量 24\n发货模式 FBO\n长 宽 高 250 x 180 x 100mm\n重 量 650g',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/visual-red-840001/', text: 'visual-red-item' }), makeEl({ text: '毛子ERP', children: [labelRowEl] })],
});
const pinkBadgePill = makeEl({ tag: 'SPAN', text: '热销' });
pinkBadgePill.getBoundingClientRect = () => ({ width: 48, height: 22, top: 10, bottom: 32 });
visualBgMap.set(pinkBadgePill, 'rgb(255, 228, 230)');
const pinkKeyEl = makeEl({ tag: 'SPAN', text: '选品标签：' });
pinkKeyEl.getBoundingClientRect = () => ({ width: 60, height: 22, top: 10, bottom: 32 });
const pinkRowEl = makeEl({ tag: 'DIV', text: '选品标签： 热销', children: [pinkKeyEl, pinkBadgePill] });
const pinkNonRedCard = makeEl({
  text: '选品标签： 热销\n648,71 ¥\n毛子ERP\nrFBS佣金 12%\nSKU：840002\n月销量 24\n发货模式 FBO\n长 宽 高 250 x 180 x 100mm\n重 量 650g',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/pink-card-840002/', text: 'pink-item' }), makeEl({ text: '毛子ERP', children: [pinkRowEl] })],
});
const shadowPill = makeEl({ tag: 'SPAN', text: '精选红标' });
shadowPill.getBoundingClientRect = () => ({ width: 68, height: 22, top: 10, bottom: 32 });
visualBgMap.set(shadowPill, 'rgba(220, 38, 38, 0.95)');
const shadowKeyEl = makeEl({ tag: 'SPAN', text: '选品标签：' });
shadowKeyEl.getBoundingClientRect = () => ({ width: 60, height: 22, top: 10, bottom: 32 });
const shadowLabelRow = makeEl({ tag: 'DIV', text: '选品标签： 精选红标', children: [shadowKeyEl, shadowPill] });
const shadowHost = makeEl({ tag: 'MAOZIERP-UI', text: '' });
shadowHost.shadowRoot = makeEl({
  text: '毛子ERP\n选品标签： 精选红标\n648,71 ¥\nrFBS佣金 12%\nSKU：840003\n月销量 35\n发货模式 FBS\n长 宽 高 200 x 150 x 80mm\n重 量 450g',
  children: [shadowLabelRow],
});
const shadowErpCard = makeEl({
  text: 'shadow-item\n648,71 ¥',
  children: [makeEl({ tag: 'A', href: 'https://www.ozon.ru/product/shadow-item-840003/', text: 'shadow-item' }), shadowHost],
});
const missingDimRedCard = screenshotCard('840004', 'missing-dim-item');
missingDimRedCard.innerText = missingDimRedCard.textContent = missingDimRedCard.innerText.replace('长 宽 高 250 x 180 x 100mm', '长 宽 高 暂无');
const v184List = makeEl({ widget: 'tileGridDesktop', children: [visualRedCard, pinkNonRedCard, shadowErpCard, missingDimRedCard] });
const v184Read = reader.read(context.location.href, {}, v184List);
assert.deepEqual(Array.from(v184Read.products, p => p.sku).sort(), ['840001', '840003'], 'visual HSV red badge and shadowRoot ERP panel both qualify');
assert.equal(v184Read.skuDecisions['840002'], 'no_label', 'pale pink background does not trigger red badge');
assert.equal(v184Read.skuDecisions['840004'], 'data_pending', 'red badge missing dimensions stays data_pending');
assert.equal(v184Read.incompleteCandidates.length, 1, 'incomplete red badge candidate is preserved with missing fields');
assert.equal(v184Read.incompleteCandidates[0].sku, '840004');
assert.ok(v184Read.incompleteCandidates[0].missingFields.includes('长宽高'));

// V1.84: 3-second stability window for sales>=1 without badge, while 0-sales / no-data still fast-passes.
let v184Now = 10000;
const waitState = { sinceBySku: new Map(), waitMs: 3000, now: () => v184Now };
const waitCard = card('840005', 'wait-no-label', '待观察');
const zeroSalesCard = card('840006', 'zero-sales', '待观察');
zeroSalesCard.innerText = zeroSalesCard.textContent = zeroSalesCard.innerText.replace('月销量：20', '月销量：0');
const waitWindowList = makeEl({ widget: 'tileGridDesktop', children: [waitCard, zeroSalesCard] });
const w1 = reader.read(context.location.href, {}, waitWindowList, null, null, null, waitState);
assert.ok(w1.noLabelWaitingSkus.includes('840005') && w1.pendingSkus.includes('840005'), 'sales>=1 without badge waits inside 3s stability window');
assert.ok(!w1.observedSkus.includes('840005'), '840005 is not prematurely marked observed before 3s');
assert.equal(w1.skuDecisions['840006'], 'no_label', '0-sales without badge fast-passes immediately');
v184Now += 2500;
const w2 = reader.read(context.location.href, {}, waitWindowList, null, null, null, waitState);
assert.ok(w2.pendingSkus.includes('840005'), '840005 still waits at 2.5s');
v184Now += 600;
const w3 = reader.read(context.location.href, {}, waitWindowList, null, null, null, waitState);
assert.equal(w3.skuDecisions['840005'], 'no_label', '840005 settles to no_label once 3s window elapses');
assert.ok(w3.observedSkus.includes('840005'));
context.getComputedStyle = prevGetComputedStyle;

// V1.84: Bottom 400px scroll-up recheck triggers once at bottom before synthetic pagination.
reported.length = 0; timers.clear(); bg.scrollY = 1200; bg.document.hidden = false;
bg.document.documentElement.scrollHeight = 2000;
const scrollHistory = [];
const prevScrollTo = bg.scrollTo, prevScrollBy = bg.scrollBy;
bg.scrollTo = (_x, y) => { scrollHistory.push(y); bg.scrollY = y; };
bg.scrollBy = (_x, y) => { bg.scrollY = Math.min(Math.max(0, bg.document.documentElement.scrollHeight - bg.innerHeight), Math.max(0, bg.scrollY + y)); };
bg.location.href = 'https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=8678';
const bottomList = makeEl({ widget: 'tileGridDesktop', children: [screenshotCard('840007', 'bottom-recheck-item')] });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [bottomList] : [];
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'bottom-recheck-1', categoryUrl: bg.location.href }, {}, () => {});
for (let i = 0; i < 6; i++) {
  await new Promise(setImmediate);
  fakeNow += 2000;
  wake('bottom-recheck-1');
}
await new Promise(setImmediate);
assert.ok(scrollHistory.includes(800), 'reaching bottom triggers a 400px upward recheck scroll');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'bottom-recheck-1' }, {}, () => {});
bg.scrollTo = prevScrollTo;
bg.scrollBy = prevScrollBy;

// V1.85: Lookahead scroll (0.4 viewport step bounded by 0.75 viewport lead), 429 backoff, and accelerated fastSkip catch-up.
reported.length = 0; timers.clear(); bg.scrollY = 0; bg.innerHeight = 800; bg.document.hidden = false;
bg.document.documentElement.scrollHeight = 100000;
const lookaheadSteps = [];
const prevScrollBy2 = bg.scrollBy;
bg.scrollBy = (_x, y) => { lookaheadSteps.push(y); bg.scrollY += y; };
bg.chrome.runtime.sendMessage = (m, cb) => { reported.push(m); cb({ ok: true }); };
const lookaheadList = makeEl({ widget: 'tileGridDesktop', children: [card('850001', 'wait-red-1', '待观察')] });
bg.location.href = 'https://www.ozon.ru/highlight/tovary-iz-kitaya-935133/?category=8678';
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [lookaheadList] : [];
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'v185-lookahead', categoryUrl: bg.location.href }, {}, () => {});
await new Promise(setImmediate);
assert.equal(lookaheadSteps.length, 1, 'lookahead scrolls 0.4 viewport while waiting on 3s no-label window');
assert.equal(lookaheadSteps[0], 320);
fakeNow += 600; wake('v185-lookahead'); await new Promise(setImmediate);
assert.equal(lookaheadSteps.length, 2, 'second lookahead step still within 0.75 viewport lead');
fakeNow += 600; wake('v185-lookahead'); await new Promise(setImmediate);
assert.equal(lookaheadSteps.length, 2, 'lookahead stops once 0.75 viewport lead anchor bound is reached');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'v185-lookahead' }, {}, () => {});

// V1.85: 429 rate-limit response triggers backoff without scrolling.
reported.length = 0; timers.clear(); bg.scrollY = 0;
const backoffSteps = [];
bg.scrollBy = (_x, y) => { backoffSteps.push(y); bg.scrollY += y; };
bg.chrome.runtime.sendMessage = (m, cb) => { reported.push(m); cb({ ok: true, network: { available: true, inFlight: 0, http429: 1, retryAfterMs: 6000, rateLimited: true } }); };
const readyList = makeEl({ widget: 'tileGridDesktop', children: [card('850002', 'ok-item', '选品标签： 不符合要求')] });
bg.document.querySelectorAll = s => s.includes('tileGridDesktop') ? [readyList] : [];
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'v185-429', categoryUrl: bg.location.href }, {}, () => {});
await new Promise(setImmediate);
assert.equal(backoffSteps.length, 0, '429 rate-limited response pauses scrolling');
assert.equal([...timers.values()].at(-1)?.ms, 6000, '429 backoff honors Retry-After duration');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'v185-429' }, {}, () => {});

// V1.85: Consecutive observed-only screens accelerate fastSkip from 0.75/700ms to 0.95/450ms and report timingDelta.
reported.length = 0; timers.clear(); bg.scrollY = 0;
const catchupSteps = [];
bg.scrollBy = (_x, y) => { catchupSteps.push(y); bg.scrollY += y; };
bg.chrome.runtime.sendMessage = (m, cb) => { reported.push(m); cb({ ok: true, network: { available: true, inFlight: 0, rateLimited: false } }); };
backgroundListener({ type: 'categoryScanStart', batchId: 'hidden-b', attemptId: 'v185-catchup', categoryUrl: bg.location.href, observedSkus: ['850002'] }, {}, () => {});
await new Promise(setImmediate);
assert.equal(catchupSteps[0], 600, 'first observed-only screen uses standard 0.75 fastSkip');
assert.equal([...timers.values()].at(-1)?.ms, 700);
fakeNow += 800; wake('v185-catchup'); await new Promise(setImmediate);
assert.equal(catchupSteps[1], 760, 'second consecutive observed-only screen accelerates to 0.95 viewport');
assert.equal([...timers.values()].at(-1)?.ms, 450, 'accelerated catch-up shortens settle interval to 450ms');
assert.ok(reported.some(m => m.type === 'categorySample' && m.timingDelta && m.timingDelta.activeReadMs > 0), 'scanner reports timingDelta breakdown');
// V1.90: categorySample also emits read-only perfDelta (readCardsMs/Count/MaxMs, pruneMs, prevSampleRttMs on subsequent samples).
const perfSamples = reported.filter(m => m.type === 'categorySample' && m.perfDelta);
assert.ok(perfSamples.length >= 2, 'scanner reports perfDelta on samples');
for (const s of perfSamples) {
  assert.ok(Number.isFinite(s.perfDelta.readCardsMs) && s.perfDelta.readCardsMs >= 0);
  assert.ok(Number.isInteger(s.perfDelta.readCardsCount) && s.perfDelta.readCardsCount >= 1);
  assert.ok(Number.isFinite(s.perfDelta.readCardsMaxMs) && s.perfDelta.readCardsMaxMs >= 0);
  assert.ok(Number.isFinite(s.perfDelta.pruneMs) && s.perfDelta.pruneMs >= 0);
}
assert.ok(Number.isFinite(perfSamples[1].perfDelta.prevSampleRttMs) && perfSamples[1].perfDelta.prevSampleRttMs >= 0, 'subsequent sample reports prior sendMessage RTT');
backgroundListener({ type: 'categoryScanStop', batchId: 'hidden-b', attemptId: 'v185-catchup' }, {}, () => {});
bg.scrollBy = prevScrollBy2;

console.log('category scanner real-core synthetic DOM tests passed');
