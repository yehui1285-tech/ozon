const OzonPricingCore = (() => {
  const DEFAULT_TARGET_PERCENT = 18;
  const RULE_KEY = 'ozon_pricing_target_percent_v1';
  const PRICING_CONSTANTS = Object.freeze({saleSpread:2.2, pricingFactor:0.97, autoFeeRate:0.04, labelFee:3});

  function parseTargetPercent(raw) {
    if (typeof raw !== 'string' && typeof raw !== 'number') return null;
    const value = String(raw).trim();
    if (!/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
    const percent = Number(value);
    return Number.isFinite(percent) && percent >= 0 && percent <= 100 ? percent : null;
  }

  function localTargetRule(storage) {
    return {
      async read() { return parseTargetPercent(storage.getItem(RULE_KEY)) ?? DEFAULT_TARGET_PERCENT; },
      async save(raw) {
        const value = parseTargetPercent(raw);
        if (value === null) throw Error('目标利润率须为 0–100%，最多两位小数');
        storage.setItem(RULE_KEY, String(value));
        if (storage.getItem(RULE_KEY) !== String(value)) throw Error('规则保存未确认');
        return value;
      }
    };
  }

  function cloudTargetRule(request) {
    async function call(method, targetPercent) {
      const options = {method,cache:'no-store',credentials:'same-origin'};
      if (method==='POST') {
        if (parseTargetPercent(targetPercent)===null) throw Error('目标利润率无效');
        options.headers={'Content-Type':'application/json'};
        options.body=JSON.stringify({targetPercent});
      }
      const response=await request('/api/ozon/rule',options);
      if (!response.ok) throw Error('规则同步未确认');
      const result=parseTargetPercent((await response.json()).targetPercent);
      if (result===null || (method==='POST' && result!==targetPercent)) throw Error('规则同步未确认');
      return result;
    }
    return {read:()=>call('GET'),save:value=>call('POST',value)};
  }

  // Shared binding for the pricing table. Preview never writes pricing rows or rules.
  function bindTargetRule({input,button,status,rule,onChange}) {
    let saved=DEFAULT_TARGET_PERCENT, preview=saved, ready=false, dirty=false, busy=false;
    input.value=String(saved);input.disabled=true;button.disabled=true;
    function update(message){status.textContent=message;button.disabled=!ready||busy||!dirty||parseTargetPercent(input.value)===null;}
    async function refresh(){
      if(busy||dirty)return;
      busy=true;
      try{const value=parseTargetPercent(await rule.read());if(value===null)throw Error('无效规则');if(dirty)return;saved=preview=value;input.value=String(value);ready=true;input.disabled=false;onChange(value);update('已应用默认规则');}
      catch{update('读取规则失败，暂用 '+saved+'%（刷新重试）');}
      finally{busy=false;button.disabled=!ready||!dirty||parseTargetPercent(input.value)===null;}
    }
    input.addEventListener('input',()=>{const value=parseTargetPercent(input.value);dirty=value!==saved;if(value!==null){preview=value;onChange(preview);}update(value===null?'请输入 0–100%，最多两位小数':dirty?'预览，未保存':'已应用默认规则');});
    button.addEventListener('click',async()=>{
      const value=parseTargetPercent(input.value);if(!ready||busy||!dirty||value===null)return;
      busy=true;input.disabled=true;button.disabled=true;
      try{if(await rule.save(value)!==value)throw Error('规则保存未确认');saved=preview=value;dirty=false;input.value=String(value);onChange(value);update('已保存为默认规则');}
      catch{update('保存失败，请重试');}
      finally{busy=false;input.disabled=false;button.disabled=!dirty||parseTargetPercent(input.value)===null;}
    });
    void refresh();
    return {refresh};
  }

  function purchaseCeiling(calculation, freight, targetMargin=DEFAULT_TARGET_PERCENT/100) {
    if (!calculation || !Number.isFinite(calculation.quote) || calculation.quote <= 0 || !Number.isFinite(freight) || freight < 0 || !Number.isFinite(targetMargin) || targetMargin < 0 || targetMargin > 1) return null;
    const ceiling = (calculation.quote-calculation.autoFee-calculation.labelFee-calculation.platform)/(1+targetMargin)-freight;
    return Number.isFinite(ceiling) ? Math.max(0,Math.floor((ceiling+1e-9)*100)/100) : null;
  }
  function parsePrice(value) {
    let text = String(value ?? "")
      .replace(/[¥￥₽%]/g, "")
      .replace(/[\u00a0\u202f]/g, " ")
      .trim();
    const match = text.match(/-?[\d\s.,]+/);
    if (!match) return null;
    text = match[0].replace(/\s+/g, "");
    const lastComma = text.lastIndexOf(",");
    const lastDot = text.lastIndexOf(".");
    if (lastComma >= 0 && lastDot >= 0) {
      const decimalMark = lastComma > lastDot ? "," : ".";
      text = text
        .replace(new RegExp(`\\${decimalMark === "," ? "." : ","}`, "g"), "")
        .replace(decimalMark, ".");
    } else if (/^-?\d{1,3}(,\d{3})+$/.test(text)) {
      text = text.replace(/,/g, "");
    } else if (lastComma >= 0) {
      text = text.replace(",", ".");
    }
    const result = Number(text);
    return Number.isFinite(result) && /\d/.test(text) ? result : null;
  }
  function number(value) { return parsePrice(value) ?? 0; }

  function missingRequiredFields(row, requiredKeys) {
    return requiredKeys.filter((key) => String(row[key] ?? "").trim() === "");
  }

  function isCompleteRow(row, requiredKeys) {
    return missingRequiredFields(row, requiredKeys).length === 0;
  }

  function calc(row) {
    const green = number(row.green);
    const black = number(row.black);
    const rate = number(row.commission) / 100;
    const cost = number(row.cost);
    const freight = number(row.freight);
    const trueSale = (black - green) * PRICING_CONSTANTS.saleSpread + black;
    const manualFactor = String(row.factorOverride ?? "").trim() === "" ? null : number(row.factorOverride);
    const pricingFactor = manualFactor && manualFactor > 0 ? manualFactor : PRICING_CONSTANTS.pricingFactor;
    const autoQuote = trueSale * pricingFactor;
    const manualQuote = String(row.quoteOverride ?? "").trim() === "" ? null : number(row.quoteOverride);
    const quote = manualQuote && manualQuote > 0 ? manualQuote : autoQuote;
    const autoFee = quote * PRICING_CONSTANTS.autoFeeRate;
    const labelFee = PRICING_CONSTANTS.labelFee;
    const platform = quote * rate;
    const profit = quote - cost - freight - labelFee - platform - autoFee;
    const margin = cost + freight > 0 ? profit / (cost + freight) : null;
    return { trueSale, pricingFactor, autoQuote, quote, autoFee, labelFee, platform, profit, margin };
  }

  return { number, parsePrice, missingRequiredFields, isCompleteRow, calc, DEFAULT_TARGET_PERCENT, PRICING_CONSTANTS, parseTargetPercent, localTargetRule, cloudTargetRule, bindTargetRule, purchaseCeiling };
})();
globalThis.OzonPricingCore = OzonPricingCore;
