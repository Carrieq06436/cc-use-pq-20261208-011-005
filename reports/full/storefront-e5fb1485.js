function money(minor) {
  return '¥' + (minor / 100).toFixed(2);
}

function businessDay(day) {
  return new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai', month:'long', day:'numeric',
  }).format(new Date(Date.UTC(2026, 10, 15 + day)));
}function element(tag,text='',attrs={}) {
  const item = document.createElement(tag);
  item.textContent = text;
  for (const [name,value] of Object.entries(attrs)) item.setAttribute(name,value);
  return item;
}

function action(text,handler,attrs={}) {
  const button = element('button',text,{type:'button',...attrs});
  button.addEventListener('click',handler);
  return button;
}

/** 箱规编辑/结果时间点：既写 Performance 标记，也追加供验收脚本配对的样本。 */
function recordCaseEdit() {
  try { performance.mark('case-edit-start'); } catch { /* 忽略标记限制 */ }
  try {
    const log = globalThis.caseTimings ?? (globalThis.caseTimings = []);
    log.push({kind:'edit',t:performance.now()});
  } catch { /* 量测不可用不影响业务 */ }
}

function recordCaseResult() {
  try { performance.mark('case-result'); } catch { /* 忽略标记限制 */ }
  try {
    const log = globalThis.caseTimings ?? (globalThis.caseTimings = []);
    log.push({kind:'result',t:performance.now()});
  } catch { /* 量测不可用不影响业务 */ }
}

function labelled(label,input) {
  const wrap = element('label',label);
  wrap.append(input);
  return wrap;
}

async function request(path, {data,signal} = {}) {
  const response = await fetch(path,{
    signal,
    ...(data ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)} : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.message),result,{status:response.status});
  return result;
}

function table(headings,rows) {
  const output = element('table');
  const head = element('thead');
  const fields = element('tr');
  for (const title of headings) fields.append(element('th',title,{scope:'col'}));
  head.append(fields);
  const body = element('tbody');
  for (const row of rows) {
    const record = element('tr');
    for (const value of row) record.append(value instanceof HTMLElement ? value : element('td',String(value)));
    body.append(record);
  }
  output.append(head,body);
  return output;
}

function totals(goods,freight,total) {
  const detail = element('dl','',{class:'totals'});
  for (const [title,value] of [['商品小计',goods],['发运费用',freight],['合计',total]]) {
    detail.append(element('dt',title),element('dd',money(value)));
  }
  return detail;
}const storageKey = 'harvest-cart-v1';

function restore(storage) {
  try {
    const list = JSON.parse(storage.getItem(storageKey));
    if (!Array.isArray(list)) return [];
    return list.filter(row => row && typeof row.name === 'string' && typeof row.unit === 'string' &&
      typeof row.sku === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(row.sku) &&
      (row.spec === undefined || row.spec === null ||
        (typeof row.spec === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(row.spec))) &&
      Number.isInteger(row.quantity) && row.quantity >= 1 && row.quantity <= 300).slice(0,12)
      .map(row => ({...row,spec:row.spec ?? null}));
  } catch {
    return [];
  }
}

function defaultSpec(item) {
  const specs = Array.isArray(item.specs) ? item.specs : [];
  return specs[0] ?? null;
}

