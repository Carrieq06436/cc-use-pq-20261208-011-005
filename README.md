# 农品订货台

农交会批发买手可按目录查看展品，查阅一件商品的可发货日和批次余量，再对整份采购单核算到货资格、分批供货与运费。示例中展馆可自提，大同集散点仅承接常温货，杭州城区有单独的冷藏运费和停运日。商品、时间、价格、库存与订单为本地合成样本。

面粉（`flour`，河套雪麦面粉）同时支持两种规格：`bag` 按袋零买（¥16.80/袋）与 `case` 按整箱订购（箱规 20 袋/箱，¥316.00/箱）。整箱配箱遵守三条硬规则：同一售卖时限（批次 `window`，缺省取到期日）、同一发运条件（同一配送日/温层/发货槽位且通过保质期核验）、批次显式 `mix:true` 允许拼箱。单批余量足够时优先出“同批整箱”；零散袋只在同组内拼成“拼箱”；未允许拼箱或售卖时限不同的零散袋只能按袋零买。一次报价中同一商品的箱线与袋线共享协调库存，同一批袋数不会同时算给整箱和零买；并发取货后旧报价指纹失效并返回 409，新报价会区分“箱数不足”与“箱数仍够但箱内组成变化”。确认单与下载清单稳定写出箱规、逐箱组成、批次真实扣用和按批汇总，且不受后续余量变化影响。

报价明确列出批次、到期时间、商品金额和按温层合并的发运费用。提交时服务会核对这些承诺；因并发下单导致批次变化后，买手需重新核算并确认。已确认单据可用确认编号找回，也可下载供货清单。演示服务只监听回环地址，适用于本地单进程订货。

## 本地运行

在使用 Node.js 22.23.4 与锁定依赖的环境中运行：

```sh
npm test
npm run build
npm start
```

浏览器访问 `http://127.0.0.1:4173`。可设置 `PORT`、`HARVEST_ARCHIVE`。服务使用订单档案保留已确认承诺，无需网络或第三方服务。确认编号用于复查单据，应由买手保管。`npm start` 的目录包含面粉袋/箱样本；自动化测试与验收脚本或使用默认六件样本目录，或显式开启 `flour` 目录，计数断言互不影响。

`npm run acceptance` 用固定 Chromium 比较两种真实 Rollup 发布。用桌面与窄屏压力样本分别访问目录、按需打开批次及采购功能并争抢同一批次；此外运行面粉箱/袋对照场景：批次详情展示同批整箱（`flour-whole` 40 袋→2 箱）、同售卖时限拼箱（`flour-scatter-a` 12 + `flour-scatter-b` 8→1 箱）与无法成箱的零散批次（`flour-nomix` 7 袋未许可拼箱、`flour-window` 6 袋售卖时限不同），并加入另一个买手先按袋取走 20 袋零散袋的竞争次序。报告输出浏览器时序、实际网络字节（批次详情 `/api/product/flour`、装箱编辑 `packing-*.js`、拣货明细 `picking-*.js` 与采购弹层的传输）、从编辑箱规到箱规结果出现的毫秒数、纯目录页的按需加载边界，以及供货清单核对结果。可用 `HARVEST_CHROMIUM` 指向对应的 Chromium 可执行文件。详细报告在 `reports/browser-report.json`。

## 业务入口

- `GET /api/catalog` 支持 `q` 和 `group`；多规格商品的记录含 `specs`（`id/label/unit/price/min/size`），不含批次余量。商品批次通过 `GET /api/product/<sku>` 单独读取，返回 `specs` 与每批 `quantity/expiry/ready/window/mix`。
- `GET /api/delivery` 列出配送方案。`POST /api/quote` 接收 `destination`、`day`、`lines`。其中 `day` 从合成展会首日起算，`lines` 由 `sku`、可选 `spec`（如 `bag`/`case`）与 `quantity` 组成；同一商品的不同规格可各出现一行，同一规格不可重复。箱线返回 `casePlan`（箱规、可履约箱数、逐箱 `groups` 组成、`compositionKey`）与按袋汇总的真实 `lots` 扣用；箱能力不足时返回 `issue:'UNAVAILABLE'`、`caseAvailable` 与 `caseBreakdown`。
- `POST /api/orders` 接收 `requestId`、`pickup` 和报价返回的 `proof`。报价对应的承诺变化时返回 409 及当前报价（含新的 `casePlan`/`compositionKey`，前端提示箱数缺口或箱内组成变化）。相同确认请求可重试。
- `GET /api/order/<requestId>` 找回承诺，`GET /api/packing/<requestId>` 下载按温层分组、并附整箱配箱明细的供货清单。
