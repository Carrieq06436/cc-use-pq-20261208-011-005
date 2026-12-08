import {e as element,b as businessDay,t as table,a as action}from'./storefront-75d603d5.js';const issueText = {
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
    import('./picking-d330d376.js').then(module => {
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
}export{caseBlock as c,issueText as i,lineDetail as l,summarizeQuoteChange as s};