function createCart(storage) {
  let rows = new Map(restore(storage).map(row => [row.sku,row]));
  const listeners = new Set();
  function write(next) {
    rows = next;
    const result = [...next.values()];
    try {
      storage.setItem(storageKey,JSON.stringify(result));
    } catch {
      // The open tab can still edit the cart when storage is unavailable.
    }
    for (const listener of listeners) listener(result.length);
  }
  return {
    selection() {
      return structuredClone([...rows.values()]);
    },
    count() {
      return rows.size;
    },
    quantity(sku) {
      return rows.get(sku)?.quantity ?? 0;
    },
    spec(sku) {
      return rows.get(sku)?.spec ?? null;
    },
    add(item) {
      if (rows.size === 12 && !rows.has(item.sku)) return false;
      const previous = rows.get(item.sku);
      const specDef = defaultSpec(item);
      const spec = previous?.spec ?? specDef?.id ?? null;
      const unit = previous?.unit ?? specDef?.unit ?? item.unit;
      const baseQuantity = specDef?.min ?? item.min;
      const quantity = Math.min(300,previous ? previous.quantity+1 : baseQuantity);
      write(new Map(rows).set(item.sku,{sku:item.sku,name:item.name,unit,quantity,spec}));
      return true;
    },
    set(sku,quantity) {
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > 300 || !rows.has(sku)) return false;
      const next = new Map(rows);
      if (quantity === 0) next.delete(sku);
      else next.set(sku,{...next.get(sku),quantity});
      write(next);
      return true;
    },
    setSpec(sku,spec,unit) {
      const current = rows.get(sku);
      if (!current || typeof spec !== 'string' || !unit) return false;
      write(new Map(rows).set(sku,{...current,spec,unit}));
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}function sessionStore() {
  try {
    return sessionStorage;
  } catch {
    return {getItem:() => null,setItem:() => {}};
  }
}

const cart = createCart(sessionStore());
const list = document.querySelector('#products');
const status = document.querySelector('#status');
const panel = document.querySelector('#panel');
const cartCount = document.querySelector('#count');
const cartOpen = document.querySelector('#cart-open');
const form = document.querySelector('#search-form');
let controller;
let panelVersion = 0;
let release = () => {};

function handleAdd(product) {
  const accepted = cart.add(product);
  status.textContent = accepted ? product.name+'已加入采购单' : '采购单最多选择十二种展品';
}

function render(records) {
  const cards = document.createDocumentFragment();
  for (const product of records) {
    const currency = money(product.price) + ' / ' + product.unit;
    const card = element('article','',{'data-sku':product.sku});
    const grade = element('p',product.band==='chilled' ? '冷藏' : '常温',{class:'band'});
    const detail = action('查看批次',event => openPanel('detail',event.currentTarget,product),{'data-detail':product.sku});
    const add = action('加入采购单',() => handleAdd(product),{'data-add':product.sku});
    add.setAttribute('aria-label','加入采购单：'+product.name);
    const controls = element('div','',{class:'row'});
    controls.append(detail,add);
    const pieces = [grade,element('h2',product.name),element('p',currency,{class:'price'})];
    if (Array.isArray(product.specs) && product.specs.length) {
      const hint = element('p','',{class:'spec-hint'});
      for (const spec of product.specs) {
        const text = spec.label+' · '+money(spec.price)+' / '+spec.unit+
          (spec.size ? '（'+spec.size+' '+product.unit+'/箱）' : '');
        hint.append(element('span',text,{class:'spec-chip'}));
      }
      pieces.push(hint);
    }
    pieces.push(controls);
    card.append(...pieces);
    cards.append(card);
  }
  list.replaceChildren(cards);
  list.dataset.total = records.length;
  status.textContent = records.length ? '找到 '+records.length+' 件展品' : '未找到符合条件的展品';
}

async function browse() {
  controller?.abort();
  const current = controller = new AbortController();
  const args = new URLSearchParams({
    q:document.querySelector('#keyword').value,
    group:document.querySelector('#group').value,
  });
  status.textContent = '正在查询展品';
  try {
    const found = await request('/api/catalog?'+args,{signal:current.signal});
    if (controller !== current) return;
    render(found.records);
    if (document.body.dataset.ready !== 'true') {
      document.body.dataset.ready = 'true';
      performance.mark('list-ready');
    }
  } catch (error) {
    if (error.name === 'AbortError') return;
    status.textContent = error.message;
    if (!document.body.dataset.ready) document.body.dataset.ready = 'error';
  }
}

function closePanel(origin) {
  panelVersion++;
  release();
  release = () => {};
  panel.hidden = true;
  panel.replaceChildren();
  delete panel.dataset.view;
  if (origin?.isConnected) origin.focus();
  else if (origin) cartOpen.focus();
}

async function openPanel(view,origin,product) {
  closePanel();
  const version = panelVersion;
  const close = action('关闭',() => closePanel(origin),{id:'close-panel'});
  const content = element('div');
  content.replaceChildren(element('p','正在加载',{role:'status'}));
  panel.replaceChildren(close,content);
  panel.hidden = false;
  panel.dataset.view = 'loading';
  close.focus();
  performance.mark(view+'-start');
  try {
    const feature = view === 'detail' ? await Promise.resolve().then(function(){return batches}) : await Promise.resolve().then(function(){return purchase});
    if (version !== panelVersion) return;
    release = feature.mount(content,cart,product,() => handleAdd(product));
    panel.dataset.view = view;
    performance.mark(view+'-ready');
  } catch (error) {
    if (version === panelVersion) {
      content.replaceChildren(element('p',error.message,{role:'alert'}));
      panel.dataset.view = 'error';
    }
  }
}

form.addEventListener('submit',event => {
  event.preventDefault();
  void browse();
});
cartOpen.addEventListener('click',() => openPanel('purchase',cartOpen));
panel.addEventListener('keydown',event => {
  if (event.key === 'Escape') panel.querySelector('#close-panel')?.click();
});
cartCount.textContent = cart.count();
cart.subscribe(count => {cartCount.textContent = count;});
void browse();function mount$3(host,cart,product,add) {
  const controller = new AbortController();
  let packingCleanup = null;
  const heading = element('h2',product.name);
  const status = element('p','正在读取批次',{role:'status'});
  const detail = element('div','',{id:'batch-detail'});
  const button = action('加入采购单',add,{class:'primary'});
  const current = element('p','',{id:'batch-selection'});
  const update = () => {current.textContent = '采购单已选 '+cart.quantity(product.sku)+' '+product.unit;};
  const unsubscribe = cart.subscribe(update);
  update();
  host.replaceChildren(heading,status,detail,button,current);

  function openPackingEditor(specs) {
    if (packingCleanup) {
      packingCleanup();
      packingCleanup = null;
    }
    document.querySelector('#packing-host')?.remove();
    const packingHost = element('div','',{id:'packing-host'});
    detail.append(packingHost);
    performance.mark('packing-import-start');
    Promise.resolve().then(function(){return packing}).then(module => {
      if (controller.signal.aborted) return;
      const enriched = {...product,specs:specs ?? product.specs};
      packingCleanup = module.mount(packingHost,enriched);
    }).catch(error => {
      packingHost.replaceChildren(element('p',error.message,{role:'alert'}));
    });
  }

  request('/api/product/'+product.sku,{signal:controller.signal}).then(result => {
    status.textContent = '';
    const hasCase = Array.isArray(result.specs) && result.specs.some(spec => Number.isInteger(spec.size) && spec.size > 0);
    const pieces = [
      element('p',result.description),
      element('p','起订 '+result.min+' '+result.unit+'，到货后至少保留 '+result.life+' 天售卖期。'),
    ];
    if (Array.isArray(result.specs) && result.specs.length) {
      const specLine = element('p','',{class:'spec-summary'});
      for (const spec of result.specs) {
        specLine.append(element('span',spec.label+'：'+spec.price+' 分/'+spec.unit+
          (spec.size ? '，箱规 '+spec.size+' '+result.unit+'/箱' : ''),{class:'spec-chip'}));
      }
      pieces.push(specLine);
    }
    pieces.push(table(['批次','可发货','到期','售卖时限','允许拼箱','账面余量'],result.lots.map(lot => [
      lot.id,businessDay(lot.ready),businessDay(lot.expiry),businessDay(lot.window ?? lot.expiry),
      lot.mix ? '是' : '否',lot.quantity+' '+result.unit,
    ])));
    if (hasCase) {
      const packingEntry = element('div','',{class:'row packing-entry'});
      const edit = action('装箱编辑（按箱规试配组成）',() => openPackingEditor(result.specs),
        {'data-packing-edit':result.sku});
      packingEntry.append(edit);
      pieces.push(packingEntry);
    }
    detail.append(...pieces);
    detail.dataset.ready = 'true';
    performance.mark('batch-data-ready');
  }).catch(error => {
    if (error.name !== 'AbortError') status.textContent = error.message;
  });
  return () => {
    unsubscribe();
    controller.abort();
    if (packingCleanup) packingCleanup();
  };
}var batches=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount$3});const issueText = {
  MINIMUM:'未到起订数量',DAY_UNAVAILABLE:'所选日无法到货',
  BAND_UNAVAILABLE:'线路无法承运该温层',UNAVAILABLE:'符合发运日及保质期的库存不足',
  UNKNOWN_SPEC:'没有该订购规格',
};

