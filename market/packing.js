import {createHash} from 'node:crypto';
import {MarketError} from './contract.js';

export const BAG_SPEC = 'bag';
export const CASE_SPEC = 'case';

/**
 * 解析商品的订购规格。没有声明 specs 的旧商品只有一个基础计量单位规格，
 * 保持 {sku,quantity} 的既有报价形状。
 */
export function resolveSpec(product, specId) {
  const specs = Array.isArray(product.specs) ? product.specs : [];
  if (specId === undefined || specId === null || specId === '') {
    if (specs.length) return specs[0];
    return {id:'unit', label:product.unit, unit:product.unit, price:product.price,
      min:product.min, size:null};
  }
  const found = specs.find(item => item.id === specId);
  if (!found) {
    throw new MarketError(400,'UNKNOWN_SPEC','该商品没有此订购规格：'+specId);
  }
  return found;
}

export function isCaseSpec(spec) {
  return Number.isSafeInteger(spec?.size) && spec.size > 0;
}

/** 批次的售卖时限分组：显式 window 优先，否则以到期日作为同一售卖时限。 */
export function windowKey(lot) {
  return lot.window ?? lot.expiry;
}

function compositionHash(cases) {
  const canonical = cases.map(group => group.batches.map(batch => [batch.lotId,batch.bags]));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function canonicalCases(cases) {
  const sorted = [...cases].sort((a,b) => {
    const ea = Math.min(...a.batches.map(item => item.expiry));
    const eb = Math.min(...b.batches.map(item => item.expiry));
    if (ea !== eb) return ea-eb;
    if (a.kind !== b.kind) return a.kind === 'mixed' ? -1 : 1;
    return JSON.stringify(a.batches).localeCompare(JSON.stringify(b.batches));
  });
  return sorted.map((group,index) => ({...group,no:index+1}));
}

/**
 * 箱规配箱计划。
 *
 * 规则：
 * 1. 同一批次余量足够时，优先按“同批整箱”成箱，不需要拼箱许可；
 * 2. 跨批次拼箱只允许使用明确 mix:true 的批次，且售卖时限（window/到期日）
 *    必须相同；报价槽位已经保证同一发运条件（温层、发货日、保质期）；
 * 3. 每箱必须恰好装 size 袋，拼箱组剩余不足一箱的零散袋不进入箱计划；
 * 4. 本函数只读入参，扣减结果通过 deductions 返回，由调用方在协调库存时落账。
 */
export function assembleCases(eligible, size, limit = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('箱规必须为正整数');
  const remaining = new Map(eligible.map(lot => [lot.id,lot.quantity]));
  const produced = [];
  const deductions = [];
  const consume = (lotId,bags,expiry) => {
    remaining.set(lotId,remaining.get(lotId)-bags);
    const existing = deductions.find(item => item.id === lotId);
    if (existing) existing.quantity += bags;
    else deductions.push({id:lotId,quantity:bags,expiry});
  };

  // 第一阶段：同批整箱（按 FEFO 顺序消费批次）。
  for (const lot of eligible) {
    if (produced.length >= limit) break;
    const stock = remaining.get(lot.id) ?? 0;
    const ownCases = Math.floor(stock/size);
    for (let index = 0; index < ownCases && produced.length < limit; index++) {
      consume(lot.id,size,lot.expiry);
      produced.push({kind:'single',window:windowKey(lot),
        batches:[{lotId:lot.id,bags:size,expiry:lot.expiry}]});
    }
  }

  // 第二阶段：明确允许拼箱且售卖时限相同的批次组成拼箱。
  const groups = new Map();
  for (const lot of eligible) {
    if (lot.mix !== true) continue;
    if ((remaining.get(lot.id) ?? 0) <= 0) continue;
    const key = String(windowKey(lot));
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(lot);
  }
  const orderedGroups = [...groups.entries()].sort((a,b) => a[0].localeCompare(b[0],undefined,{numeric:true}));
  for (const [window, lots] of orderedGroups) {
    while (produced.length < limit) {
      // 先试探拼装，整箱凑齐后才扣减；凑不齐的零散袋不计入扣用。
      const tentative = [];
      let assembled = 0;
      for (const lot of lots) {
        const stock = remaining.get(lot.id) ?? 0;
        if (stock <= 0) continue;
        const bags = Math.min(size-assembled,stock);
        tentative.push({lot,bags});
        assembled += bags;
        if (assembled === size) break;
      }
      if (assembled < size) break;
      for (const {lot,bags} of tentative) consume(lot.id,bags,lot.expiry);
      produced.push({kind:'mixed',window:Number.isFinite(Number(window)) ? Number(window) : window,
        batches:tentative.map(({lot,bags}) => ({lotId:lot.id,bags,expiry:lot.expiry}))});
    }
  }

  const groupsOut = canonicalCases(produced);
  const sameBatchCases = groupsOut.filter(group => group.kind === 'single').length;
  const mixedCases = groupsOut.length-sameBatchCases;
  deductions.sort((a,b) => a.expiry-b.expiry || a.id.localeCompare(b.id));
  return {
    size,
    cases:groupsOut,
    deductions,
    sameBatchCases,
    mixedCases,
    compositionKey:compositionHash(groupsOut),
  };
}

/** 按买手请求的箱数给出可履约计划；不足时返回实际可成箱数与缺口。 */
export function planCaseRequest(eligible, size, wanted) {
  const planned = assembleCases(eligible,size,wanted);
  const capacity = assembleCases(eligible,size);
  return {
    ...planned,
    requested:wanted,
    fulfillable:planned.cases.length,
    capacity:capacity.cases.length,
    capacityBreakdown:{sameBatch:capacity.sameBatchCases,mixed:capacity.mixedCases},
    complete:planned.cases.length === wanted,
  };
}

/** 比较两份箱计划的组成签名；箱数相同但组成不同也能被识别。 */
export function sameCaseComposition(previous, next) {
  return !!previous && !!next && previous.compositionKey === next.compositionKey;
}

/** 供 UI/报告使用的稳定组成摘要。 */
export function describeCasePlan(plan, businessDay) {
  return plan.cases.map(group => ({
    no:group.no,
    kind:group.kind === 'mixed' ? '拼箱' : '同批整箱',
    window:businessDay ? businessDay(group.window) : group.window,
    batches:group.batches.map(batch => ({
      lot:batch.lotId,bags:batch.bags,
      expiry:businessDay ? businessDay(batch.expiry) : batch.expiry,
    })),
  }));
}
