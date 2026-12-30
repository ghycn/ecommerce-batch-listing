const fs = require('node:fs/promises');
const path = require('node:path');
const { importWebFile, knownUploads } = require('../dist-electron/electron/web-materials');
const { sanitizeProducts } = require('../dist-electron/electron/product-service');

const {
  exportProductFiles,
  productWorkbookTemplate,
} = require('../dist-electron/electron/workbook-export');
const templates = path.join(__dirname, '../resources/templates');
const templatePrefixes = { taobao: '淘宝', jd: '京东', douyin: '抖店', pdd: '' };
const fileRoutes = new Set(['export-template', 'export-product', 'export-selected']);
async function buildDownload(route, data, store, assets) {
  if (route === 'export-template') {
    if (
      !data ||
      typeof data.platform !== 'string' ||
      !Object.hasOwn(templatePrefixes, data.platform) ||
      !['blank', 'example'].includes(data.kind)
    )
      throw Error('请选择目标平台及模板');
    const filename =
      templatePrefixes[data.platform] +
      '商品资料' +
      (data.kind === 'blank' ? '模板' : '示例') +
      '.xlsx';
    return { filename, bytes: await fs.readFile(path.join(templates, filename)) };
  }
  let products;
  if (route === 'export-product') {
    products = sanitizeProducts(store, [data]);
  } else {
    if (
      !Array.isArray(data) ||
      !data.length ||
      data.length > 50 ||
      new Set(data).size !== data.length
    )
      throw Error('请选择 1 至 50 件不同的商品');
    const library = new Map(store.all('products').map((p) => [p.id, p]));
    products = data.map((id) => library.get(id));
    if (products.some((p) => !p)) throw Error('商品已变化，请刷新后重新选择');
  }
  const bytes = await exportProductFiles(
    products,
    (p) => path.join(templates, productWorkbookTemplate(p, [])),
    assets,
  );
  const filename =
    products.length === 1 ? '商品资料.xlsx' : '商品资料-' + products.length + '件.zip';
  return { filename, bytes };
}

