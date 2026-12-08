import {e as element,a as action,r as request,t as table,b as businessDay}from'./storefront-c95299e5.js';function mount(host,cart,product,add) {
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
    import('./packing-704e4051.js').then(module => {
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
}export{mount};