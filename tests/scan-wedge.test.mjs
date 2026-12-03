import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        let rel = decodeURIComponent(url.pathname);
        if (rel === '/') rel = '/index.html';
        const path = normalize(join(ROOT, rel));
        if (!path.startsWith(ROOT)) {
          res.writeHead(403);
          res.end('no');
          return;
        }
        const body = await readFile(path);
        res.writeHead(200, { 'Content-Type': MIME[extname(path)] || 'application/octet-stream' });
        res.end(body);
      } catch (err) {
        res.writeHead(404);
        res.end(String(err && err.message || err));
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function fulfillVendor(route, file) {
  const body = await readFile(join(ROOT, 'vendor', file));
  await route.fulfill({
    status: 200,
    contentType: 'application/javascript; charset=utf-8',
    body,
  });
}

const DB = {
  '06901234567890': '前导抽纸',
  '6901111222233': '苹果',
  '1234': '四位',
  '123': '三位',
  '042100005264': 'UPC商品',
  '00012345': '补零商品',
  '00012345678905': '商品甲',
  '12345678905': '商品乙',
};

async function openPage(browser, origin) {
  const page = await browser.newPage();
  const dialogs = [];
  page.on('dialog', async (d) => {
    dialogs.push(d.message());
    await d.accept();
  });
  await page.route('**/*xlsx.full.min.js', (route) => fulfillVendor(route, 'xlsx.full.min.js'));
  await page.route('**/*JsBarcode.all.min.js', (route) => fulfillVendor(route, 'JsBarcode.all.min.js'));
  await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__wms && window.__wms.build === 'scan-wedge-v3-gun');
  await page.evaluate((db) => window.__wms.setDatabase(db), DB);
  await page.waitForTimeout(80);
  return { page, dialogs };
}

async function logs(page) {
  return page.locator('#logList').innerText();
}

async function matchText(page) {
  return page.locator('#matchInfo').innerText();
}

function assertOne(list, label) {
  assert.equal(list.length, 1, label + ' => ' + JSON.stringify(list));
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('build marker and 最后收到 are in the page', async ({ page }) => {
  const html = await page.content();
  assert.match(html, /scan-wedge-v3-gun/);
  assert.match(html, /最后收到/);
  const line = await page.locator('#lastRawLine').innerText();
  assert.match(line, /最后收到/);
});

test('Enter submits immediately and does not double-fire', async ({ page }) => {
  await page.focus('#barcodeInput');
  await page.keyboard.type('6901111222233', { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('苹果'), null, { timeout: 120 });
  const raw = await page.locator('#lastRawValue').innerText();
  assert.match(raw, /6901111222233/);
  assert.match(raw, /回车/);
  await page.waitForTimeout(400);
  const text = await logs(page);
  assert.match(text, /匹配成功: 6901111222233 -> 苹果/);
  assert.doesNotMatch(text, /忽略重复扫码/);
  const hits = text.split('匹配成功: 6901111222233').length - 1;
  assert.equal(hits, 1);
});

test('no-Enter fast burst submits after idle, not before', async ({ page }) => {
  await page.focus('#barcodeInput');
  await page.keyboard.type('6901111222233', { delay: 1 });
  await page.waitForTimeout(70);
  assert.doesNotMatch(await matchText(page), /苹果/);
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('苹果'), null, { timeout: 500 });
  const raw = await page.locator('#lastRawValue').innerText();
  assert.match(raw, /停顿/);
  assert.match(raw, /6901111222233/);
});

test('idle does not submit fewer than 4 characters; Enter still does', async ({ page }) => {
  await page.focus('#barcodeInput');
  await page.keyboard.type('123', { delay: 1 });
  await page.waitForTimeout(320);
  assert.match(await matchText(page), /等待扫描条码/);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('三位'), null, { timeout: 150 });
});

test('4 character fast burst does auto-submit', async ({ page }) => {
  await page.focus('#barcodeInput');
  await page.keyboard.type('1234', { delay: 1 });
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('四位'), null, { timeout: 500 });
});

test('slow typing is not an auto barcode; Enter still submits', async ({ page }) => {
  await page.focus('#barcodeInput');
  await page.keyboard.type('1234', { delay: 130 });
  await page.waitForTimeout(280);
  assert.doesNotMatch(await matchText(page), /四位/);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('四位'), null, { timeout: 200 });
});

test('Tab ends the scan immediately', async ({ page }) => {
  await page.focus('#barcodeInput');
  await page.keyboard.type('6901111222233', { delay: 1 });
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('苹果'), null, { timeout: 120 });
  const raw = await page.locator('#lastRawValue').innerText();
  assert.match(raw, /Tab/);
});

