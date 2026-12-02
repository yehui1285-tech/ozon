(function(scope){
  'use strict';
  const scanner=scope.OzonStoreScannerCore;
  const PRICE_SEGMENT_LIMIT=200, PRICE_SEGMENT_BATCH_LIMIT=2000;
  function category(url){
    try{
      const u=new URL(String(url||'').trim());
      if(u.origin!=='https://www.ozon.ru'||u.username||u.password)return null;
      if(u.pathname==='/highlight/tovary-iz-kitaya-935133/' || u.pathname==='/highlight/tovary-iz-kitaya-935133'){
        const params=[...u.searchParams],ids=u.searchParams.getAll('category'),pages=u.searchParams.getAll('page');
        if(u.hash||ids.length!==1||!/^\d{1,16}$/.test(ids[0])||pages.length>1||params.some(([k])=>!['category','page','currency_price','__rr','abt_att'].includes(k))||!validPageParams(u,true))return null;
        if(pages.length&&(!/^\d{1,4}$/.test(pages[0])||Number(pages[0])<1||Number(pages[0])>1000))return null;
        return {id:ids[0],kind:'china',url:u.origin+'/highlight/tovary-iz-kitaya-935133/?category='+ids[0],parsed:u};
      }
      const match=u.pathname.match(/^\/category\/(?:[a-z0-9-]+-)?(\d{1,16})\/?$/i);
      if(!match)return null;
      return {id:match[1],kind:'normal',url:u.origin+u.pathname.replace(/\/+$/,'')+'/',parsed:u};
    }catch{return null}
  }
  const keyFromUrl=url=>{const c=category(url);return c?(c.kind==='china'?'china-category:':'category:')+c.id:''};
  const normalizeUrl=url=>category(url)?.url||'';
  const samePage=(url,expected)=>{const key=keyFromUrl(url);return !!key&&key===keyFromUrl(expected)};
  function rubBound(value){
    if(value===null||value===undefined||String(value).trim()==='')return null;
    const raw=String(value).trim();if(!/^\d{1,8}$/.test(raw)||Number(raw)>10000000)throw Error('卢布预筛选请输入 0–10,000,000 的整数');return Number(raw);
  }
  function rubRange(raw={}){
    const pageMinRub=rubBound(raw.pageMinRub),pageMaxRub=rubBound(raw.pageMaxRub);
    if(pageMinRub===null&&pageMaxRub===null)return null;
    if(pageMinRub===null||pageMaxRub===null||pageMinRub>pageMaxRub)throw Error('卢布预筛选需同时填写有效最低价与最高价，最低价不能高于最高价');
    return {pageMinRub,pageMaxRub};
  }
  function cnyPageBound(value){
    if(value===null||value===undefined||String(value).trim()==='')return null;
    const raw=String(value).trim();if(!/^\d{1,7}$/.test(raw)||Number(raw)>1000000)throw Error('人民币预筛选请输入 0–1,000,000 的整数');return Number(raw);
  }
  function cnyPageRange(raw={}){
    const pageMinCny=cnyPageBound(raw.pageMinCny),pageMaxCny=cnyPageBound(raw.pageMaxCny);
    if(pageMinCny===null&&pageMaxCny===null)return null;
    if(pageMinCny===null||pageMaxCny===null||pageMinCny>pageMaxCny)throw Error('人民币预筛选需同时填写有效最低价与最高价，最低价不能高于最高价');
    return {pageMinCny,pageMaxCny};
  }
  function pagePriceRange(raw={}){
    const rub=rubRange(raw),cny=cnyPageRange(raw);
    if(rub&&cny)throw Error('页面预筛选只能选择卢布或人民币其中一种币种');
    if(rub)return {currency:'RUB',min:rub.pageMinRub,max:rub.pageMaxRub,...rub};
    if(cny)return {currency:'CNY',min:cny.pageMinCny,max:cny.pageMaxCny,...cny};
    return null;
  }
  function priceSegments(options={}){
    const raw=options.priceSegmentWidth;
    if(raw===undefined||raw===null||String(raw).trim()===''||String(raw).trim()==='0')return [];
    const width=Number(raw),range=pagePriceRange(options);
    if(!/^\d+$/.test(String(raw).trim())||!Number.isSafeInteger(width)||width<1||width>10000000)throw Error('价格分段宽度须为正整数，0 表示关闭');
    if(!range)throw Error('启用价格分段须同时设置最低价和最高价');
    const count=Math.max(1,Math.ceil((range.max-range.min)/width));
    if(count>PRICE_SEGMENT_LIMIT)throw Error(`单类目最多 ${PRICE_SEGMENT_LIMIT} 个价格段，请增大分段宽度`);
    return Array.from({length:count},(_,i)=>({currency:range.currency,min:range.min+i*width,max:Math.min(range.max,range.min+(i+1)*width)}));
  }
  function segmentPlanKey(options={}){
    const segments=priceSegments(options);
    if(!segments.length)return '';
    return [segments[0].currency,segments[0].min,segments.at(-1).max,Number(options.priceSegmentWidth)].join(':');
  }
  function segmentOptions(options={},index=0){
    const segments=priceSegments(options),segment=segments[index];
    if(!segment)return options;
    return {...options,...(segment.currency==='RUB'?{pageMinRub:segment.min,pageMaxRub:segment.max}:{pageMinCny:segment.min,pageMaxCny:segment.max})};
  }
  function splitPriceSegment(segment,minWidth=10){
    if(!segment||!['CNY','RUB'].includes(segment.currency)||!Number.isSafeInteger(segment.min)||!Number.isSafeInteger(segment.max)||segment.max-segment.min<2*minWidth)return [];
    const middle=segment.min+Math.floor((segment.max-segment.min)/2);
    return [{currency:segment.currency,min:segment.min,max:middle,state:'pending'},{currency:segment.currency,min:middle,max:segment.max,state:'pending'}];
  }
  function segmentWidthFromCount(min,max,count){
    if(count===0)return 0;
    if(!Number.isSafeInteger(count)||count<1||count>PRICE_SEGMENT_LIMIT)throw Error(`分段数量须为 1–${PRICE_SEGMENT_LIMIT} 的整数，0 表示关闭`);
    if(!Number.isFinite(min)||!Number.isFinite(max)||min>max)throw Error('按数量分段须同时填写有效最低价和最高价');
    return Math.max(1,Math.ceil((Math.ceil(max)-Math.floor(min))/count));
  }
  function normalizeSegmentSchedule(options={},raw,legacyCompleted=0){
    const base=priceSegments(options);
    if(!base.length)return [];
    const fallback=base.map((s,i)=>({...s,state:!Array.isArray(raw)&&i<legacyCompleted?'ended':'pending'}));
    if(!Array.isArray(raw)||!raw.length||raw.length>PRICE_SEGMENT_LIMIT)return fallback;
    const first=base[0],last=base.at(-1);let next=first.min;
    const result=[];
    for(const s of raw){
      if(!s||s.currency!==first.currency||!Number.isSafeInteger(s.min)||!Number.isSafeInteger(s.max)||s.min!==next||s.max<s.min||(s.max===s.min&&(first.min!==last.max||raw.length!==1))||s.max>last.max)return fallback;
      result.push({currency:s.currency,min:s.min,max:s.max,state:['ended','deferred'].includes(s.state)?s.state:'pending',...(typeof s.checkpointPage==='string'&&s.checkpointPage.length<=600?{checkpointPage:s.checkpointPage}:{})});
      next=s.max;
    }
    return next===last.max?result:fallback;
  }
  function urlRange(u){
    const vals=u.searchParams.getAll('currency_price');if(!vals.length)return '';
    const m=vals.length===1&&vals[0].match(/^(\d{1,8})(?:\.0{1,3})?;(\d{1,8})(?:\.0{1,3})?$/);if(!m)return null;
    try{const r=rubRange({pageMinRub:m[1],pageMaxRub:m[2]});return `${r.pageMinRub}.000;${r.pageMaxRub}.000`;}catch{return null}
  }
  function validPageParams(u,china){
    const allowed=['page','currency_price','__rr','abt_att',...(china?['category']:[])];
    return [...u.searchParams].every(([key,val])=>allowed.includes(key)&&u.searchParams.getAll(key).length===1&&(!['__rr','abt_att'].includes(key)||val==='1'))&&urlRange(u)!==null;
  }
  function canonicalPage(c){
    if(!c||c.parsed.hash||!validPageParams(c.parsed,c.kind==='china'))return '';
    const u=new URL(c.url),price=urlRange(c.parsed),page=c.parsed.searchParams.get('page');
    if(price)u.searchParams.set('currency_price',price);
    if(page!==null){if(!/^\d{1,4}$/.test(page)||Number(page)<1||Number(page)>1000)return '';u.searchParams.set('page',String(Number(page)));}
    return u.href;
  }
  function pricePageUrl(url,options={}){
    const c=category(url);if(!c)return '';const r=pagePriceRange(options);if(!r)return c.url;
    const u=new URL(c.url);u.searchParams.set('currency_price',`${r.min}.000;${r.max}.000`);return u.href;
  }
  function paginationUrl(url,expected){
    const c=category(url),e=category(expected),canonical=canonicalPage(c);if(!canonical||!canonicalPage(e)||!samePage(url,expected)||!c.parsed.searchParams.has('page')||urlRange(c.parsed)!==urlRange(e.parsed))return '';
    return canonical;
  }
  function nextPageUrl(url){
    const c=category(url),canonical=canonicalPage(c);
    if(!canonical)return '';
    const u=new URL(canonical);
    const cur=Number(u.searchParams.get('page')||1);
    if(!Number.isInteger(cur)||cur<1||cur>=1000)return '';
    u.searchParams.set('page',String(cur+1));
    return paginationUrl(u.href,canonical);
  }
  function exactPageUrl(url){return canonicalPage(category(url));}
  function parseUrls(raw,max=20){
    const urls=[],invalid=[],seen=new Set();let duplicateCount=0,overflowCount=0;
    for(const value of (Array.isArray(raw)?raw.map(String):String(raw||'').split(/\r?\n/)).map(s=>s.trim()).filter(Boolean)){
      const url=normalizeUrl(value);if(!url){invalid.push(value);continue;}
      const key=keyFromUrl(url);if(seen.has(key)){duplicateCount++;continue}seen.add(key);
      if(urls.length>=max){overflowCount++;continue}urls.push(url);
    }
    return {urls,invalid,duplicateCount,overflowCount};
  }
  function validateOptions(raw={}){
    const targetCount=Number(raw.targetCount);
    if(!Number.isInteger(targetCount)||targetCount<1||targetCount>500)throw Error('目标新增商品数量须为1–500的整数');
    const limit=(value)=>{if(value===null||value===undefined||String(value).trim()==='')return null;if(!/^\d+(?:\.\d{1,2})?$/.test(String(value).trim()))throw Error('请输入有效人民币金额');const n=Number(value);if(!Number.isFinite(n)||n<0||n>1000000)throw Error('人民币价格区间无效');return n};
    const minPrice=limit(raw.minPrice),maxPrice=limit(raw.maxPrice);
    if(minPrice!==null&&maxPrice!==null&&minPrice>maxPrice)throw Error('最低价不能高于最高价');
    const rubLimit=(value)=>{if(value===null||value===undefined||String(value).trim()==='')return null;if(!/^\d+(?:\.\d{1,2})?$/.test(String(value).trim()))throw Error('请输入有效卢布金额');const n=Number(value);if(!Number.isFinite(n)||n<0||n>10000000)throw Error('卢布价格区间无效');return n};
    const minPriceRub=rubLimit(raw.minPriceRub),maxPriceRub=rubLimit(raw.maxPriceRub);
    if(minPriceRub!==null&&maxPriceRub!==null&&minPriceRub>maxPriceRub)throw Error('卢布最低价不能高于最高价');
    const rubPriceExtra=(minPriceRub!==null||maxPriceRub!==null)?{minPriceRub,maxPriceRub}:{};
    const fxRateRaw=raw.fxRate;
    let fxExtra={};
    if(fxRateRaw!==null&&fxRateRaw!==undefined&&String(fxRateRaw).trim()!==''){
      const fx=Number(fxRateRaw);
      if(!Number.isFinite(fx)||fx<0.1||fx>1000)throw Error('参考汇率无效');
      fxExtra={fxRate:fx};
    }
    const perLimitRaw=raw.perCategoryLimit;
    let perLimitExtra={};
    if(perLimitRaw!==null&&perLimitRaw!==undefined&&String(perLimitRaw).trim()!==''){
      const per=Number(perLimitRaw);
      if(!Number.isInteger(per)||per<1||per>500)throw Error('单类目上限须为1–500的整数');
      perLimitExtra={perCategoryLimit:per};
    }
    if(!pagePriceRange(raw)){} // Ensure mutual-exclusion check runs inside validateOptions
    const segments=priceSegments(raw);
    return {targetCount,minPrice,maxPrice,...rubPriceExtra,...rubRange(raw),...cnyPageRange(raw),...fxExtra,...perLimitExtra,...(segments.length?{priceSegmentWidth:Number(raw.priceSegmentWidth)}:{})};
  }
  function parseAmountDigits(t){
    if(!/^\d+(?:[.,]\d+)*$/.test(t))return null;
    const last=Math.max(t.lastIndexOf(','),t.lastIndexOf('.'));
    if(last>=0){const decimal=t[last],fraction=t.slice(last+1),whole=t.slice(0,last);if(fraction.length>2){if(!/^\d{1,3}(?:[.,]\d{3})+$/.test(t))return null;t=t.replace(/[.,]/g,'')}else{const other=decimal===','?'.':',';if(whole.includes(decimal)||!(new RegExp('^\\d+(?:\\'+other+'\\d{3})*$')).test(whole))return null;t=whole.replace(/[.,]/g,'')+'.'+fraction;}}
    const n=Number(t);return Number.isFinite(n)&&n>=0?n:null;
  }
  function capturedPrice(raw){
    const t=String(raw??'').trim().replace(/^[¥￥]\s*|\s*[¥￥]$/g,'').replace(/[\s\u00a0\u202f]/g,'');
    return parseAmountDigits(t);
  }
  function capturedRubPrice(raw){
    const str=String(raw??'').trim();
    if(!/(?:₽|\bRUB\b|руб\.?)/i.test(str)||/[¥￥$€]/.test(str))return null;
    const t=str.replace(/^(?:₽|RUB|руб\.?)\s*|\s*(?:₽|RUB|руб\.?)$/gi,'').replace(/[\s\u00a0\u202f]/g,'');
    return parseAmountDigits(t);
  }
  function capturedAnyPrice(raw){return capturedPrice(raw)??capturedRubPrice(raw);}
  function priceAllowed(product,options={}){
    const hasCny=options.minPrice!=null||options.maxPrice!=null;
    const hasRub=options.minPriceRub!=null||options.maxPriceRub!=null;
    if(!hasCny&&!hasRub)return true;
    const cny=capturedPrice(product?.price),rub=capturedRubPrice(product?.price),fx=Number(options.fxRate),validFx=Number.isFinite(fx)&&fx>=0.1&&fx<=1000;
    if(hasCny){
      let val=cny;
      if(val===null&&rub!==null&&validFx)val=rub/fx;
      if(val===null||(options.minPrice!=null&&val<options.minPrice)||(options.maxPrice!=null&&val>options.maxPrice))return false;
    }
    if(hasRub){
      let val=rub;
      if(val===null&&cny!==null&&validFx)val=cny*fx;
      if(val===null||(options.minPriceRub!=null&&val<options.minPriceRub)||(options.maxPriceRub!=null&&val>options.maxPriceRub))return false;
    }
    return true;
  }
  function qualifiedProduct(product,options={}){
    if(!product||product.qualified!==true||!/^\d{1,24}$/.test(product.sku||''))return false;
    try{const u=new URL(product.link);const match=u.pathname.match(/^\/product\/(?:[^/]+-)?(\d+)\/?$/);if(u.origin!=='https://www.ozon.ru'||u.username||u.password||match?.[1]!==String(product.sku))return false;}catch{return false}
    if(!['clear','land_only'].includes(product.shippingRisk?.type))return false;
    if(scanner.classifyShippingRisk([product.name,product.category,product.rawRiskText].filter(Boolean).join('\n')).type==='suspected_prohibited')return false;
    return priceAllowed(product,options);
  }
  scope.OzonCategoryCore=Object.freeze({PRICE_SEGMENT_LIMIT,PRICE_SEGMENT_BATCH_LIMIT,keyFromUrl,normalizeUrl,samePage,paginationUrl,nextPageUrl,exactPageUrl,pricePageUrl,rubRange,cnyPageRange,pagePriceRange,priceSegments,segmentPlanKey,segmentOptions,splitPriceSegment,segmentWidthFromCount,normalizeSegmentSchedule,parseUrls,validateOptions,priceAllowed,qualifiedProduct,capturedPrice,capturedRubPrice,capturedAnyPrice});
})(globalThis);
