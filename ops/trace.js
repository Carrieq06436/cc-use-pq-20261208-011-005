export function observePage() {
  performance.setResourceTimingBufferSize(1600);
  globalThis.blocked = [];
  globalThis.caseTimings = [];
  new PerformanceObserver(list => {
    for (const item of list.getEntries()) {
      globalThis.blocked.push({start:item.startTime,duration:item.duration});
    }
  }).observe({type:'longtask',buffered:true});
}

export function collectPage() {
  return {
    marks:Object.fromEntries(performance.getEntriesByType('mark').map(entry => [entry.name,entry.startTime])),
    assets:performance.getEntriesByType('resource').map(entry => ({
      path:new URL(entry.name).pathname,start:entry.startTime,duration:entry.duration,
      network:entry.transferSize, encoded:entry.encodedBodySize, decoded:entry.decodedBodySize,
    })),
    longTasks:globalThis.blocked,
    caseTimings:globalThis.caseTimings ?? [],
    navigation:performance.getEntriesByType('navigation')[0].transferSize,
  };
}

/** 把编辑/结果事件配对为“从编辑到箱规结果出现”的样本。 */
export function pairCaseTimings(timings = []) {
  const samples = [];
  let lastEdit = null;
  for (const event of timings) {
    if (event.kind === 'edit') lastEdit = event.t;
    if (event.kind === 'result' && Number.isFinite(lastEdit) && event.t >= lastEdit) {
      samples.push({editAt:lastEdit,resultAt:event.t,ms:event.t-lastEdit});
      lastEdit = null;
    }
  }
  return samples;
}

function assetByPattern(assets, pattern) {
  return assets.find(item => pattern.test(item.path)) ?? null;
}

function apiTransfer(assets, path) {
  const matches = assets.filter(item => item.path === path);
  return {
    calls:matches.length,
    network:matches.reduce((sum,item) => sum+item.network,0),
    decoded:matches.reduce((sum,item) => sum+item.decoded,0),
  };
}

/** 批次详情、装箱编辑、拣货明细与采购弹层的真实网络传输汇总。 */
export function summarizeTransmission(raw, manifest) {
  const assets = raw.assets ?? [];
  const jsAsset = pattern => {
    const asset = assetByPattern(assets,pattern);
    if (!asset) return null;
    const name = asset.path.slice('/assets/'.length);
    const attributed = manifest?.assets?.[name]?.feature ?? [];
    return {path:asset.path,name,network:asset.network,decoded:asset.decoded,
      start:asset.start,duration:asset.duration,feature:attributed};
  };
  const entryName = manifest?.entry ? manifest.entry.replace(/[.*+?^${}()|[\]\\]/g,'\\$&') : null;
  const entryChunk = entryName ? jsAsset(new RegExp('/assets/'+entryName+'$')) : null;
  const batchChunk = jsAsset(/\/assets\/batches-/);
  const packingChunk = jsAsset(/\/assets\/packing-/);
  const pickingChunk = jsAsset(/\/assets\/picking-/);
  const caseplanChunk = jsAsset(/\/assets\/caseplan-/);
  const purchaseChunk = jsAsset(/\/assets\/purchase-/);
  const productApi = apiTransfer(assets,'/api/product/flour');
  const catalogApi = apiTransfer(assets,'/api/catalog');
  const deliveryApi = apiTransfer(assets,'/api/delivery');
  const quoteApi = apiTransfer(assets,'/api/quote');
  const ordersApi = apiTransfer(assets,'/api/orders');
  const packApi = assets.filter(item => item.path.startsWith('/api/packing/'));
  return {
    entry:entryChunk,
    batchDetail:{chunk:batchChunk,api:productApi,
      latencyMs:raw.marks?.['batch-data-ready'] === undefined ? null
        : raw.marks['batch-data-ready']-raw.marks['detail-start']},
    packingEditor:{chunk:packingChunk,sharedChunk:caseplanChunk,
      api:quoteApi,deliveryApi},
    pickingDetail:{chunk:pickingChunk},
    purchaseModal:{chunk:purchaseChunk,sharedChunk:caseplanChunk,catalogApi,deliveryApi,
      quoteApi,ordersApi,
      openMs:raw.marks?.['purchase-ready'] === undefined ? null
        : raw.marks['purchase-ready']-raw.marks['purchase-start']},
    packingDownload:{calls:packApi.length,
      network:packApi.reduce((sum,item) => sum+item.network,0)},
  };
}

