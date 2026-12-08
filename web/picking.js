import {businessDay} from '../market/contract.js';
import {element,table} from './client.js';

/**
 * 拣货明细（按需加载）：把箱计划展开为仓库可执行的逐箱、逐批次扣袋清单。
 * 数据来自已确认或已核算的报价行，不再次请求、不改变库存。
 */
export function mount(host,{row} = {}) {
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
}
