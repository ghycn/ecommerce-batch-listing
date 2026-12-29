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
    normalizeJdPublishUrl('https://wares-jdm.jd.com/ware/categorySelectNew?source=1'),
    JD_PUBLISH_ENTRY,
  );
  assert.equal(
    normalizeJdPublishUrl('//ware-jdm.jd.com/productlaunch/productIndex?source=1'),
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

test('普通发品保留类目名称里的斜线，保存方式只允许明确的安全按钮', () => {
  assert.deepEqual(jdCategorySegments('玩具乐器 > 乐器 > 巴松/大管'), [
    '玩具乐器',
    '乐器',
    '巴松/大管',
  ]);
  assert.deepEqual(jdCategorySegments('家居/收纳'), ['家居', '收纳']);
  assert.equal(normalizeJdPublishUrl('http://wares-jdm.jd.com/ware/categorySelectNew'), '');
  assert.equal(normalizeJdPublishUrl('https://passport.shop.jd.com/login'), '');
  const wait = resolveJdSaveActionLabel('放入待售').buttonPatterns;
  assert.ok(wait.includes('提交暂不上架'));
  for (const name of ['保存草稿', '仅保存', '保存', '提交', '提交并上架'])
    assert.ok(!wait.includes(name));
  assert.deepEqual(resolveJdSaveActionLabel('立即上架').buttonPatterns, []);
  assert.throws(() => buildJdSkuPlan({ code: 'x', skus: [{ single: '25', stock: '-1' }] }), /库存/);
});

test('京麦提交前定位失败可以修复重试，点击后断线保留提交记录', async () => {
  const { JdPublish } = require('../dist-electron/electron/platforms/jd-publish.js');
  const task = {};
  let clicks = 0;
  let ready = false;
  const publisher = new JdPublish({
    bridge: {
      eval: async (code) => {
        if (!ready) return { error: '未找到保存草稿' };
        if (code.includes(',true,')) {
          assert.ok(task.saveAttemptedAt);
          clicks++;
          throw Error('已断线');
        }
        return { label: '保存草稿' };
      },
    },
    guard() {},
    patch(values) {
      Object.assign(task, values);
    },
  });
  const product = { title: '测试', code: 'TEST', jd: { shelfTime: '保存草稿' } };
  await assert.rejects(publisher.submitDraft(task, product), /未找到保存草稿/);
  assert.equal(task.saveAttemptedAt, undefined);
  ready = true;
  await assert.rejects(publisher.submitDraft(task, product), /已断线/);
  await assert.rejects(publisher.submitDraft(task, product), /禁止重复/);
  assert.equal(clicks, 1);
  await assert.rejects(
    publisher.run({ productSnapshot: { jd: { shelfTime: '立即上架' } } }, {}),
    /只支持/,
  );
});