function lineKey(row) {
  return row.sku+'::'+(row.spec ?? '@default');
}

function briefComposition(plan) {
  if (!plan) return '';
  return plan.groups.map(group => group.batches
    .map(batch => batch.lotId+'×'+batch.bags).join('+')).join('；');
}

function capacityDetail(row) {
  if (row.issue !== 'UNAVAILABLE' || row.caseAvailable === undefined) {
    return row.available !== undefined ? ' · 可用 '+row.available+' '+row.unit : '';
  }
  const breakdown = row.caseBreakdown ?? {};
  return ' · 最多可成 '+row.caseAvailable+' 箱（同批 '+
    (breakdown.sameBatch ?? 0)+' 箱 · 拼箱 '+(breakdown.mixed ?? 0)+' 箱）';
}

/** 纯函数：对比买手上一次已核算报价与 409 新报价，区分箱数缺口与箱内组成变化。 */
function summarizeQuoteChange(previous, next) {
  const messages = [];
  let kind = 'none';
  if (!previous || !Array.isArray(previous.lines)) return {kind,messages};
  const previousMap = new Map(previous.lines.map(row => [lineKey(row),row]));
  for (const current of next.lines ?? []) {
    const before = previousMap.get(lineKey(current));
    if (!before) continue;
    const specName = current.unit ?? before.unit;
    if (current.issue && !before.issue) {
      if (current.issue === 'UNAVAILABLE' && current.caseAvailable !== undefined) {
        messages.push(current.name+'（'+specName+'）：原报价 '+
          (before.casePlan?.requested ?? before.quantity)+' 箱，批次变化后仅可成 '+
          current.caseAvailable+' 箱，需调整箱数或规格');
      } else {
        messages.push(current.name+'：'+(issueText[current.issue] ?? current.issue)+capacityDetail(current));
      }
      kind = 'capacity';
    } else if (!current.issue && !before.issue && current.casePlan && before.casePlan) {
      if (current.casePlan.compositionKey !== before.casePlan.compositionKey) {
        messages.push(current.name+'：箱数仍为 '+current.casePlan.fulfillable+
          ' 箱，但箱内批次组成已变化（原：'+briefComposition(before.casePlan)+
          ' → 现：'+briefComposition(current.casePlan)+'），必须重新确认新的箱内组成');
        if (kind !== 'capacity') kind = 'composition';
      }
    } else if (!current.issue && !before.issue) {
      const beforeLots = (before.lots ?? []).map(lot => lot.id+'×'+lot.quantity).join('，');
      const currentLots = (current.lots ?? []).map(lot => lot.id+'×'+lot.quantity).join('，');
      if (beforeLots !== currentLots) {
        messages.push(current.name+'：真实扣用批次已变化（'+currentLots+'），需重新确认');
        if (kind === 'none') kind = 'composition';
      }
    }
  }
  return {kind,messages};
}

