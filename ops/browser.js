import {chromium} from 'playwright-core';
import {access,readFile} from 'node:fs/promises';
import {strict as assert} from 'node:assert';
import {boundStage,collectPage,interactiveEvidence,observePage,pairCaseTimings,summarizeTransmission} from './trace.js';
import {startMarket} from '../market/http.js';

export async function openChromium() {
  const executablePath = process.env.HARVEST_CHROMIUM ?? '/ms-playwright/chromium-1194/chrome-linux/chrome';
  await access(executablePath);
  return chromium.launch({headless:true,executablePath,timeout:15000,
    args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
}

export async function view(browser, url, performanceClass, errors = []) {
  const narrow = performanceClass === 'slow-mobile';
  const context = await browser.newContext({
    viewport:narrow ? {width:390,height:844} : {width:1280,height:900},
    serviceWorkers:'block',acceptDownloads:true,
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror',error => errors.push(error.message));
    await page.addInitScript(observePage);
    const session = await context.newCDPSession(page);
    await session.send('Network.enable');
    await session.send('Network.setCacheDisabled',{cacheDisabled:true});
    await session.send('Network.emulateNetworkConditions',{
      offline:false,latency:narrow ? 120 : 20,
      downloadThroughput:narrow ? 100000 : 625000,uploadThroughput:narrow ? 45000 : 400000,
    });
    await session.send('Emulation.setCPUThrottlingRate',{rate:narrow ? 4 : 1});
    const navigation = await page.goto(url);
    assert.equal(navigation.status(),200);
    await page.locator('body[data-ready="true"] [data-sku="corn"]').waitFor();
    return {page,context,release:await navigation.headerValue('x-release')};
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function detail(page) {
  await page.locator('[data-detail="corn"]').click();
  await page.locator('#batch-detail[data-ready="true"]').waitFor();
  assert.match(await page.locator('#batch-detail').textContent(),/corn-early.*corn-late/);
  await page.locator('#close-panel').click();
}

async function fill(page,qty,location) {
  await page.locator('[data-add="corn"]').click();
  await page.locator('#cart-open').click();
  await page.locator('#quote:not([disabled])').waitFor();
  const quantity = page.locator('[data-quantity="corn"]');
  await quantity.fill(String(qty));
  await quantity.press('Tab');
  await page.locator('#destination').selectOption(location);
  await page.locator('#delivery-day').selectOption('1');
  await page.locator('#quote').click();
}

async function waitProposal(page, ready) {
  const item = page.locator('#quote-result[data-feasible="'+ready+'"]');
  await item.waitFor();
  return item.textContent();
}

async function configureFlourCart(page,{spec=null,quantity}) {
  await page.locator('[data-add="flour"]').first().click();
  await page.locator('#cart-open').click();
  await page.locator('#quote:not([disabled])').waitFor();
  if (spec) await page.locator('[data-spec="flour"]').selectOption(spec);
  const input = page.locator('[data-quantity="flour"]');
  await input.fill(String(quantity));
  await input.press('Tab');
  await page.locator('#destination').selectOption('expo');
  await page.locator('#delivery-day').selectOption('1');
}

/**
 * 面粉箱/袋对照场景：
 * - 批次详情展示同批整箱、需拼箱、无法成箱三类本地库存；
 * - 装箱编辑与拣货明细按需加载并测量真实传输；
 * - 买手 C 先取得 3 箱组成报价，另一个买手 D 先取走拼箱零散袋（20 袋），
 *   C 的旧承诺 409，新报价区分箱数缺口；C 改报 2 箱同批整箱并确认、下载清单；
 * - 纯目录页不得加载装箱编辑、拣货明细或批次数据。
 */
export async function flourExercise(browser,directory,workload,errors=[]) {
  const extra = workload === 'slow-mobile' ? 100 : 0;
  const server = await startMarket(directory,{extra,flour:true});
  const contexts = [];
  const opened = [];
  try {
    const viewer = await view(browser,server.url,workload,errors);
    contexts.push(viewer.context); opened.push(viewer.page);
    const V = viewer.page;
    assert.equal(viewer.release,server.manifest.id);
    assert.equal(await V.locator('[data-sku]').count(),extra+7);

    // 1) 批次详情：五类批次与拼箱许可可见。
    await V.locator('[data-detail="flour"]').click();
    await V.locator('#batch-detail[data-ready="true"]').waitFor();
    const detailText = await V.locator('#batch-detail').textContent();
    for (const id of ['flour-whole','flour-scatter-a','flour-scatter-b','flour-nomix','flour-window']) {
      assert.match(detailText,new RegExp(id));
    }
    assert.match(detailText,/允许拼箱/);

    // 2) 装箱编辑：3 箱 = 2 同批整箱 + 1 拼箱。
    await V.locator('[data-packing-edit="flour"]').click();
    await V.locator('#packing-editor[data-ready="true"]').waitFor();
    // 报价按钮在配送选项加载完成后才启用，以此同步而非等待原生 option 可见。
    await V.locator('#packing-quote:not([disabled])').waitFor();
    await V.locator('#packing-cases').fill('3');
    await V.locator('#packing-quote').click();
    await V.locator('#packing-result[data-feasible="true"]').waitFor();
    const packingText = await V.locator('#packing-result').textContent();
    assert.match(packingText,/可履约\s*3\s*箱/);
    assert.match(packingText,/同批\s*2\s*箱/);
    assert.match(packingText,/拼箱\s*1\s*箱/);
    assert.match(packingText,/flour-scatter-a × 12/);
    assert.match(packingText,/flour-scatter-b × 8/);
    assert.match(packingText,/flour-whole × 20/);

    // 3) 拣货明细按需加载并展开逐箱扣袋。
    await V.locator('[data-picking-detail="flour"]').first().click();
    await V.locator('#picking-detail[data-ready="true"]').waitFor();
    const pickingText = await V.locator('#picking-detail').textContent();
    assert.match(pickingText,/拣货明细/);
    assert.match(pickingText,/flour-scatter-a 扣 12 袋/);
    assert.match(pickingText,/flour-scatter-b 扣 8 袋/);
    assert.match(pickingText,/flour-whole 扣 20 袋/);

    // 4) 4 箱超出能力：明确给出可成 3 箱与构成。
    await V.locator('#packing-cases').fill('4');
    await V.locator('#packing-quote').click();
    await V.locator('#packing-result[data-feasible="false"]').waitFor();
    const overflowText = await V.locator('#packing-result').textContent();
    assert.match(overflowText,/最多可成 3 箱/);

    const viewerTrace = await V.evaluate(collectPage);
    const viewerTransmission = summarizeTransmission(viewerTrace,server.manifest);
    const packingSamples = pairCaseTimings(viewerTrace.caseTimings);
    assert.ok(packingSamples.length > 0 && packingSamples[0].ms >= 0,'缺少装箱编辑到结果的时序样本');

    // 5) 纯目录对照页：不加载装箱/拣货/共享箱规模块，也不请求批次详情。
    const catalogOnly = await view(browser,server.url,workload,errors);
    contexts.push(catalogOnly.context); opened.push(catalogOnly.page);
    const catalogTrace = await catalogOnly.page.evaluate(collectPage);
    const catalogPaths = catalogTrace.assets.map(item => item.path);
    const catalogJs = catalogPaths.filter(path => path.startsWith('/assets/'));
    const packingLoaded = catalogPaths.some(path => /\/assets\/(packing|picking|caseplan)-/.test(path));
    const productCalls = catalogTrace.assets.filter(item => item.path.startsWith('/api/product/')).length;
    assert.equal(packingLoaded,false,'纯目录页提前加载了装箱/拣货模块');
    assert.equal(productCalls,0,'纯目录页提前请求了批次详情');

    // 6) 买手 C：采购弹层按整箱规格核算 3 箱并持有承诺。
    const buyer = await view(browser,server.url,workload,errors);
    contexts.push(buyer.context); opened.push(buyer.page);
    const C = buyer.page;
    await configureFlourCart(C,{spec:'case',quantity:3});
    await C.locator('#quote').click();
    await C.locator('#quote-result[data-feasible="true"]').waitFor();
    const cQuote0 = await C.locator('#quote-result').textContent();
    assert.match(cQuote0,/可履约\s*3\s*箱/);
    assert.match(cQuote0,/flour-scatter-a × 12/);
    assert.match(cQuote0,/flour-scatter-b × 8/);

    // 7) 另一个买手 D 先按袋取走全部零散袋（拼箱组 12+8）。
    const rival = await view(browser,server.url,workload,errors);
    contexts.push(rival.context); opened.push(rival.page);
    const D = rival.page;
    await configureFlourCart(D,{quantity:20});
    await D.locator('#quote').click();
    await D.locator('#quote-result[data-feasible="true"]').waitFor();
    const dQuote = await D.locator('#quote-result').textContent();
    assert.match(dQuote,/flour-scatter-a × 12/);
    assert.match(dQuote,/flour-scatter-b × 8/);
    await D.locator('#confirm').click();
    await D.locator('#receipt[data-number="order-1"]').waitFor();

    // 8) C 的旧箱报价被服务端拒绝：箱数缺口与组成变化有明确告示。
    await C.locator('#confirm').click();
    await C.locator('#change-notice[data-kind="capacity"]').waitFor();
    await C.locator('#quote-result[data-feasible="false"]').waitFor();
    const changeNotice = await C.locator('#change-notice').textContent();
    assert.match(changeNotice,/仅可成 2 箱/);
    assert.equal(await C.locator('#confirm').isDisabled(),true);

    // 9) C 改为 2 箱：只剩同批整箱 flour-whole，编辑到箱规结果计时并重新确认。
    const quantity = C.locator('[data-quantity="flour"]');
    await quantity.fill('2');
    await quantity.press('Tab');
    await C.locator('#quote').click();
    await C.locator('#quote-result[data-feasible="true"]').waitFor();
    const cQuote2 = await C.locator('#quote-result').textContent();
    assert.match(cQuote2,/可履约\s*2\s*箱/);
    assert.match(cQuote2,/flour-whole × 40/);
    assert.doesNotMatch(cQuote2,/flour-scatter/);
    await C.locator('#confirm:not([disabled])').waitFor();
    await C.locator('#confirm').click();
    await C.locator('#receipt[data-number="order-2"]').waitFor();
    const cReceipt = await C.locator('#receipt').textContent();
    assert.match(cReceipt,/20 袋\/箱/);
    assert.match(cReceipt,/flour-whole/);
    assert.doesNotMatch(cReceipt,/flour-scatter/);

    // 10) 下载清单稳定说明箱规与真实扣用。
    const downloadEvent = C.waitForEvent('download');
    await C.locator('#packing-download').click();
    const download = await downloadEvent;
    assert.equal(download.suggestedFilename(),'order-2.csv');
    const csv = await readFile(await download.path(),'utf8');
    assert.match(csv,/20 袋\/箱/);
    assert.match(csv,/flour-whole/);
    assert.doesNotMatch(csv,/flour-scatter/);

    const buyerTrace = await C.evaluate(collectPage);
    const buyerTransmission = summarizeTransmission(buyerTrace,server.manifest);
    const purchaseSamples = pairCaseTimings(buyerTrace.caseTimings);
    assert.ok(purchaseSamples.length >= 2,'缺少采购弹层编辑到箱规结果样本');

    // 11) 账本不变量：拼箱零散袋与同批整箱各只被扣一次。
    const stock = server.ledger.inspect('flour').lots.map(lot => [lot.id,lot.quantity]);
    assert.deepEqual(stock,[
      ['flour-whole',0],['flour-scatter-a',0],['flour-scatter-b',0],
      ['flour-nomix',7],['flour-window',6],
    ]);

    const api = server.requests.filter(item => item.path.startsWith('/api/'));
    const fourOhNines = api.filter(item => item.path === '/api/orders' && item.status === 409);
    assert.equal(fourOhNines.length,1);
    return {
      workload,cards:extra+7,browser:browser.version(),
      caseEditMs:purchaseSamples.at(-1).ms,
      packingCaseMs:packingSamples[0].ms,
      purchaseCaseSamples:purchaseSamples.map(sample => Number(sample.ms.toFixed(1))),
      packingCaseSamples:packingSamples.map(sample => Number(sample.ms.toFixed(1))),
      viewerTransmission,
      buyerTransmission,
      catalogOnly:{paths:catalogJs,packingLoaded,pickingLoaded:catalogPaths.some(p => /\/assets\/picking-/.test(p)),productCalls},
      stock,api,
      evidence:{
        packingComposition:packingText.replace(/\s+/g,' ').slice(0,400),
        overflow:overflowText.replace(/\s+/g,' ').slice(0,200),
        changeNotice:changeNotice.replace(/\s+/g,' '),
        receipt:cReceipt.replace(/\s+/g,' ').slice(0,400),
        csvHasCaseSpec:/20 袋\/箱/.test(csv),
      },
      observed:'同批整箱、拼箱与无法成箱库存均可见；另一买手先取零散袋后旧箱报价 409，重报 2 箱同批并确认下载，袋数无重复扣用',
    };
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    await server.close();
  }
}

export async function exercise(browser,directory,workload) {
  const extra = workload === 'slow-mobile' ? 100 : 0;
  const server = await startMarket(directory,{extra});
  const contexts = [];
  const errors = [];
  try {
    const buyer = await view(browser,server.url,workload,errors);
    contexts.push(buyer.context);
    assert.equal(buyer.release,server.manifest.id);
    const {page} = buyer;
    const cards = await page.locator('[data-sku]').count();
    assert.equal(cards,extra+6);
    await page.locator('#group').selectOption('fresh');
    await page.locator('#search-form button').click();
    await page.locator('[data-sku="oat"]').waitFor({state:'hidden'});
    await detail(page);
    await fill(page,6,'expo');
    assert.match(await waitProposal(page,true),/corn-early × 6/);
    const second = await view(browser,server.url,workload,errors);
    contexts.push(second.context);
    await detail(second.page);
    await fill(second.page,6,'expo');
    assert.match(await waitProposal(second.page,true),/corn-early × 6/);
    const started = performance.now();
    await second.page.locator('#confirm').click();
    await second.page.locator('#receipt[data-number="order-1"]').waitFor();
    await page.locator('#confirm').click();
    await page.getByText('报价已变化，请核算后再次确认').waitFor();
    assert.match(await waitProposal(page,true),/corn-late × 6/);
    assert.equal(await page.locator('#confirm').isDisabled(),true);
    await page.locator('#quote').click();
    await page.locator('#confirm:not([disabled])').waitFor();
    await page.locator('#confirm').click();
    await page.locator('#receipt[data-number="order-2"]').waitFor();
    const commitMs = performance.now()-started;
    const key = await page.locator('#order-key').inputValue();
    await page.locator('#close-panel').click();
    await page.reload();
    await page.locator('body[data-ready="true"]').waitFor();
    await page.locator('#cart-open').click();
    await page.locator('#order-key').fill(key);
    await page.locator('#recover').click();
    await page.locator('#receipt[data-number="order-2"]').waitFor();
    const attachment = page.waitForEvent('download');
    await page.locator('#packing-download').click();
    const file = await attachment;
    assert.equal(file.suggestedFilename(),'order-2.csv');
    const downloaded = await readFile(await file.path(),'utf8');
    assert.match(downloaded,/corn-late/);
    assert.doesNotMatch(downloaded,/corn-early/);
    const activeTrace = await second.page.evaluate(collectPage);
    const metrics = boundStage(activeTrace,server.manifest);
    const phases = interactiveEvidence(activeTrace,server.manifest);
    const previewMetrics = await page.evaluate(collectPage);
    const original = await second.page.locator('#receipt').textContent();
    const recovered = await page.locator('#receipt').textContent();
    const api = server.requests.filter(item => item.path.startsWith('/api/'));
    const recovery = api.find(item => item.path.startsWith('/api/order/'));
    assert.equal(recovery?.status,200);
    assert.equal(api.filter(item => item.path === '/api/orders' && item.status === 409).length,1);
    const flour = await flourExercise(browser,directory,workload,errors);
    assert.deepEqual(errors,[]);
    return {workload,cards,mode:server.manifest.mode,browser:browser.version(),commitMs,metrics,phases,
      recovery:{path:recovery.path,modal:previewMetrics.marks['purchase-ready'],original,recovered},
      api,flour,observed:'公开目录、旧报价409、晚批次重新确认与找回单据均正确；面粉箱袋拼箱场景与实测传输齐备'};
  } finally {
    for (const context of contexts) await context.close();
    await server.close();
  }
}
