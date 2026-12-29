const test = require('node:test');
const assert = require('node:assert/strict');
const {
  JD_MAIN_IMAGE_LIMIT,
  JD_DETAIL_IMAGE_LIMIT,
  JD_PUBLISH_ENTRY,
  JD_WARE_PUBLISH_ENTRY,
  normalizeJdPublishUrl,
  buildJdPublishEntries,
  jdCharLength,
  jdTitleProblem,
  jdImagePlan,
  jdPrice,
  jdQuantity,
  jdListingSettings,
  buildJdSkuPlan,
  buildJdAttributePlan,
  resolveJdSaveActionLabel,
  jdCategorySegments,
} = require('../dist-electron/electron/platforms/jd-publish.js');
const { BrowserBridge } = require('../dist-electron/electron/browser-bridge.js');
const { JD_LOGIN_URL, JD_WORKBENCH } = require('../dist-electron/electron/platforms/jd-login.js');

test('京东发品 URL 校验仅接受京麦官方域名并拒绝第三方地址', () => {
  assert.equal(
    normalizeJdPublishUrl('https://shop.jd.com/jdm/ware/publish/category'),
    JD_PUBLISH_ENTRY,
  );
  assert.equal(
    normalizeJdPublishUrl('//ware.shop.jd.com/ware/publish/category'),
    JD_WARE_PUBLISH_ENTRY,
  );
  assert.equal(normalizeJdPublishUrl('https://evil.example.com/publish'), '');
  assert.equal(normalizeJdPublishUrl('https://user:pass@shop.jd.com/publish'), '');

  const entries = buildJdPublishEntries({ publishUrl: 'https://item.shop.jd.com/custom/publish' });
  assert.equal(entries[0], 'https://item.shop.jd.com/custom/publish');
  assert.ok(entries.includes(JD_PUBLISH_ENTRY));
  assert.ok(entries.includes(JD_WARE_PUBLISH_ENTRY));
});

test('京麦连接只信任京东商家后台与登录来源，拒绝无关域名', () => {
  const bridge = new BrowserBridge(JD_WORKBENCH, [JD_LOGIN_URL, 'https://ware.shop.jd.com']);
  assert.doesNotThrow(() => bridge.checkTab({ success: true, tabId: 1, url: JD_WORKBENCH }));
  assert.doesNotThrow(() => bridge.checkTab({ success: true, tabId: 1, url: JD_LOGIN_URL }));
  assert.doesNotThrow(() =>
    bridge.checkTab({ success: true, tabId: 1, url: 'https://ware.shop.jd.com/ware/publish' }),
  );
  assert.throws(
    () => bridge.checkTab({ success: true, tabId: 1, url: 'https://www.jd.com/' }),
    /目标商家后台/,
  );
  assert.throws(
    () => bridge.checkTab({ success: true, tabId: 1, url: 'https://myseller.taobao.com/' }),
    /目标商家后台/,
  );
});

test('标题长度、图片计划、价格与库存计算', () => {
  assert.equal(jdCharLength('京东ABC'), 7);
  assert.equal(jdTitleProblem(''), '商品标题为空');
  assert.equal(jdTitleProblem('京东家用收纳箱大容量便携款'), null);
  assert.match(jdTitleProblem('中'.repeat(46)), /超长/);

  const imgPlan = jdImagePlan({
    main: Array.from({ length: 12 }, (_, i) => `m${i}.jpg`),
    detail: Array.from({ length: 55 }, (_, i) => `d${i}.jpg`),
    whiteBg: ['w1.jpg', 'w2.jpg'],
  });
  assert.equal(imgPlan.main.length, JD_MAIN_IMAGE_LIMIT);
  assert.equal(imgPlan.detail.length, JD_DETAIL_IMAGE_LIMIT);
  assert.equal(imgPlan.whiteBg.length, 1);
  assert.deepEqual(imgPlan.overflow, { main: 2, detail: 5 });

  assert.equal(
    jdPrice({
      skus: [
        { spec: 'A', group: '', single: '88.50', stock: '0' },
        { spec: 'B', group: '', single: '99.00', stock: '12' },
      ],
    }),
    '99.00',
  );
  assert.equal(
    jdQuantity({
      skus: [
        { spec: 'A', group: '', single: '88', stock: '5' },
        { spec: 'B', group: '', single: '99', stock: '12' },
      ],
    }),
    17,
  );
});

