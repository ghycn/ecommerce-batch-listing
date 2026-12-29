const fs = require('node:fs/promises');
const path = require('node:path');
const { sanitizeProducts } = require('../dist-electron/electron/product-service');

// 仅供网页调试的窄接口。不要把 desktop IPC 或任意文件路径透给网页。
function createDevApi({ store, assets, downloads, collector, origin, readOrderShops }) {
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
    if (!['load', 'save', 'remove', 'collect', 'cancel', 'order-shops'].includes(route))
      return json({ error: '无此调试操作' }, 404);
    if (req.method !== 'POST') return json({ error: '请使用 POST' }, 405);
    if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')
      return json({ error: '请求来源或格式无效' }, 403);
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) return json({ error: '单次资料超过 16 MB，请分批保存' }, 413);
        chunks.push(chunk);
      }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
      switch (route) {
        case 'load':
          return json(list());
        case 'order-shops':
          if (data !== null) return json({ error: '读取店铺无需参数' }, 400);
          return json(await readOrderShops());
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