function compositionTable(plan) {
  const rows = plan.groups.map(group => [
    String(group.no),
    group.kind === 'mixed' ? '拼箱' : '同批整箱',
    businessDay(group.window),
    group.batches.map(batch => batch.lotId+' × '+batch.bags+' 袋（'+businessDay(batch.expiry)+'到期）')
      .join('；'),
  ]);
  return table(['箱号','配箱方式','售卖时限','箱内批次与袋数'],rows);
}

function pickingButton(row) {
  const host = element('div','',{class:'picking-host'});
  const button = action('查看拣货明细',() => {
    button.disabled = true;
    Promise.resolve().then(function(){return picking}).then(module => {
      module.mount(host,{row});
    }).catch(error => {
      host.replaceChildren(element('p',error.message,{role:'alert'}));
      button.disabled = false;
    });
  },{'data-picking-detail':row.sku,class:'link-button'});
  const wrap = element('div','',{class:'picking-action'});
  wrap.append(button,host);
  return wrap;
}

/** 箱规格报价行的完整组成：箱规、可履约箱数、逐箱组成、批次真实扣用与拣货入口。 */
function caseBlock(row,{picking=true} = {}) {
  const plan = row.casePlan;
  const block = element('div','',{
    class:'case-block','data-composition-key':plan.compositionKey,
    'data-case-plan':'true',
  });
  const summary = element('p','',{class:'case-summary'});
  summary.append(
    document.createTextNode('箱规 '+plan.size+' '+row.caseSpec.baseUnit+'/箱 · 请求 '+
      plan.requested+' 箱 · 可履约 '),
    element('strong',String(plan.fulfillable),{'data-case-count':String(plan.fulfillable)}),
    document.createTextNode(' 箱（同批 '+plan.sameBatchCases+' 箱 · 拼箱 '+plan.mixedCases+' 箱）'),
  );
  block.append(summary,compositionTable(plan));
  block.append(element('p','真实扣用：'+(row.lots ?? []).map(lot =>
    lot.id+' × '+lot.quantity+' '+row.caseSpec.baseUnit).join('，'),{class:'deduction-line'}));
  if (picking) block.append(pickingButton(row));
  return block;
}