export function boundStage(measurement, manifest) {
  const {marks,assets,navigation,longTasks} = measurement;
  const boundary = marks['list-ready'];
  if (!Number.isFinite(boundary) || boundary < 0) throw new Error('缺少可见目录的时间标记');
  const initial = assets.filter(resource => resource.start <= boundary);
  const name = item => item.path.slice('/assets/'.length);
  for (const entry of assets.filter(item => item.path.startsWith('/assets/'))) {
    if (manifest.assets[name(entry)]?.bytes !== entry.decoded) {
      throw new Error('浏览器资源与构建清单长度不一致：'+entry.path);
    }
  }
  return {
    firstViewMs:boundary,navigation,
    firstViewBytes:navigation+initial.reduce((sum,entry) => sum+entry.network,0),
    startupJavaScript:initial.filter(item => item.path.endsWith('.js')).map(name),
    assetRequests:assets.filter(resource => resource.path.startsWith('/assets/')),
    detailLatency:marks['batch-data-ready'] === undefined ? null :
      marks['batch-data-ready']-marks['detail-start'],
    quoteReady:marks['purchase-ready'] === undefined ? null :
      marks['purchase-ready']-marks['purchase-start'],
    longTasks,
    blocking:longTasks.reduce((sum,entry) => sum+Math.max(0,entry.duration-50),0),
  };
}

export function checkBudget(manifests, profiles) {
  const full = manifests.find(item => item.mode === 'full');
  const split = manifests.find(item => item.mode === 'split');
  if (!full || !split || split.initialGzip > full.initialGzip * .78 || split.initialGzip > 5800) {
    throw new Error('拆包版的首屏脚本未达到体积预算');
  }
  for (const result of profiles) {
    const manifest = manifests.find(item => item.mode === result.mode);
    const facts = result.metrics;
    if (facts.firstViewMs > 6500 || facts.firstViewBytes > 48000 ||
        result.commitMs > 5500 || facts.blocking > 2000) {
      throw new Error('实际浏览器保障超限：'+result.mode+' '+result.workload);
    }
    if (facts.startupJavaScript.some(name => !manifest.initial.includes(name))) {
      throw new Error('首屏提前请求了后续功能');
    }
    if (facts.startupJavaScript.length !== manifest.initial.length) {
      throw new Error('首屏资源与发布依赖闭包不一致');
    }
    if (result.mode === 'split') {
      for (const [file, stage] of [['batches.js','detail'],['purchase.js','purchase']]) {
        const asset = facts.assetRequests.find(resource => manifest.assets[resource.path.slice(8)]?.feature?.includes(file));
        if (!asset || asset.start <= facts.firstViewMs || !(stage === 'detail' ? facts.detailLatency : facts.quoteReady)) {
          throw new Error('按需入口没有通过真实交互加载：'+file);
        }
      }
    }
    const flour = result.flour;
    if (flour) {
      if (!Number.isFinite(flour.caseEditMs) || flour.caseEditMs <= 0 || flour.caseEditMs > 6000) {
        throw new Error('箱规编辑到结果时间超限或缺失：'+result.mode+' '+result.workload+' '+flour.caseEditMs);
      }
      if (!Number.isFinite(flour.packingCaseMs) || flour.packingCaseMs <= 0 || flour.packingCaseMs > 6000) {
        throw new Error('装箱编辑到箱规结果时间超限：'+result.mode+' '+result.workload);
      }
      if (flour.catalogOnly.packingLoaded || flour.catalogOnly.pickingLoaded ||
          flour.catalogOnly.productCalls !== 0) {
        throw new Error('纯目录页不应加载装箱编辑、拣货明细或批次详情：'+result.mode+' '+result.workload);
      }
      const viewer = flour.viewerTransmission;
      const buyer = flour.buyerTransmission;
      if (result.mode === 'split') {
        // 拆包发布：装箱编辑、拣货明细、批次详情与采购弹层必须是各自独立且真实传输的按需块。
        if (!viewer?.batchDetail?.chunk?.network || !viewer?.packingEditor?.chunk?.network ||
            !viewer?.pickingDetail?.chunk?.network || !buyer?.purchaseModal?.chunk?.network) {
          throw new Error('面粉按需模块缺少独立脚本传输样本：'+result.mode+' '+result.workload);
        }
        const featureOf = chunk => chunk?.feature ?? [];
        if (!featureOf(viewer.packingEditor.chunk).includes('packing.js') ||
            !featureOf(viewer.pickingDetail.chunk).includes('picking.js')) {
          throw new Error('装箱/拣货块的模块归属不正确：'+result.mode+' '+result.workload);
        }
      } else {
        // 合包发布：所有功能内联在入口块，入口必须有真实传输且清单包含全部新模块。
        const entry = viewer?.entry ?? buyer?.entry;
        const features = manifest.assets[manifest.entry]?.feature ?? [];
        if (!entry?.network || !['batches.js','packing.js','picking.js','purchase.js','caseplan.js']
          .every(file => features.includes(file))) {
          throw new Error('合包入口未内联箱规功能或缺少真实传输：'+result.mode+' '+result.workload);
        }
      }
      if (!viewer?.batchDetail?.api?.calls || !viewer?.packingEditor?.api?.calls) {
        throw new Error('批次详情或箱规报价缺少真实 API 传输记录：'+result.mode+' '+result.workload);
      }
      if (!buyer?.purchaseModal.quoteApi?.calls || !buyer.purchaseModal.ordersApi?.calls) {
        throw new Error('采购弹层缺少脚本/报价/确认传输样本：'+result.mode+' '+result.workload);
      }
      if (JSON.stringify(flour.stock) !== JSON.stringify([
        ['flour-whole',0],['flour-scatter-a',0],['flour-scatter-b',0],
        ['flour-nomix',7],['flour-window',6],
      ])) {
        throw new Error('面粉批次扣用不变量被破坏：'+JSON.stringify(flour.stock));
      }
    }
  }
}