test('SKU 计划：单规格、单维多值、二维笛卡尔积重排以及缺项报错', () => {
  const single = buildJdSkuPlan({
    code: 'JD-S1',
    skus: [{ spec: '默认规格', group: '', single: '59.9', stock: '20' }],
  });
  assert.equal(single.multiSku, false);
  assert.equal(single.rows[0].price, '59.9');
  assert.equal(single.rows[0].code, 'JD-S1');

  // 乱序 2×2 规格应按维度顺序对齐重排
  const twoDim = buildJdSkuPlan({
    code: 'JD-M1',
    skus: [
      {
        spec: '红/L',
        options: [
          { name: '颜色', value: '红色' },
          { name: '尺码', value: 'L' },
        ],
        group: '',
        single: '120',
        stock: '10',
        code: 'R-L',
      },
      {
        spec: '蓝/M',
        options: [
          { name: '颜色', value: '蓝色' },
          { name: '尺码', value: 'M' },
        ],
        group: '',
        single: '110',
        stock: '8',
        code: 'B-M',
      },
      {
        spec: '红/M',
        options: [
          { name: '颜色', value: '红色' },
          { name: '尺码', value: 'M' },
        ],
        group: '',
        single: '115',
        stock: '5',
        code: 'R-M',
      },
      {
        spec: '蓝/L',
        options: [
          { name: '颜色', value: '蓝色' },
          { name: '尺码', value: 'L' },
        ],
        group: '',
        single: '125',
        stock: '6',
        code: 'B-L',
      },
    ],
  });
  assert.equal(twoDim.multiSku, true);
  assert.equal(twoDim.dimensions.length, 2);
  assert.deepEqual(
    twoDim.rows.map((r) => r.code),
    ['R-L', 'R-M', 'B-L', 'B-M'],
  );

  // 缺失组合必须拦截
  assert.throws(
    () =>
      buildJdSkuPlan({
        code: 'JD-BAD',
        skus: [
          {
            spec: '红/L',
            options: [
              { name: '颜色', value: '红色' },
              { name: '尺码', value: 'L' },
            ],
            group: '',
            single: '100',
            stock: '5',
          },
          {
            spec: '蓝/M',
            options: [
              { name: '颜色', value: '蓝色' },
              { name: '尺码', value: 'M' },
            ],
            group: '',
            single: '100',
            stock: '5',
          },
        ],
      }),
    /规格组合不完整/,
  );
});

test('发品默认设置、属性合并、类目拆分与保存方式映射', () => {
  const settings = jdListingSettings({});
  assert.equal(settings.packListing, '商品本体×1');
  assert.equal(settings.deliveryTime, '48小时');
  assert.equal(settings.shelfTime, '放入待售');

  assert.equal(resolveJdSaveActionLabel('保存草稿').mode, 'draft');
  assert.equal(resolveJdSaveActionLabel('放入待售').mode, 'wait');
  assert.equal(resolveJdSaveActionLabel('立即上架').mode, 'publish');

  assert.deepEqual(jdCategorySegments('家居日用 > 收纳整理 ＞ 收纳箱'), [
    '家居日用',
    '收纳整理',
    '收纳箱',
  ]);

  const attrs = buildJdAttributePlan({
    material: 'PP塑料',
    audience: '通用',
    foldable: '可折叠',
    attributes: [{ name: '风格', value: '简约', required: false }],
  });
  assert.equal(attrs.length, 4);
  assert.equal(attrs[0].name, '风格');
});