/** 报价/回执中一行商品的明细单元格内容。 */
function lineDetail(row) {
  if (row.issue) {
    const amount = row.caseAvailable !== undefined
      ? capacityDetail(row)
      : (row.available !== undefined ? ' · 可用 '+row.available+' '+row.unit : '');
    return element('span',(issueText[row.issue] ?? row.issue)+amount,{class:'issue-text'});
  }
  if (row.casePlan) return caseBlock(row);
  return (row.lots ?? []).map(lot =>
    lot.id+' × '+lot.quantity+'（'+businessDay(lot.expiry)+'到期）').join('，');
}const recoveryKey = 'harvest-receipt-v1';

function shipment(item) {
  return [
    item.band === 'chilled' ? '冷藏' : '常温',businessDay(item.dispatch),
    businessDay(item.arrival),item.units,money(item.charge),
  ];
}

function changeBanner(change) {
  const banner = element('div','',{id:'change-notice','data-kind':change.kind,role:'alert'});
  if (change.messages.length) {
    banner.append(element('p',change.kind === 'composition'
      ? '箱内组成发生变化，需要买手重新确认：'
      : '报价条件已变化，请重新核算：',{class:'change-title'}));
    for (const message of change.messages) banner.append(element('p','· '+message,{class:'change-message'}));
  }
  return banner;
}

function displayQuote(quote,{change=null} = {}) {
  const container = element('div','',{id:'quote-result','data-feasible':quote.ready});
  if (change && change.messages.length) container.append(changeBanner(change));
  const rows = quote.lines.map(row => [
    row.name,row.quantity+' '+row.unit,lineDetail(row),
    row.issue ? '不可报' : money(row.value),
  ]);
  container.append(element('h3',quote.ready ? '报价明细' : '部分商品暂无法承诺'),
    table(['展品','采购量','批次或箱内组成','商品金额'],rows),
    table(['温层','发货','到货','数量','运费'],quote.consignments.map(shipment)),
    totals(quote.subtotal,quote.freight,quote.total));
  return container;
}

function displayReceipt(receipt) {
  const section = element('section','',{id:'receipt','data-number':receipt.number});
  section.append(element('h3','已确认 · '+receipt.number),
    element('p',receipt.destination+' · '+businessDay(receipt.day)),
    element('p','确认编号 '+receipt.requestId,{id:'receipt-key'}));
  const rows = receipt.lines.map(row => [
    row.name,
    row.quantity+' '+row.unit+(row.casePlan ? '（箱规 '+row.casePlan.size+' '+row.caseSpec.baseUnit+'/箱）' : ''),
    lineDetail(row),
  ]);
  section.append(table(['展品','数量','确认批次与箱内组成'],rows),
    totals(receipt.subtotal,receipt.freight,receipt.total),
    element('a','下载供货确认清单（含箱规与逐批扣用）',{
      href:'/api/packing/'+encodeURIComponent(receipt.requestId),id:'packing-download',download:'',
    }));
  return section;
}