function durationBetween(marks,first,last) {
  const begin = marks[first];
  const end = marks[last];
  if (!Number.isFinite(begin) || !Number.isFinite(end) || end < begin) {
    throw new Error('缺少有序交互时间标记：'+first+' 至 '+last);
  }
  return end-begin;
}

export function interactiveEvidence(raw, manifest) {
  const {marks, assets, longTasks} = raw;
  const ordered = [
    ['catalogue',0,'list-ready'],
    ['batch','detail-start','batch-data-ready'],
    ['cart','purchase-start','purchase-ready'],
    ['quotation','quote-submit','quote-result'],
    ['commit','confirm-submit','purchase-result'],
  ];
  const phases = ordered.map(([label,first,last]) => {
    const start = first === 0 ? 0 : marks[first];
    const finish = marks[last];
    const ms = first === 0 ? finish : durationBetween(marks,first,last);
    const owned = assets.filter(entry => entry.start >= start && entry.start+entry.duration <= finish+30);
    return {
      label,ms,start,finish,
      transferred:owned.reduce((value,entry) => value+entry.network,0),
      scripts:owned.filter(entry => entry.path.endsWith('.js')).map(entry => ({
        name:entry.path.slice(8), network:entry.network,
      })),
      tasks:longTasks.filter(task => task.start >= start && task.start < finish),
    };
  });
  for (const phase of phases) {
    if (!Number.isFinite(phase.ms) || phase.ms < 0 || phase.transferred < 0) throw new Error('交互样本无效');
    for (const asset of phase.scripts) {
      if (!manifest.assets[asset.name] || asset.network <= 0) {
        throw new Error('没有真实网络脚本样本：'+asset.name);
      }
    }
  }
  const quote = assets.find(entry => entry.path === '/api/quote');
  const confirmation = assets.find(entry => entry.path === '/api/orders');
  if (!quote || !confirmation || quote.decoded <= 0 || confirmation.decoded <= 0) {
    throw new Error('报价或确认没有产生可核验的网络记录');
  }
  return phases;
}
