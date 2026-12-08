import {businessDay,money} from './contract.js';

function csv(value) {
  let text = String(value);
  if (/^[=+@\-\t\r]/.test(text)) text = "'"+text;
  return '"'+text.replaceAll('"','""')+'"';
}

function separators(sheet) {
  return '﻿'+sheet.map(row => row.map(csv).join(',')).join('\r\n')+'\r\n';
}
function bandName(band) {
  return band === 'chilled' ? '冷藏' : '常温';
}

function specLabel(row) {
  if (row.casePlan) return row.caseSpec?.label ?? ('整箱 '+row.casePlan.size+' 袋/箱');
  return row.spec === 'bag' ? '按袋零买' : '常规单位';
}

export function packingGroups(receipt) {
  const groups = new Map(receipt.consignments.map(consignment => [consignment.band,{
    ...consignment,
    parcels:[],
  }]));
  for (const row of receipt.lines) {
    const target = groups.get(row.band);
    // 批次扣用始终以商品基础计量单位（袋）记账；箱线的 row.unit 是“箱”，不能直接用作批次单位。
    const baseUnit = row.caseSpec?.baseUnit ?? row.unit;
    for (const lot of row.lots) {
      target.parcels.push({
        batch:lot.id,expiry:lot.expiry,quantity:lot.quantity,sku:row.sku,
        name:row.name,unit:baseUnit,
        spec:row.spec ?? null,specLabel:specLabel(row),
        caseSize:row.casePlan?.size ?? null,
      });
    }
  }
  return [...groups.values()];
}

function caseSection(sheet, receipt) {
  const caseLines = receipt.lines.filter(row => row.casePlan);
  if (!caseLines.length) return;
  sheet.push([],['整箱配箱明细（每箱袋数为箱规；扣袋数为该批次真实扣用）']);
  sheet.push(['温层','商品编号','展品','订购规格','箱规(袋/箱)','箱号','配箱方式','售卖时限','批次','扣袋数','批次到期']);
  for (const row of caseLines) {
    const band = receipt.consignments.find(item => item.band === row.band);
    for (const group of row.casePlan.groups) {
      for (const batch of group.batches) {
        sheet.push([
          band ? bandName(band.band) : '',row.sku,row.name,
          row.caseSpec?.label ?? '整箱',row.casePlan.size,group.no,
          group.kind === 'mixed' ? '拼箱' : '同批整箱',
          businessDay(group.window),batch.lotId,batch.bags,businessDay(batch.expiry),
        ]);
      }
    }
    // 按批次汇总的真实扣用，与上方每箱组成严格对应。
    sheet.push(['','','','箱扣用汇总','', '', '', '', '批次合计', '', '']);
    for (const lot of row.lots) {
      sheet.push(['',row.sku,row.name,'整箱扣用',row.casePlan.size,'','','',
        lot.id,lot.quantity,businessDay(lot.expiry)]);
    }
  }
}

export function dispatchSheet(receipt) {
  const sheet = [
    ['供货确认',receipt.number],
    ['确认编号',receipt.requestId],
    ['配送地',receipt.destination],
    ['到货日',businessDay(receipt.day)],
    ['商品小计',money(receipt.subtotal)],
    ['发运费用',money(receipt.freight)],
    ['合计',money(receipt.total)],
  ];
  for (const row of receipt.lines.filter(line => line.casePlan)) {
    sheet.push(['箱规',row.name+' · '+row.caseSpec.label+' · '+row.casePlan.size+
      ' '+row.caseSpec.baseUnit+'/箱 · 本次 '+row.casePlan.requested+' 箱 · 实配 '+
      row.casePlan.fulfillable+' 箱（同批 '+row.casePlan.sameBatchCases+' 箱，拼箱 '+
      row.casePlan.mixedCases+' 箱）']);
  }
  sheet.push([],
    ['温层','发货','到货','数量','运费'],
  );
  const groups = packingGroups(receipt);
  for (const group of groups) {
    sheet.push([bandName(group.band),businessDay(group.dispatch),businessDay(group.arrival),
      group.units,money(group.charge)]);
  }
  sheet.push([],['温层','商品编号','展品','计量单位','批次','批次数量','到期']);
  for (const group of groups) {
    for (const row of group.parcels) {
      sheet.push([bandName(group.band),row.sku,row.name,row.unit,row.batch,row.quantity,businessDay(row.expiry)]);
    }
  }
  caseSection(sheet,receipt);
  return separators(sheet);
}
