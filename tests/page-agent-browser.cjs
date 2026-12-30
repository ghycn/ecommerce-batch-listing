const { chromium } = require('playwright');

async function launchBrowser(t) {
  for (const options of [{}, { channel: 'chrome' }]) {
    try {
      const browser = await chromium.launch(options);
      t.after(() => browser.close());
      return browser;
    } catch (error) {
      if (!/not found|doesn't exist/.test(error.message)) throw error;
    }
  }
  t.skip('请运行 pnpm exec playwright install chromium');
}
module.exports = { launchBrowser };
