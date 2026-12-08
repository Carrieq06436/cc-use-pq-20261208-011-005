import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {build} from './build.js';
import {exercise,openChromium} from './browser.js';
import {checkBudget} from './trace.js';
import {compareProfiles} from './compare.js';

export async function measure(root) {
  const manifests = [];
  const profiles = [];
  await mkdir(root,{recursive:true});
  const browser = await openChromium();
  try {
    for (const mode of ['full','split']) {
      const directory = join(root,mode);
      const manifest = await build(directory,mode);
      manifests.push(manifest);
      for (const workload of ['desk','slow-mobile']) {
        profiles.push(await exercise(browser,directory,workload));
      }
    }
  } finally {
    await browser.close();
  }
  const comparisons = compareProfiles(manifests,profiles);
  const result = {manifests,profiles,comparisons};
  const report = join(root,'browser-report.json');
  await writeFile(report,JSON.stringify(result,null,2)+'\n');
  checkBudget(manifests,profiles);
  for (const manifest of manifests) {
    console.log(manifest.mode+' 首屏 JavaScript gzip '+manifest.initialGzip+' 字节');
  }
  for (const profile of profiles) {
    const metrics = profile.metrics;
    const flour = profile.flour;
    console.log([profile.mode,profile.workload,'Chromium '+profile.browser,profile.cards+' 件',
      '可查目录 '+metrics.firstViewMs.toFixed(1)+' ms',
      '首屏 '+metrics.firstViewBytes+' B',
      '竞争确认 '+profile.commitMs.toFixed(1)+' ms',
      '主线程阻塞 '+metrics.blocking.toFixed(1)+' ms',
    ].join(' · '));
    if (flour) {
      const v = flour.viewerTransmission;
      const b = flour.buyerTransmission;
      const packBytes = v.packingEditor.chunk?.network ?? v.entry?.network ?? 0;
      const pickBytes = v.pickingDetail.chunk?.network ?? (v.entry ? 0 : 0);
      const purchaseBytes = b.purchaseModal.chunk?.network ?? b.entry?.network ?? 0;
      console.log(['  面粉箱袋场景('+profile.mode+')',
        '装箱编辑→箱规结果 '+flour.packingCaseMs.toFixed(1)+' ms',
        '采购弹层编辑→结果 '+flour.caseEditMs.toFixed(1)+' ms',
        '批次详情 '+(v.batchDetail.chunk?.network ?? v.entry?.network ?? 0)+'B 脚本 + '+v.batchDetail.api.network+'B API',
        '装箱编辑脚本 '+packBytes+'B'+(v.packingEditor.chunk ? '' : '（合包内联入口）'),
        '拣货明细脚本 '+pickBytes+'B'+(v.pickingDetail.chunk ? '' : '（合包内联入口）'),
        '采购弹层脚本 '+purchaseBytes+'B + 报价 '+b.purchaseModal.quoteApi.network+'B',
        '纯目录页装箱/拣货模块 '+(flour.catalogOnly.packingLoaded || flour.catalogOnly.pickingLoaded ? '已加载(异常)' : '未加载'),
      ].join(' · '));
    }
  }
  for (const entry of comparisons) {
    console.log(entry.workload+' 实际首屏节省 '+entry.savedBytes+' B · 批次打开差值 '+
      entry.detailDifference.toFixed(1)+' ms · 采购单打开差值 '+entry.cartDifference.toFixed(1)+' ms');
  }
  console.log('详细浏览器及网络证据 '+report);
  return result;
}
