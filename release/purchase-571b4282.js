import {e as element,b as businessDay,a as action,l as labelled,r as request,t as table,c as recordCaseResult,m as money,d as totals,f as recordCaseEdit}from'./storefront-c95299e5.js';import {s as summarizeQuoteChange,l as lineDetail}from'./caseplan-b4e10c99.js';const recoveryKey = 'harvest-receipt-v1';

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

function mount(host, cart) {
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
}export{mount};