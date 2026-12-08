import {e as element,b as businessDay,a as action,r as request,l as labelled,f as recordCaseEdit,t as table,m as money,c as recordCaseResult}from'./storefront-c95299e5.js';import {i as issueText,c as caseBlock}from'./caseplan-b4e10c99.js';/**
 * 装箱编辑（按需加载）：在批次详情内按箱规试配，可同时填写整箱数与零买袋数，
 * 调用报价服务得到可履约箱数、逐箱组成与真实批次扣用。确认承诺仍在采购弹层完成。
 */
function mount(host,product) {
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
}export{mount};