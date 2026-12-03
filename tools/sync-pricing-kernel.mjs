// Canonical parser/formula lives in web-src/pricing-core.js; generated extension sections remain self-contained.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');
const source=read('web-src/pricing-core.js');
function between(start,end){const a=source.indexOf(start),b=source.indexOf(end,a+start.length);if(a<0||b<0)throw Error('Missing canonical pricing anchor '+start);return source.slice(a,b).trimEnd();}
const parser=between('  function parsePrice(value) {','  function missingRequiredFields');
const constants=source.split('\n').filter(line=>/^  const (DEFAULT_TARGET_PERCENT|PRICING_CONSTANTS) = /.test(line)).join('\n');
const ceiling=between('  function purchaseCeiling(', '  function parsePrice(');
const calc=between('  function calc(row) {','  return { number,');
const targets=[['task-pricing-core.js','PRICING KERNEL',constants+'\n\n'+parser+'\n\n'+ceiling+'\n\n'+calc],['quick-pricing-core.js','PRICE PARSER',constants.split('\n')[0]+'\n'+parser],['store-scanner-core.js','PRICE PARSER',parser]];
for(const [name,marker,content] of targets){
 const rel='ozon-erp-collector-extension/'+name,text=read(rel),start='  // BEGIN GENERATED '+marker,end='  // END GENERATED '+marker;
 const a=text.indexOf(start),b=text.indexOf(end);if(a<0||b<a)throw Error('Missing generated marker: '+rel);
 const updated=text.slice(0,a)+start+'\n'+content+'\n'+text.slice(b);
 if(updated!==text){if(process.argv.includes('--check'))throw Error('Pricing core drift: '+rel);fs.writeFileSync(path.join(root,rel),updated,'utf8');}
}
console.log('Pricing kernel sync '+(process.argv.includes('--check')?'check':'complete'));