test('unfocused page still captures a HID burst', async ({ page }) => {
  await page.evaluate(() => {
    document.getElementById('lockFocusChk').checked = false;
    document.getElementById('barcodeInput').blur();
    document.getElementById('btnConnect').focus();
  });
  await page.evaluate(() => {
    const code = '6901111222233';
    for (const ch of code) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }));
    }
  });
  assert.equal(await page.evaluate(() => document.getElementById('printQty').value), '1');
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('苹果'), null, { timeout: 500 });
});

test('typing in another field is not captured as a barcode', async ({ page }) => {
  await page.evaluate(() => { document.getElementById('lockFocusChk').checked = false; });
  await page.focus('#printQty');
  await page.keyboard.type('99', { delay: 20 });
  await page.waitForTimeout(280);
  const qty = await page.locator('#printQty').inputValue();
  assert.match(qty, /9/);
  assert.match(await matchText(page), /等待扫描条码/);
  const pending = await page.evaluate(() => window.__wms.getPending());
  assert.equal(pending, '');
});

test('手输 mode does not auto-submit a fast burst', async ({ page }) => {
  await page.click('button:has-text("手输")');
  assert.equal(await page.evaluate(() => window.__wms.isManual()), true);
  await page.focus('#barcodeInput');
  await page.keyboard.type('6901111222233', { delay: 1 });
  await page.waitForTimeout(320);
  assert.doesNotMatch(await matchText(page), /苹果/);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('苹果'), null, { timeout: 200 });
});