function mount$2(host, cart) {
  const destination = element('select','',{id:'destination',required:''});
  const day = element('select','',{id:'delivery-day'});
  for (let i=0;i<=6;i++) day.append(element('option',businessDay(i),{value:i}));
  const selection = element('div','',{id:'cart-lines'});
  const status = element('p','正在准备配送选项',{id:'quote-status',role:'status'});
  const result = element('div');
  const place = action('确认承诺',confirm,{id:'confirm',class:'primary'});
  const quote = action('核算报价',refresh,{id:'quote',class:'primary'});
  const restore = element('input','',{id:'order-key',placeholder:'确认编号',maxlength:48});
  try {
    restore.value = sessionStorage.getItem(recoveryKey) ?? '';
  } catch {
    restore.value = '';
  }
  const recover = action('找回单据',lookup,{id:'recover'});
  const controller = new AbortController();
  let dirty = 0;
  let loaded = false;
  let running = false;
  let active = null;
  let disposed = false;
  let recoveryId = 0;
  const specsBySku = new Map();

  function controls() {
    if (disposed) return;
    place.disabled = running || !active;
    quote.disabled = running || !loaded || cart.count() === 0;
    destination.disabled = !loaded || running;
    day.disabled = running;
    for (const control of selection.querySelectorAll('input,button,select')) control.disabled = running;
  }

  function change() {
    dirty++;
    active = null;
    result.replaceChildren();
    if (loaded) status.textContent = '请按当前采购条件重新核算';
    controls();
  }

  function markCaseEditIfNeeded(sku,specId) {
    const specs = specsBySku.get(sku) ?? [];
    const spec = specs.find(item => item.id === specId);
    if (spec && Number.isInteger(spec.size) && spec.size > 0) recordCaseEdit();
  }

  function render() {
    const rows = cart.selection();
    const items = rows.map(row => {
      const specs = specsBySku.get(row.sku) ?? [];
      const quantity = element('input','',{type:'number',value:row.quantity,min:1,max:300,
        'aria-label':row.name+'采购量','data-quantity':row.sku});
      quantity.addEventListener('change',() => {
        if (!cart.set(row.sku,quantity.valueAsNumber)) quantity.value = row.quantity;
        markCaseEditIfNeeded(row.sku,row.spec);
      });
      const count = element('td');
      count.append(quantity);
      const unitCell = element('td');
      unitCell.append(element('span',row.unit,{class:'unit-label'}));
      if (specs.length > 1) {
        const specSelect = element('select','',{'data-spec':row.sku,'aria-label':row.name+'订购规格'});
        for (const spec of specs) {
          specSelect.append(element('option',
            spec.label + (spec.size ? '（'+spec.size+' 袋/箱）' : ''),{value:spec.id}));
        }
        specSelect.value = row.spec ?? specs[0].id;
        specSelect.addEventListener('change',() => {
          const spec = specs.find(item => item.id === specSelect.value);
          if (spec && cart.setSpec(row.sku,spec.id,spec.unit)) {
            markCaseEditIfNeeded(row.sku,spec.id);
          }
        });
        unitCell.append(specSelect);
      }
      const remove = element('td');
      remove.append(action('移除',() => cart.set(row.sku,0),{'aria-label':'移除'+row.name}));
      return [row.name,unitCell,count,remove];
    });
    selection.replaceChildren(items.length ? table(['展品','单位/规格','采购量','操作'],items) :
      element('p','请先将展品加入采购单。'));
    controls();
  }

  function currentInput() {
    const lines = cart.selection().map(({sku,quantity,spec}) => {
      const line = {sku,quantity};
      if (spec) line.spec = spec;
      return line;
    });
    return {destination:destination.value,day:Number(day.value),lines};
  }

  async function refresh() {
    if (!loaded || running || !cart.count()) return;
    const token = ++dirty;
    active = null;
    running = true;
    controls();
    status.textContent = '正在核算';
    performance.mark('quote-submit');
    try {
      const version = await request('/api/quote',{data:currentInput(),signal:controller.signal});
      if (disposed || token !== dirty) return;
      result.replaceChildren(displayQuote(version));
      if (version.lines.some(row => row.casePlan)) recordCaseResult();
      if (version.ready) {
        active = {requestId:'req-'+crypto.randomUUID(),pickup:version.pickup,proof:version.proof,quote:version};
      }
      status.textContent = version.ready ? '可提交本次承诺' : '请调整采购量或配送条件';
      performance.mark('quote-result');
    } catch (error) {
      if (!disposed) status.textContent = error.message;
    } finally {
      running = false;
      controls();
    }
  }

  async function confirm() {
    if (!active || running) return;
    const pending = active;
    const previousQuote = pending.quote ?? null;
    const token = ++dirty;
    running = true;
    controls();
    status.textContent = '正在确认库存承诺';
    performance.mark('confirm-submit');
    restore.value = pending.requestId;
    try {
      sessionStorage.setItem(recoveryKey,pending.requestId);
    } catch {
      // The visible receipt key remains available if storage is restricted.
    }
    try {
      const command = {requestId:pending.requestId,proof:pending.proof,pickup:pending.pickup};
      const completed = await request('/api/orders',{data:command,signal:controller.signal});
      if (disposed || token !== dirty) return;
      result.replaceChildren(displayReceipt(completed));
      active = null;
      status.textContent = completed.repeated ? '已找回原确认单据' : '已取得库存承诺';
      performance.mark('purchase-result');
    } catch (error) {
      if (disposed || token !== dirty) return;
      status.textContent = error.message;
      if (error.code === 'QUOTE_CHANGED') {
        active = null;
        const change = summarizeQuoteChange(previousQuote,error.detail);
        result.replaceChildren(displayQuote(error.detail,{change}));
        if (error.detail.lines?.some(row => row.casePlan)) recordCaseResult();
        // 状态行保持既有承诺语义；箱数缺口/组成变化的细分证据在 #change-notice 中。
        status.textContent = '报价已变化，请核算后再次确认';
      }
    } finally {
      running = false;
      controls();
    }
  }

  async function lookup() {
    if (!restore.value) {
      status.textContent = '请填写确认编号';
      return;
    }
    const token = ++recoveryId;
    const version = dirty;
    try {
      const receipt = await request('/api/order/'+encodeURIComponent(restore.value.trim()),
        {signal:controller.signal});
      if (disposed || token !== recoveryId || version !== dirty) return;
      result.replaceChildren(displayReceipt(receipt));
      active = null;
      status.textContent = '已找回原确认单据';
      controls();
    } catch (error) {
      if (!disposed && token === recoveryId && version === dirty) status.textContent = error.message;
    }
  }

  const unsubscribe = cart.subscribe(() => {change(); render();});
  destination.addEventListener('change',change);
  day.addEventListener('change',change);
  host.replaceChildren(element('h2','采购单'),selection,
    labelled('配送地',destination),labelled('到货日',day),quote,place,status,result,
    element('h3','查询已确认单据'),labelled('确认编号',restore),recover);
  render();
  request('/api/delivery',{signal:controller.signal}).then(({destinations}) => {
    for (const item of destinations) destination.append(element('option',item.label,{value:item.id}));
    loaded = true;
    if (status.textContent === '正在准备配送选项') {
      status.textContent = '请选择配送条件并核算';
    }
    controls();
  }).catch(error => {
    if (!disposed) status.textContent = error.message;
  });
  // 目录摘要携带规格定义；失败时仍可按基础单位报价（旧商品不受影响）。
  request('/api/catalog',{signal:controller.signal}).then(({records}) => {
    for (const record of records) specsBySku.set(record.sku,record.specs ?? null);
    render();
  }).catch(() => {});
  return () => {
    disposed = true;
    controller.abort();
    unsubscribe();
  };
}var purchase=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount$2});/**
 * 装箱编辑（按需加载）：在批次详情内按箱规试配，可同时填写整箱数与零买袋数，
 * 调用报价服务得到可履约箱数、逐箱组成与真实批次扣用。确认承诺仍在采购弹层完成。
 */
