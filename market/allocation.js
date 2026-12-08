import {createHash} from 'node:crypto';
import {cleanPickup} from './contract.js';
import {endpoint, evaluateDelivery, summarizeDelivery} from './delivery.js';
import {isCaseSpec, planCaseRequest, resolveSpec} from './packing.js';

export function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function eligible(lots, slot, life, inventory) {
  const available = [];
  const excluded = {notReady:0, shelfLife:0, depleted:0};
  for (const lot of lots) {
    const quantity = inventory.get(lot.id) ?? 0;
    if (quantity === 0) {
      excluded.depleted++;
    } else if (lot.ready > slot.dispatch) {
      excluded.notReady += quantity;
    } else if (lot.expiry - slot.day < life) {
      excluded.shelfLife += quantity;
    } else {
      available.push({...lot,quantity});
    }
  }
  available.sort((a,b) => a.expiry-b.expiry || a.ready-b.ready || a.id.localeCompare(b.id));
  return {available,excluded};
}

/** 按 FEFO 从可用批次扣袋，并在协调库存上落账。 */
function allocateBags(available, wanted, stock) {
  const picked = [];
  let outstanding = wanted;
  for (const lot of available) {
    const current = stock.get(lot.id) ?? lot.quantity;
    const take = Math.min(outstanding,current);
    if (take <= 0) continue;
    stock.set(lot.id,current-take);
    picked.push({id:lot.id,quantity:take,expiry:lot.expiry});
    outstanding -= take;
    if (!outstanding) break;
  }
  return picked;
}

function casePlanView(plan) {
  return {
    size:plan.size,
    requested:plan.requested,
    fulfillable:plan.fulfillable,
    groups:plan.cases,
    sameBatchCases:plan.sameBatchCases,
    mixedCases:plan.mixedCases,
    compositionKey:plan.compositionKey,
  };
}

function quoteLine(catalog, stock, pickup, request) {
  const product = catalog.get(request.sku);
  const spec = resolveSpec(product,request.spec);
  const row = {
    sku:product.sku,name:product.name,band:product.band,
    unit:spec.unit,price:spec.price,min:spec.min,life:product.life,
    spec:request.spec ?? null,
    quantity:request.quantity,
  };
  if (request.quantity < spec.min) return {...row,issue:'MINIMUM'};
  const slot = evaluateDelivery(pickup.destination,pickup.day,product.band);
  if (slot.reason) return {...row,issue:slot.reason};
  const {available,excluded} = eligible(catalog.lots(product.sku),slot,product.life,stock);
  const amount = available.reduce((sum,lot) => sum+lot.quantity,0);
  const dispatch = slot.dispatch;
  const arrival = slot.day;

  if (isCaseSpec(spec)) {
    const plan = planCaseRequest(available,spec.size,request.quantity);
    if (!plan.complete) {
      return {...row,issue:'UNAVAILABLE',available:amount,excluded,dispatch,arrival,
        caseSize:spec.size,caseAvailable:plan.capacity,caseBreakdown:plan.capacityBreakdown};
    }
    // 箱计划的真实扣用先在协调库存上落账，同单的零买线只能使用剩余袋数。
    for (const deduction of plan.deductions) {
      stock.set(deduction.id,(stock.get(deduction.id) ?? 0)-deduction.quantity);
    }
    return {...row,available:amount,dispatch,arrival,
      caseSize:spec.size,
      caseSpec:{size:spec.size,baseUnit:product.unit,label:spec.label},
      casePlan:casePlanView(plan),
      lots:plan.deductions.map(({id,quantity,expiry}) => ({id,quantity,expiry})),
      value:spec.price*request.quantity};
  }

  if (amount < request.quantity) {
    return {...row,issue:'UNAVAILABLE',available:amount,excluded,dispatch,arrival};
  }
  return {...row,available:amount,dispatch,arrival,
    lots:allocateBags(available,request.quantity,stock),
    value:spec.price*request.quantity};
}

export function pricePickup(catalog, inventory, input) {
  const pickup = cleanPickup(input);
  const site = endpoint(pickup.destination);
  // 同一商品可能同时有按袋与按箱两行；共享一份协调库存，杜绝同一袋既算零买又算整箱。
  const stock = new Map(inventory);
  const lines = new Array(pickup.lines.length);
  const groups = new Map();
  pickup.lines.forEach((request,index) => {
    if (!groups.has(request.sku)) groups.set(request.sku,[]);
    groups.get(request.sku).push(index);
  });
  for (const indexes of groups.values()) {
    const ordered = [...indexes].sort((left,right) => {
      const leftSpec = resolveSpec(catalog.get(pickup.lines[left].sku),pickup.lines[left].spec);
      const rightSpec = resolveSpec(catalog.get(pickup.lines[right].sku),pickup.lines[right].spec);
      // 配箱约束更强，箱线先占用批次袋数，零买线再取余量。
      return Number(isCaseSpec(rightSpec))-Number(isCaseSpec(leftSpec));
    });
    for (const index of ordered) {
      lines[index] = quoteLine(catalog,stock,pickup,pickup.lines[index]);
    }
  }
  const ready = lines.every(row => !row.issue);
  const viable = lines.filter(row => !row.issue);
  const consignments = summarizeDelivery(pickup.destination,viable);
  const subtotal = viable.reduce((sum,row) => sum+row.value,0);
  const freight = consignments.reduce((sum,item) => sum+item.charge,0);
  const quote = {
    pickup, destination:site.label, lines, consignments, subtotal, freight,
    total:subtotal+freight, ready,
  };
  if (!ready) return {...quote,proof:null};
  // Remaining stock may change without changing any promise made by this quote.
  const promised = lines.map(({available,...line}) => line);
  return {...quote,proof:fingerprint({pickup,lines:promised,consignments,subtotal,freight})};
}