// 仅供网页调试的窄接口。不要把 desktop IPC 或任意文件路径透给网页。
function createDevApi({
  store,
  assets,
  downloads,
  collector,
  pages,
  webAgent,
  origin,
  readOrderShops,
  unlockOrderShops,
  checkOrderSession,
  localPdd,
  drafts,
}) {
  let checking = false;
  const allowCli = !!pages && webAgent?.enabled === true;
  const library = (value = pages.library()) => ({
    ...value,
    ...(allowCli ? { webBackend: webAgent.selection() } : {}),
    ...(drafts?.learningSummary ? { draftLearning: drafts.learningSummary() } : {}),
  });
  const host = new URL(origin).host;
  const list = () => store.all('products').sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  return async (req, res, next) => {
    if (!req.url?.startsWith('/__goods/')) return next();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    function json(value, status = 200) {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(value));
    }
    if (
      req.headers.host !== host ||
      req.headers['sec-fetch-site'] !== 'same-origin' ||
      (req.headers.origin && req.headers.origin !== origin)
    )
      return json({ error: '仅限本机同源调试' }, 403);
    const route = req.url.slice('/__goods/'.length);
    const image = /^asset\/([0-9a-f]{64})$/.exec(route);
    if (image && req.method === 'GET') {
      const asset = store.all('assets').find((a) => a.id === image[1]);
      if (!asset) return json({ error: '图片不存在' }, 404);
      try {
        const bytes = await fs.readFile(path.join(assets, asset.id));
        res.setHeader('Content-Type', asset.format === 'png' ? 'image/png' : 'image/jpeg');
        res.end(bytes);
      } catch {
        json({ error: '图片文件不可用' }, 404);
      }
      return;
    }
    const binary = route === 'material-image' || route === 'material-workbook';
    if (
      !binary &&
      !fileRoutes.has(route) &&
      !(
        localPdd &&
        drafts &&
        ['pdd-login-open', 'pdd-login-confirm', 'pdd-login-cancel'].includes(route)
      ) &&
      route !== 'material-known' &&
      !(pages && ['page-scripts', 'page-script-update'].includes(route)) &&
      !(allowCli && ['agent-clis', 'web-agent-select'].includes(route)) &&
      !(drafts && route.startsWith('draft-')) &&
      !(checkOrderSession && route === 'check-order-session') &&
      !(unlockOrderShops && route === 'unlock-order-shops') &&
      !['load', 'save', 'remove', 'collect', 'cancel', 'order-shops'].includes(route)
    )
      return json({ error: '无此调试操作' }, 404);
    if (req.method !== 'POST') return json({ error: '请使用 POST' }, 405);
    if (
      req.headers.origin !== origin ||
      req.headers['content-type'] !== (binary ? 'application/octet-stream' : 'application/json')
    )
      return json({ error: '请求来源或格式无效' }, 403);
    try {
      if (binary)
        return json(await importWebFile(store, assets, req, route === 'material-workbook'));
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) return json({ error: '单次资料超过 16 MB，请分批保存' }, 413);
        chunks.push(chunk);
      }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
      if (fileRoutes.has(route)) {
        const { filename, bytes } = await buildDownload(route, data, store, assets);
        res.setHeader(
          'Content-Type',
          filename.endsWith('.zip')
            ? 'application/zip'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader(
          'Content-Disposition',
          "attachment; filename*=UTF-8''" + encodeURIComponent(filename),
        );
        res.setHeader('Content-Length', bytes.length);
        res.end(bytes);
        return;
      }
      if (drafts && route.startsWith('draft-')) {
        if (checking && route !== 'draft-status') return json({ error: '请等待店铺核对结束' }, 409);
        return json(await drafts.request(route, data));
      }
      switch (route) {
        case 'material-known':
          return json(await knownUploads(store, assets, data));
        case 'page-scripts':
          if (data !== null) throw Error('读取脚本无需参数');
          return json(library());
        case 'page-script-update':
          return json(library(pages.manage(data)));
        case 'agent-clis':
          if (data !== null) throw Error('检测安装无需参数');
          return json(await webAgent.installations());
        case 'web-agent-select':
          if (drafts?.busy || collector?.busy)
            return json({ error: '请等待采集或发品结束后再切换后端' }, 409);
          webAgent.select(data);
          pages.resetModel();
          return json(library());
        case 'load':
          return json(list());
        case 'order-shops': {
          if (data !== null) return json({ error: '读取店铺无需参数' }, 400);
          const directory = await readOrderShops();
          return json(checkOrderSession ? { ...directory, canCheckSession: true } : directory);
        }
        case 'unlock-order-shops':
          if (data !== null) return json({ error: '系统验证无需参数' }, 400);
          if (checking || drafts?.busy) return json({ error: '请等待当前核对或发品结束' }, 409);
          checking = true;
          try {
            await unlockOrderShops();
            return json({ unlocked: true });
          } catch {
            return json({ error: '未完成看板系统验证，请检查本机提示后重新解锁' }, 423);
          } finally {
            checking = false;
          }
        case 'pdd-login-open':
        case 'pdd-login-confirm':
        case 'pdd-login-cancel': {
          if (checking || drafts.busy) return json({ error: '请等待发品或登录核对结束' }, 409);
          checking = true;
          try {
            if (route === 'pdd-login-open') return json(await localPdd.open(data));
            if (route === 'pdd-login-cancel') {
              await localPdd.cancel(data);
              return json({ canceled: true });
            }
            await localPdd.confirm(data);
            return json({ verified: true });
          } finally {
            checking = false;
          }
        }
        case 'check-order-session':
          if (
            typeof data !== 'string' ||
            (!/^order:[a-f0-9]{64}$/.test(data) &&
              !(localPdd && /^localpdd:[a-f0-9]{64}$/.test(data)))
          )
            return json({ error: '请选择采集目录中的店铺' }, 400);
          if (checking || drafts?.busy) return json({ error: '请等待当前店铺核对结束' }, 409);
          checking = true;
          try {
            await checkOrderSession(data);
            return json({ verified: true });
          } catch {
            return json(
              {
                error: data.startsWith('localpdd:')
                  ? '请在本店拼多多窗口完成验证，返回商家后台首页后重试'
                  : '未能核对店铺身份，请在指标看板检查登录和店铺名称后重试',
              },
              400,
            );
          } finally {
            checking = false;
          }
        case 'save':
          store.saveProducts(sanitizeProducts(store, data));
          return json(list());
        case 'remove':
          if (
            !Array.isArray(data) ||
            !data.length ||
            data.length > 500 ||
            data.some((id) => typeof id !== 'string' || !id)
          )
            throw Error('商品选择无效');
          store.deleteProducts(data);
          return json(list());
        case 'collect':
          if (!data?.input || data.useBrowser || data.downloadDts)
            throw Error('网页调试只支持独立页面和本机店透视数据包');
          return json(
            await collector.collect(
              {
                input: data.input,
                matchDownloads: data.matchDownloads === true,
                useBrowser: false,
              },
              store,
              assets,
              downloads,
              undefined,
              pages,
            ),
          );
        case 'cancel':
          collector.cancel();
          return json(null);
      }
    } catch (err) {
      return json({ error: err.message || '调试请求失败' }, 400);
    }
  };
}
module.exports = { createDevApi };