function mount$1(host,product) {
  const controller = new AbortController();
  const specs = Array.isArray(product.specs) ? product.specs : [];
  const caseSpec = specs.find(spec => Number.isInteger(spec.size) && spec.size > 0);
  const bagSpec = specs.find(spec => spec.id === 'bag') ?? specs[0];
  performance.mark('packing-start');

  const casesInput = element('input','',{type:'number',id:'packing-cases',min:'1',max:'300',
    value:caseSpec ? '1' : '0','aria-label':product.name+'整箱数量'});
  const bagsInput = element('input','',{type:'number',id:'packing-bags',min:'0',max:'300',
    value:'0','aria-label':product.name+'零买袋数'});
  const destination = element('select','',{id:'packing-destination'});
  const day = element('select','',{id:'packing-day'});
  for (let index=0;index<=6;index++) day.append(element('option',businessDay(index),{value:String(index)}));
  day.value = '1';
  const status = element('p','正在准备配送条件',{id:'packing-status',role:'status'});
  const result = element('div');
  const quoteButton = action('核算箱规',refresh,{id:'packing-quote',class:'primary'});
  quoteButton.disabled = true;
  let deliveryLoaded = false;

  function markCaseEdit() {
    recordCaseEdit();
  }
  casesInput.addEventListener('input',markCaseEdit);
  casesInput.addEventListener('change',markCaseEdit);

  function lineFromInputs() {
    const cases = Number(casesInput.valueAsNumber) || 0;
    const bags = Number(bagsInput.valueAsNumber) || 0;
    const lines = [];
    if (cases > 0 && caseSpec) lines.push({sku:product.sku,spec:caseSpec.id,quantity:Math.min(300,cases)});
    if (bags > 0 && bagSpec && bagSpec.id !== caseSpec?.id) {
      lines.push({sku:product.sku,spec:bagSpec.id,quantity:Math.min(300,bags)});
    } else if (bags > 0 && !caseSpec) {
      lines.push({sku:product.sku,quantity:Math.min(300,bags)});
    }
    return lines;
  }

  function renderQuote(quote) {
    const box = element('div','',{id:'packing-result','data-feasible':String(quote.ready)});
    box.append(element('h3',quote.ready ? '箱规可履约' : '当前箱规暂无法履约'));
    for (const row of quote.lines) {
      if (row.issue) {
        box.append(element('p',row.name+'：'+(issueText[row.issue] ?? row.issue),
          {class:'issue-text','data-issue':row.issue}));
        if (row.caseAvailable !== undefined) {
          box.append(element('p','最多可成 '+row.caseAvailable+' 箱（同批 '+
            (row.caseBreakdown?.sameBatch ?? 0)+' · 拼箱 '+(row.caseBreakdown?.mixed ?? 0)+'）',
            {class:'case-summary'}));
        }
      } else if (row.casePlan) {
        box.append(element('h4',row.name+' · '+row.caseSpec.label));
        box.append(caseBlock(row));
      } else {
        box.append(element('p',row.name+' '+row.quantity+' '+row.unit+'：'+
          (row.lots ?? []).map(lot => lot.id+' × '+lot.quantity).join('，')));
      }
    }
    box.append(table(['商品小计','发运费用','合计'],[
      [money(quote.subtotal),money(quote.freight),money(quote.total)],
    ]));
    result.replaceChildren(box);
    if (quote.lines.some(row => row.casePlan)) recordCaseResult();
  }

  async function refresh() {
    if (!caseSpec && !bagSpec) return;
    const lines = lineFromInputs();
    if (!lines.length) {
      status.textContent = '请填写整箱数或零买袋数';
      return;
    }
    quoteButton.disabled = true;
    status.textContent = '正在核算箱规与批次组成';
    try {
      const quote = await request('/api/quote',{
        data:{destination:destination.value,day:Number(day.value),lines},
        signal:controller.signal,
      });
      renderQuote(quote);
      status.textContent = quote.ready ? '可按上述箱规与组成配货' : '请调整箱数、袋数或配送条件';
    } catch (error) {
      if (error.name !== 'AbortError') status.textContent = error.message;
    } finally {
      quoteButton.disabled = !deliveryLoaded;
    }
  }

  host.replaceChildren(
    element('h3','装箱编辑 · '+product.name,{class:'packing-title'}),
    element('p',caseSpec
      ? '箱规：每箱 '+caseSpec.size+' '+(product.unit === '袋' ? '袋' : product.unit)+
        '；仅同一售卖时限、同一发运条件且明确允许拼箱的批次可配成同一整箱。'
      : '该商品按基础单位订购。',{class:'packing-rule'}),
    labelled('整箱数量（箱）',casesInput),
    labelled('另购零买（'+(bagSpec?.unit ?? product.unit)+'）',bagsInput),
    labelled('配送地',destination),
    labelled('到货日',day),
    quoteButton,status,result,
  );
  // 输入控件需要在替换后保持网格布局，包一层容器不影响 id 查找。
  host.id = 'packing-editor';
  host.dataset.ready = 'true';
  performance.mark('packing-ready');

  request('/api/delivery',{signal:controller.signal}).then(({destinations}) => {
    for (const item of destinations) destination.append(element('option',item.label,{value:item.id}));
    destination.value = 'expo';
    deliveryLoaded = true;
    quoteButton.disabled = false;
    if (status.textContent === '正在准备配送条件') status.textContent = '请填写箱数或袋数并核算';
  }).catch(error => {
    if (error.name !== 'AbortError') status.textContent = error.message;
  });

  return () => controller.abort();
}var packing=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount$1});/**
 * 拣货明细（按需加载）：把箱计划展开为仓库可执行的逐箱、逐批次扣袋清单。
 * 数据来自已确认或已核算的报价行，不再次请求、不改变库存。
 */