test('700ms duplicate debounce, then a later scan is accepted', async ({ page }) => {
  await page.focus('#barcodeInput');
  await page.keyboard.type('6901111222233', { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('苹果'));
  await page.keyboard.type('6901111222233', { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(40);
  let text = await logs(page);
  assert.match(text, /忽略重复扫码: 6901111222233/);
  assert.equal(text.split('匹配成功: 6901111222233').length - 1, 1);
  await page.waitForTimeout(720);
  await page.keyboard.type('6901111222233', { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(40);
  text = await logs(page);
  assert.equal(text.split('匹配成功: 6901111222233').length - 1, 2);
});

test('different code within the debounce window still matches', async ({ page }) => {
  await page.focus('#barcodeInput');
  await page.keyboard.type('6901111222233', { delay: 1 });
  await page.keyboard.press('Enter');
  await page.keyboard.type('1234', { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('四位'), null, { timeout: 200 });
});

test('leading zero, pad, fullwidth, UPC-E and ambiguous choice', async ({ page }) => {
  const lookup = await page.evaluate(() => ({
    lead: window.__wms.lookup('6901234567890'),
    full: window.__wms.lookup('６９０１１１１２２２２３３'),
    upc: window.__wms.lookup('04252614'),
    pad: window.__wms.lookup('12345'),
    exact: window.__wms.lookup('6901111222233'),
    many: window.__wms.lookup('012345678905'),
    expanded: window.__wms.expandUpcE('04252614'),
  }));
  assert.equal(lookup.expanded, '042100005264');
  assert.equal(lookup.lead.exact, false);
  assert.deepEqual(lookup.lead.matches.map((m) => m.name), ['前导抽纸']);
  assert.equal(lookup.full.exact, true);
  assert.equal(lookup.full.matches[0].name, '苹果');
  assert.equal(lookup.upc.matches.length, 1);
  assert.equal(lookup.upc.matches[0].name, 'UPC商品');
  assert.equal(lookup.pad.matches.length, 1);
  assert.equal(lookup.pad.matches[0].sku, '00012345');
  assert.equal(lookup.exact.exact, true);
  assert.equal(lookup.many.matches.length, 2);

  await page.focus('#barcodeInput');
  await page.keyboard.type('012345678905', { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('不会自动打印'), null, { timeout: 200 });
  const info = await matchText(page);
  assert.match(info, /商品甲/);
  assert.match(info, /商品乙/);
  assert.equal(await page.locator('#btnReprint').isDisabled(), true);
  await page.locator('.match-choice', { hasText: '商品甲' }).click();
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('商品甲'));
  const chosen = await matchText(page);
  assert.match(chosen, /匹配成功/);
  assert.doesNotMatch(chosen, /不会自动打印/);
});

test('input event burst (no keydown) auto-submits', async ({ page }) => {
  await page.evaluate(() => {
    const input = document.getElementById('barcodeInput');
    input.focus();
    input.value = '6901111222233';
    input.dispatchEvent(new InputEvent('input', { bubbles: true, data: '6901111222233' }));
  });
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('苹果'), null, { timeout: 500 });
  const raw = await page.locator('#lastRawValue').innerText();
  assert.match(raw, /停顿|回车/);
});

test('next scan updates UI while the previous print is still sending', async ({ page }) => {
  await page.evaluate(() => {
    window.__writes = 0;
    window.__release = null;
    window.__gate = new Promise((resolve) => { window.__release = resolve; });
    window.__wms.setPrinter({
      properties: { writeWithoutResponse: true, write: false },
      writeValueWithoutResponse() {
        window.__writes += 1;
        if (window.__writes === 1) return window.__gate;
        return Promise.resolve();
      },
      writeValue() { return this.writeValueWithoutResponse(); },
    });
  });
  await page.focus('#barcodeInput');
  await page.keyboard.type('6901111222233', { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__writes >= 1, null, { timeout: 2000 });
  const started = Date.now();
  await page.keyboard.type('1234', { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('四位'), null, { timeout: 200 });
  const elapsed = Date.now() - started;
  const writes = await page.evaluate(() => window.__writes);
  assert.ok(elapsed < 800, 'second scan took ' + elapsed + 'ms');
  assert.equal(writes, 1);
  assert.match(await matchText(page), /四位/);
  await page.evaluate(() => { if (window.__release) window.__release(); });
});

test('CPCL payload still has the HM-A300E bitmap program', async ({ page }) => {
  const head = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 8;
    c.height = 8;
    const cctx = c.getContext('2d');
    cctx.fillStyle = '#fff';
    cctx.fillRect(0, 0, 8, 8);
    cctx.fillStyle = '#000';
    cctx.fillRect(0, 0, 4, 8);
    const chunks = [];
    window.__wms.setPrinter({
      properties: { writeWithoutResponse: true, write: true },
      writeValueWithoutResponse(buf) {
        chunks.push(new Uint8Array(buf));
        return Promise.resolve();
      },
      writeValue(buf) { return this.writeValueWithoutResponse(buf); },
    });
    await printCurrentCanvas(2, c);
    let n = 0;
    chunks.forEach((x) => { n += x.length; });
    const all = new Uint8Array(n);
    let o = 0;
    chunks.forEach((x) => { all.set(x, o); o += x.length; });
    const text = new TextDecoder().decode(all);
    return {
      text,
      bytesPerRow: Math.ceil(8 / 8),
    };
  });
  assert.match(head.text, /^! 0 200 200 8 2\r\nPAGE-WIDTH 8\r\nCG 1 8 0 0 /);
  assert.match(head.text, /\r\nGAP-SENSE\r\nFORM\r\nPRINT\r\n$/);
});

test('header columns, scientific notation, leading zeros, fallback and full replace', async ({ page }) => {
  const headerCsv = [
    '备注,商品名称,条码数字,商品名称',
    'x,正确名,0690999888777,错误名',
    'x,科学名,6.90123E+12,不用这列',
    'x,数字名,6901234567890,不用这列',
  ].join('\n');
  const headerResult = await page.evaluate((csv) => window.__wms.importCsvText(csv), headerCsv);
  assert.equal(headerResult.ok, true);
  assert.equal(headerResult.headerMode, true);
  assert.equal(headerResult.methodMsg, '按表头定位：条码列=C列（表头「条码数字」），名称列=B列（表头「商品名称」）');
  assert.ok(headerResult.suspicious >= 1, 'suspicious ' + headerResult.suspicious);
  const db1 = await page.evaluate(() => window.__wms.getDatabase());
  assert.equal(db1['0690999888777'], '正确名');
  assert.equal(db1['6901230000000'], '科学名');
  assert.equal(db1['6901234567890'], '数字名');
  assert.equal(db1['错误名'], undefined);
  const note = await page.locator('#importMethodNote').innerText();
  assert.match(note, /按表头定位：条码列=C列（表头「条码数字」），名称列=B列（表头「商品名称」）/);
  const logText = await logs(page);
  assert.match(logText, /有 \d+ 行条码格式可疑/);
  assert.match(logText, /按表头定位：条码列=C列/);

  const cellResult = await page.evaluate(() => {
    const ws = {
      A1: { t: 's', v: '条码数字' },
      B1: { t: 's', v: '商品名称' },
      A2: { t: 'n', v: 6901555666777 },
      B2: { t: 's', v: '数字格' },
      A3: { t: 's', v: '6.90123456789E+12' },
      B3: { t: 's', v: '科学还原' },
      A4: { t: 'n', v: 123456789012, w: '00123456789012' },
      B4: { t: 's', v: '格式前导零' },
      '!ref': 'A1:B4',
    };
    return window.__wms.importWorkbook({ SheetNames: ['S'], Sheets: { S: ws } });
  });
  assert.equal(cellResult.headerMode, true);
  assert.match(cellResult.methodMsg, /条码列=A列（表头「条码数字」），名称列=B列（表头「商品名称」）/);
  const db2 = await page.evaluate(() => window.__wms.getDatabase());
  assert.equal(db2['0690999888777'], undefined);
  assert.equal(db2['6901555666777'], '数字格');
  assert.equal(db2['6901234567890'], '科学还原');
  assert.equal(db2['00123456789012'], '格式前导零');
  assert.ok(cellResult.suspicious >= 1);

  const fallback = await page.evaluate(() => window.__wms.importCsvText('SKU,名称\n6901111222233,苹果\n'));
  assert.equal(fallback.headerMode, false);
  assert.equal(fallback.methodMsg, '表头不匹配，使用默认位置：A 列条码、B 列商品名称');
  const db3 = await page.evaluate(() => window.__wms.getDatabase());
  assert.equal(db3['6901111222233'], '苹果');
  assert.equal(Object.keys(db3).length, 1);
  assert.equal(await page.locator('#importMethodNote').innerText(), '表头不匹配，使用默认位置：A 列条码、B 列商品名称');

  const emptyMsg = await page.evaluate(() => {
    window.__dialogs = [];
    const orig = window.alert;
    window.alert = (m) => { window.__dialogs.push(String(m)); };
    const res = window.__wms.importCsvText('条码数字,商品名称\n');
    window.alert = orig;
    return { res, dialogs: window.__dialogs };
  });
  assert.equal(emptyMsg.res.ok, false);
  assert.match(emptyMsg.dialogs.join('\n'), /已按表头「条码数字」「商品名称」/);
  assert.doesNotMatch(emptyMsg.dialogs.join('\n'), /请确保第1列为数字条码/);
});

test('file input CSV import preserves zeros and replaces the database', async ({ page, dialogs }) => {
  await page.evaluate(() => window.__wms.setDatabase({ OLDKEEP: '不应该留下' }));
  const csv = '条码数字,商品名称\n0690123000001,文件导入\n6.90123E+12,文件科学\n';
  await page.setInputFiles('#excelFile', {
    name: 'goods.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('\uFEFF' + csv, 'utf8'),
  });
  await page.waitForFunction(() => {
    const db = window.__wms.getDatabase();
    return db['0690123000001'] === '文件导入';
  });
  const db = await page.evaluate(() => window.__wms.getDatabase());
  assert.equal(db.OLDKEEP, undefined);
  assert.equal(db['6901230000000'], '文件科学');
  assert.ok(dialogs.some((m) => m.includes('按表头定位') && m.includes('条码列=A列')));
  assert.match(await page.locator('#importMethodNote').innerText(), /按表头定位/);
});

test('the page takes scanner-gun input and does not open the camera', async ({ page }) => {
  const html = await page.content();
  assert.doesNotMatch(html, /getUserMedia/);
  assert.doesNotMatch(html, /camVideo/);
  assert.doesNotMatch(html, /zxing/);
  assert.match(html, /扫码枪/);
  const placeholder = await page.locator('#barcodeInput').getAttribute('placeholder');
  assert.match(placeholder, /扫码枪/);
});

test('a gun read is kept exactly, including a bad check digit', async ({ page }) => {
  await page.evaluate(() => window.__wms.setDatabase({
    '73014661': 'CX-01怀表【绿】',
    '73014669': '不该出现的改正',
  }));
  await page.focus('#barcodeInput');
  await page.keyboard.type('73014661', { delay: 1 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('CX-01怀表【绿】'));
  const raw = await page.locator('#lastRawValue').innerText();
  const info = await matchText(page);
  assert.match(raw, /73014661/);
  assert.doesNotMatch(raw, /73014669/);
  assert.match(info, /73014661/);
  assert.doesNotMatch(info, /73014669/);
  assert.doesNotMatch(info, /不该出现的改正/);
});

const server = await startServer();
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
let failed = 0;
try {
  for (const t of tests) {
    const { page, dialogs } = await openPage(browser, origin);
    try {
      await t.fn({ page, dialogs });
      console.log('ok  ' + t.name);
    } catch (err) {
      failed++;
      console.error('FAIL ' + t.name);
      console.error(err);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
if (failed) {
  console.error(failed + ' test(s) failed');
  process.exit(1);
}
console.log('All ' + tests.length + ' tests passed');
