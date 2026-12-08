import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from '../ops/build.js';
import {catalogueWithExtra,createCatalogue,flourLots,flourProduct} from '../market/catalog.js';
import {cleanPickup} from '../market/contract.js';
import {pricePickup} from '../market/allocation.js';
import {planCaseRequest,assembleCases} from '../market/packing.js';
import {openLedger} from '../market/ledger.js';
import {dispatchSheet,packingGroups} from '../market/manifest.js';
import {summarizeQuoteChange} from '../web/caseplan.js';
import {startMarket} from '../market/http.js';

const flourPickup = lines => ({destination:'expo',day:1,lines});
const command = (ledger,requestId,pickup) => ({requestId,pickup,proof:ledger.price(pickup).proof});

function flourCatalog() {
  return catalogueWithExtra(0,{flour:true});
}

test('面粉目录默认不改变既有六件样本，显式开启后提供袋/箱两种规格与三类库存',() => {
  assert.equal(catalogueWithExtra(0).browse().length,6);
  const catalog = flourCatalog();
  const records = catalog.browse();
  assert.equal(records.length,7);
  const flour = records.find(row => row.sku==='flour');
  assert.deepEqual(flour.specs.map(spec => [spec.id,spec.unit,spec.size ?? null]),
    [['bag','袋',null],['case','箱',20]]);
  assert.ok(!('lots' in flour));
  const lots = catalog.lots('flour');
  assert.deepEqual(lots.map(lot => lot.id),
    ['flour-whole','flour-scatter-a','flour-scatter-b','flour-nomix','flour-window']);
  assert.equal(lots.filter(lot => lot.mix === true).length,4);
  // 非法规格定义与拼箱标记会被构造拒绝。
  assert.throws(() => createCatalogue([{...flourProduct,specs:[{id:'Bad',label:'x',unit:'袋',price:1,min:1}]}],flourLots),
    {code:'CATALOGUE'});
  assert.throws(() => createCatalogue([flourProduct],[{...flourLots[0],mix:'yes'}]),{code:'CATALOGUE'});
});

test('输入合同允许同一商品按袋与按箱各一行，同规格重复仍被拒绝',() => {
  const cleaned = cleanPickup(flourPickup([
    {sku:'flour',spec:'case',quantity:2},
    {sku:'flour',spec:'bag',quantity:5},
  ]));
  assert.deepEqual(cleaned.lines.map(line => [line.spec,line.quantity]),
    [['bag',5],['case',2]]);
  assert.throws(() => cleanPickup(flourPickup([
    {sku:'flour',spec:'case',quantity:2},{sku:'flour',spec:'case',quantity:1},
  ])),{code:'INVALID_INPUT'});
  assert.throws(() => cleanPickup(flourPickup([{sku:'flour',spec:'BOX',quantity:1}])),
    {code:'INVALID_INPUT'});
  const catalog = flourCatalog();
  assert.throws(() => pricePickup(catalog,catalog.inventory(),
    flourPickup([{sku:'flour',spec:'crate',quantity:1}])),{code:'UNKNOWN_SPEC'});
});

test('三箱计划=两个同批整箱加一个同售卖时限拼箱，逐批扣用真实且唯一',() => {
  const catalog = flourCatalog();
  const quote = pricePickup(catalog,catalog.inventory(),
    flourPickup([{sku:'flour',spec:'case',quantity:3}]));
  assert.equal(quote.ready,true);
  const line = quote.lines[0];
  assert.equal(line.unit,'箱');
  assert.equal(line.value,3*31600);
  assert.deepEqual(line.casePlan.groups.map(group => [group.no,group.kind,group.window,
    group.batches.map(batch => [batch.lotId,batch.bags])]),[
    [1,'mixed',10,[['flour-scatter-a',12],['flour-scatter-b',8]]],
    [2,'single',18,[['flour-whole',20]]],
    [3,'single',18,[['flour-whole',20]]],
  ]);
  assert.deepEqual(line.lots.map(lot => [lot.id,lot.quantity]),[
    ['flour-scatter-a',12],['flour-scatter-b',8],['flour-whole',40],
  ]);
  // 报价不扣库存。
  assert.equal(catalog.inventory().get('flour-whole'),40);
});

test('超出箱能力时给出可成箱数与同批/拼箱构成，无法成箱的零散货不被强配',() => {
  const catalog = flourCatalog();
  const quote = pricePickup(catalog,catalog.inventory(),
    flourPickup([{sku:'flour',spec:'case',quantity:4}]));
  const line = quote.lines[0];
  assert.equal(quote.ready,false);
  assert.equal(quote.proof,null);
  assert.equal(line.issue,'UNAVAILABLE');
  assert.equal(line.caseAvailable,3);
  assert.deepEqual(line.caseBreakdown,{sameBatch:2,mixed:1});
  const full = assembleCases(catalog.lots('flour').map(lot => ({...lot,
    quantity:catalog.inventory().get(lot.id)})),20);
  assert.equal(full.cases.length,3);
  // 未允许拼箱的 7 袋与售卖时限不同的 6 袋始终留在箱计划之外。
  assert.ok(!full.deductions.some(d => d.id==='flour-nomix' || d.id==='flour-window'));
  const requested = planCaseRequest(catalog.lots('flour').map(lot => ({...lot,
    quantity:catalog.inventory().get(lot.id)})),20,1);
  assert.equal(requested.complete,true);
  assert.equal(requested.cases[0].kind,'single');
});

test('同一单的箱线与零买线共享库存：箱袋与零买袋严格分区不重复',() => {
  const catalog = flourCatalog();
  const inventory = catalog.inventory();
  const quote = pricePickup(catalog,inventory,flourPickup([
    {sku:'flour',spec:'case',quantity:3},
    {sku:'flour',spec:'bag',quantity:13},
  ]));
  assert.equal(quote.ready,true);
  const caseLine = quote.lines.find(line => line.spec==='case');
  const bagLine = quote.lines.find(line => line.spec==='bag');
  const used = new Map();
  for (const line of [caseLine,bagLine]) {
    for (const lot of line.lots) used.set(lot.id,(used.get(lot.id)??0)+lot.quantity);
  }
  for (const [id,quantity] of used) assert.ok(quantity <= inventory.get(id),id+' 超扣');
  assert.deepEqual([...used.entries()].sort((a,b) => a[0] < b[0] ? -1 : 1),[
    ['flour-nomix',7],['flour-scatter-a',12],['flour-scatter-b',8],
    ['flour-whole',40],['flour-window',6],
  ]);
  // 同一批袋数没有同时进入箱线和袋线。
  const caseLots = new Set(caseLine.lots.map(l => l.id));
  for (const lot of bagLine.lots) assert.ok(!caseLine.lots.some(c => c.id===lot.id &&
    c.quantity+lot.quantity > inventory.get(lot.id)));
  assert.equal(caseLots.has('flour-whole'),true);
});

test('另一个买手先取走零散袋后，旧箱报价 409 且新报价区分箱数缺口',async () => {
  const store = await openLedger(flourCatalog());
  const main = command(store,'main-cases',flourPickup([{sku:'flour',spec:'case',quantity:3}]));
  const before = store.price(main.pickup);
  assert.equal(before.ready,true);
  const rivalPickup = flourPickup([{sku:'flour',spec:'bag',quantity:20}]);
  const rival = command(store,'rival-loose',rivalPickup);
  const rivalReceipt = await store.confirm(rival);
  assert.equal(rivalReceipt.number,'order-1');
  assert.deepEqual(rivalReceipt.lines[0].lots.map(l => [l.id,l.quantity]),
    [['flour-scatter-a',12],['flour-scatter-b',8]]);
  await assert.rejects(store.confirm(main),error => {
    assert.equal(error.code,'QUOTE_CHANGED');
    assert.equal(error.detail.ready,false);
    assert.equal(error.detail.lines[0].issue,'UNAVAILABLE');
    assert.equal(error.detail.lines[0].caseAvailable,2);
    return true;
  });
  const nextPickup = flourPickup([{sku:'flour',spec:'case',quantity:2}]);
  const next = command(store,'main-cases',nextPickup);
  assert.notEqual(next.proof,main.proof);
  const receipt = await store.confirm(next);
  assert.equal(receipt.number,'order-2');
  assert.deepEqual(receipt.lines[0].lots.map(l => [l.id,l.quantity]),[['flour-whole',40]]);
  assert.equal(receipt.lines[0].casePlan.mixedCases,0);
  assert.equal(receipt.lines[0].casePlan.sameBatchCases,2);
  assert.deepEqual(store.inspect('flour').lots.map(l => [l.id,l.quantity]),[
    ['flour-whole',0],['flour-scatter-a',0],['flour-scatter-b',0],
    ['flour-nomix',7],['flour-window',6],
  ]);
});

test('箱数仍够但箱内组成改变时，指纹与组成签名都变化并强制重新确认',async () => {
  const products = [{...flourProduct,sku:'f2',name:'拼箱面粉',
    specs:flourProduct.specs.map(spec => spec.id==='case' ? {...spec,price:1900} : {...spec,price:100})}];
  const lots = [
    {id:'a',sku:'f2',expiry:10,window:10,quantity:15,ready:0,mix:true},
    {id:'b',sku:'f2',expiry:10,window:10,quantity:15,ready:0,mix:true},
  ];
  const store = await openLedger(createCatalogue(products,lots));
  const pickup = {destination:'expo',day:1,lines:[{sku:'f2',spec:'case',quantity:1}]};
  const original = store.price(pickup);
  const originalKey = original.lines[0].casePlan.compositionKey;
  assert.deepEqual(original.lines[0].casePlan.groups[0].batches.map(b => [b.lotId,b.bags]),
    [['a',15],['b',5]]);
  const rival = command(store,'take-eight',{destination:'expo',day:1,
    lines:[{sku:'f2',spec:'bag',quantity:8}]});
  await store.confirm(rival);
  let detail;
  await assert.rejects(store.confirm({requestId:'recheck',proof:original.proof,pickup}),error => {
    assert.equal(error.code,'QUOTE_CHANGED');
    detail = error.detail;
    const fresh = error.detail.lines[0];
    assert.equal(fresh.casePlan.fulfillable,1);
    assert.notEqual(fresh.casePlan.compositionKey,originalKey);
    assert.deepEqual(fresh.casePlan.groups[0].batches.map(b => [b.lotId,b.bags]),
      [['a',7],['b',13]]);
    return true;
  });
  const diff = summarizeQuoteChange(original,detail);
  assert.equal(diff.kind,'composition');
  assert.ok(diff.messages[0].includes('箱数仍为 1 箱'));
  assert.ok(diff.messages[0].includes('a×15'));
  const capacityDiff = summarizeQuoteChange(
    {lines:[{sku:'flour',name:'河套雪麦面粉',spec:'case',unit:'箱',
      casePlan:{requested:3,fulfillable:3,compositionKey:'k1',groups:[]}}]},
    {lines:[{sku:'flour',name:'河套雪麦面粉',spec:'case',unit:'箱',issue:'UNAVAILABLE',
      caseAvailable:2,caseBreakdown:{sameBatch:2,mixed:0}}]});
  assert.equal(capacityDiff.kind,'capacity');
  assert.ok(capacityDiff.messages[0].includes('原报价 3 箱'));
  assert.ok(capacityDiff.messages[0].includes('仅可成 2 箱'));
});

test('确认单 CSV 稳定写出箱规、逐箱组成与真实扣用，后续订单不改变已确认清单',async t => {
  const file = await mkdtemp(join(tmpdir(),'harvest-case-'));
  t.after(() => rm(file,{recursive:true,force:true}));
  const store = await openLedger(flourCatalog(),{file:join(file,'orders.json')});
  const pickup = flourPickup([{sku:'flour',spec:'case',quantity:3}]);
  const receipt = await store.confirm(command(store,'csv-case',pickup));
  const groups = packingGroups(receipt);
  const ambient = groups.find(group => group.band==='ambient');
  assert.deepEqual(ambient.parcels.map(p => [p.batch,p.quantity,p.unit,p.caseSize]),[
    ['flour-scatter-a',12,'袋',20],['flour-scatter-b',8,'袋',20],['flour-whole',40,'袋',20],
  ]);
  const sheet = dispatchSheet(receipt);
  assert.ok(sheet.startsWith('﻿'));
  assert.match(sheet,/"箱规","河套雪麦面粉 · 整箱订购 · 20 袋\/箱 · 本次 3 箱 · 实配 3 箱（同批 2 箱，拼箱 1 箱）"/);
  assert.match(sheet,/"整箱配箱明细（每箱袋数为箱规；扣袋数为该批次真实扣用）"/);
  assert.match(sheet,/"1","拼箱","11月25日","flour-scatter-a","12"/);
  assert.match(sheet,/"同批整箱","12月3日","flour-whole","20"/);
  await store.confirm(command(store,'later-bag',flourPickup([{sku:'flour',spec:'bag',quantity:1}])));
  assert.equal(dispatchSheet(store.lookup('csv-case')),sheet);
  const restored = await openLedger(flourCatalog(),{file:join(file,'orders.json')});
  assert.deepEqual(restored.lookup('csv-case').lines,receipt.lines);
});

test('带面粉规格的真实 HTTP 发布：报价、确认、下载清单与目录摘要一致',async t => {
  const root = await mkdtemp(join(tmpdir(),'harvest-case-http-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const directory = join(root,'release');
  await build(directory);
  const server = await startMarket(directory,{flour:true});
  t.after(() => server.close());
  const catalog = await (await fetch(server.url+'/api/catalog')).json();
  assert.equal(catalog.records.find(r => r.sku==='flour').specs[1].size,20);
  const pickup = flourPickup([{sku:'flour',spec:'case',quantity:2}]);
  const preview = await (await fetch(server.url+'/api/quote',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify(pickup)})).json();
  assert.ok(preview.ready);
  const order = await (await fetch(server.url+'/api/orders',{method:'POST',
    headers:{'content-type':'application/json'},
    body:JSON.stringify({requestId:'http-case',proof:preview.proof,pickup})})).json();
  assert.equal(order.number,'order-1');
  const csv = await (await fetch(server.url+'/api/packing/http-case')).text();
  assert.match(csv,/20 袋\/箱/);
  assert.match(csv,/flour-whole/);
  const detail = await (await fetch(server.url+'/api/product/flour')).json();
  assert.equal(detail.lots[0].mix,true);
});