function mount(host,{row} = {}) {
  if (!row || !row.casePlan) {
    host.replaceChildren(element('p','该商品没有箱规配箱计划。',{role:'status'}));
    host.dataset.ready = 'true';
    performance.mark('picking-ready');
    return () => {};
  }
  const plan = row.casePlan;
  host.replaceChildren();
  host.id = 'picking-detail';
  host.dataset.ready = 'true';
  host.append(element('h4','拣货明细 · '+row.name+'（箱规 '+plan.size+' '+(row.caseSpec?.baseUnit ?? '袋')+'/箱）'));

  const perCase = plan.groups.map(group => [
    '第 '+group.no+' 箱',
    group.kind === 'mixed' ? '拼箱' : '同批整箱',
    businessDay(group.window),
    group.batches.map(batch => batch.lotId+' 扣 '+batch.bags+' 袋').join('；'),
  ]);
  host.append(table(['箱号','配箱方式','售卖时限','拣货批次与扣袋'],perCase));

  const summary = (row.lots ?? []).map(lot => [
    lot.id,businessDay(lot.expiry),lot.quantity+' '+(row.caseSpec?.baseUnit ?? row.unit),
  ]);
  host.append(element('p','按批次汇总的真实扣用（同一批袋数只扣一次，不与零买或其他整箱重复）：',{class:'picking-note'}));
  host.append(table(['批次','到期','合计扣用'],summary));
  performance.mark('picking-ready');
  return () => {};
}var picking=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount});