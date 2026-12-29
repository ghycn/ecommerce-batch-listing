const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseWorkbook } = require('../dist-electron/electron/importer.js');
const {
  exportProductWorkbook,
  productWorkbookTemplate,
} = require('../dist-electron/electron/workbook-export.js');
const {
  JD_TEMPLATE_FORMAT,
  isJdProduct,
  missingSkuImages,
  problems,
  requiresFreightTemplate,
} = require('../dist-electron/src/domain.js');

const TEMPLATES = path.join(__dirname, '..', 'resources', 'templates');
const BLANK = path.join(TEMPLATES, '京东商品资料模板.xlsx');
const EXAMPLE = path.join(TEMPLATES, '京东商品资料示例.xlsx');

test('仓库里的京东空白与示例模板存在且非空', () => {
  for (const file of [BLANK, EXAMPLE]) {
    assert.ok(fs.existsSync(file), `缺少模板文件 ${file}`);
    assert.ok(fs.statSync(file).size > 0, `模板文件为空 ${file}`);
  }
});

test('京东示例模板可导入、字段完整并通过校验，且导出再导入保持一致', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-jd-template-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const [product] = await parseWorkbook(EXAMPLE, dir);
  assert.equal(product.templateFormat, JD_TEMPLATE_FORMAT);
  assert.equal(isJdProduct(product), true);
  assert.equal(product.code, 'JD-DEMO-01');
  assert.equal(product.outerId, 'JD-OUTER-01');
  assert.equal(product.skus.length, 2);
  assert.equal(product.skus[0].single, '19.90');
  assert.equal(product.skus[0].code, 'JD-DEMO-01-STD');
  assert.equal(product.main.length, 3);
  assert.equal(product.detail.length, 2);
  assert.equal(product.jd?.packListing, '配色卡×1、收纳盒×1');
  assert.equal(product.jd?.deliveryTime, '48小时');
  assert.equal(product.jd?.shelfTime, '放入待售');
  assert.equal(product.jd?.weight, '0.35');
  assert.deepEqual(problems(product, 'jd'), []);
  assert.deepEqual(missingSkuImages(product, 'jd'), []);
  assert.equal(productWorkbookTemplate(product, []), '京东商品资料模板.xlsx');

  // 导出再导入一致性检查
  const exported = await exportProductWorkbook(product, BLANK, dir);
  const outFile = path.join(dir, 'roundtrip.xlsx');
  fs.writeFileSync(outFile, exported);
  const [back] = await parseWorkbook(outFile, dir);
  assert.equal(back.templateFormat, JD_TEMPLATE_FORMAT);
  assert.equal(back.code, product.code);
  assert.equal(back.title, product.title);
  assert.equal(back.skus.length, product.skus.length);
  assert.equal(back.skus[0].single, '19.90');
  assert.equal(back.main.length, 3);
  assert.equal(back.detail.length, 2);
  assert.deepEqual(back.jd, product.jd);
  assert.deepEqual(problems(back, 'jd'), []);
});

test('京东空白模板可解析，京东不强制运费模板与参考价', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-jd-blank-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const [blank] = await parseWorkbook(BLANK, dir);
  assert.equal(blank.templateFormat, JD_TEMPLATE_FORMAT);
  assert.equal(blank.code, '');
  assert.equal(requiresFreightTemplate('jd'), false);
  assert.equal(requiresFreightTemplate('pdd'), true);
});
