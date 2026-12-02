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
  '73014661': 'CX-01怀表【绿】',
  '73009058': '另一只表',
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
  await page.waitForFunction(() => window.__wms && window.__wms.build === 'camera-scan-v2' && window.CamScanner && window.ZXing);
  await page.evaluate((db) => {
    window.__wms.setDatabase(db);
    window.__drawEan = function (digits, kind) {
      const L = { 0: [3, 2, 1, 1], 1: [2, 2, 2, 1], 2: [2, 1, 2, 2], 3: [1, 4, 1, 1], 4: [1, 1, 3, 2], 5: [1, 2, 3, 1], 6: [1, 1, 1, 4], 7: [1, 3, 1, 2], 8: [1, 2, 1, 3], 9: [3, 1, 1, 2] };
      const G = { 0: [1, 1, 2, 3], 1: [1, 2, 2, 2], 2: [2, 2, 1, 2], 3: [1, 1, 4, 1], 4: [2, 3, 1, 1], 5: [1, 3, 2, 1], 6: [4, 1, 1, 1], 7: [2, 1, 3, 1], 8: [3, 1, 2, 1], 9: [2, 1, 1, 3] };
      const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
      const module = 3;
      const h = 140;
      const quiet = 14;
      const runs = [];
      function add(widths) { widths.forEach((w) => runs.push(w)); }
      add([1, 1, 1]);
      if (kind === 'ean8') {
        for (const ch of digits.slice(0, 4)) add(L[ch]);
        add([1, 1, 1, 1, 1]);
        for (const ch of digits.slice(4)) add(L[ch]);
      } else {
        const parity = PARITY[digits[0]];
        const left = digits.slice(1, 7);
        for (let i = 0; i < 6; i++) add((parity[i] === 'L' ? L : G)[left[i]]);
        add([1, 1, 1, 1, 1]);
        for (const ch of digits.slice(7)) add(L[ch]);
      }
      add([1, 1, 1]);
      const total = quiet + runs.reduce((a, b) => a + b, 0) + quiet;
      const canvas = document.createElement('canvas');
      canvas.width = total * module;
      canvas.height = h + 24;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      let x = quiet * module;
      let black = true;
      for (const w of runs) {
        if (black) {
          ctx.fillStyle = '#000';
          ctx.fillRect(x, 12, w * module, h);
        }
        x += w * module;
        black = !black;
      }
      return canvas;
    };
  }, DB);
  return { page, dialogs };
}

async function logs(page) {
  return page.locator('#logList').innerText();
}

async function matchText(page) {
  return page.locator('#matchInfo').innerText();
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('page copy tells the user to use the camera and Bluefy, not a scanner gun', async ({ page }) => {
  const text = await page.locator('body').innerText();
  const html = await page.content();
  assert.doesNotMatch(text, /扫码枪/);
  assert.doesNotMatch(html, /扫码枪/);
  assert.doesNotMatch(html, /addEventListener\('keydown'/);
  assert.doesNotMatch(html, /lockFocusChk/);
  assert.match(text, /开始扫描/);
  assert.match(text, /后置摄像头/);
  assert.match(text, /手输/);
  assert.match(text, /Bluefy/);
  assert.match(text, /最后扫到/);
  const hints = await page.evaluate(() => ({
    bluefy: CamScanner.browserHintText({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Version/3.9.3 Bluefy/3.9.3', bluetooth: true }),
    safari: CamScanner.browserHintText({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1', bluetooth: false }),
    android: CamScanner.browserHintText({ ua: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36', bluetooth: false }),
  }));
  assert.match(hints.bluefy, /Bluefy/);
  assert.match(hints.bluefy, /相机/);
  assert.match(hints.safari, /Safari/);
  assert.match(hints.safari, /不能连接这台打印机/);
  assert.match(hints.safari, /Bluefy/);
  assert.doesNotMatch(hints.safari, /扫码枪/);
  assert.match(hints.android, /Chrome/);
  assert.match(hints.android, /Bluefy/);
});

test('camera errors explain permission, https, and a missing camera API in Chinese', async ({ page }) => {
  const msgs = await page.evaluate(() => ({
    insecure: CamScanner.describeCameraError({ code: 'INSECURE' }),
    denied: CamScanner.describeCameraError({ name: 'NotAllowedError' }),
    none: CamScanner.describeCameraError({ code: 'NO_CAMERA_API' }),
    missing: CamScanner.describeCameraError({ code: 'NO_DECODER' }),
    busy: CamScanner.describeCameraError({ name: 'NotReadableError' }),
  }));
  assert.match(msgs.insecure, /https/);
  assert.match(msgs.denied, /权限被拒绝/);
  assert.match(msgs.denied, /相机/);
  assert.match(msgs.none, /没有摄像头接口/);
  assert.match(msgs.missing, /没有加载成功/);
  assert.match(msgs.busy, /占用/);
  const notFound = await page.evaluate(() => CamScanner.describeCameraError(new DOMException('Requested device not found', 'NotFoundError')));
  assert.match(notFound, /没有找到可用的摄像头/);
  assert.doesNotMatch(notFound, /Requested device/);

  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
  });
  await page.click('#btnCamToggle');
  await page.waitForFunction(() => !document.getElementById('camError').classList.contains('hidden'));
  const shown = await page.locator('#camError').innerText();
  assert.match(shown, /摄像头权限被拒绝/);
  assert.equal(await page.evaluate(() => CamScanner.isRunning()), false);
  assert.equal(await page.locator('#btnCamToggle').innerText(), '开始扫描');
  assert.equal(await page.evaluate(() => document.getElementById('camVideo').srcObject), null);
});

test('fake camera starts from the button and stop turns the track off', async ({ page }) => {
  await page.click('#btnCamToggle');
  await page.waitForFunction(() => CamScanner.isRunning() && document.getElementById('camVideo').srcObject, null, { timeout: 4000 });
  assert.equal(await page.locator('#btnCamToggle').innerText(), '关闭摄像头');
  assert.equal(await page.locator('#camIdle').isHidden(), true);
  await page.evaluate(() => {
    window.__track = document.getElementById('camVideo').srcObject.getVideoTracks()[0];
  });
  assert.equal(await page.evaluate(() => window.__track.readyState), 'live');
  await page.evaluate(() => window.__wms.stopForLeave());
  await page.waitForFunction(() => !CamScanner.isRunning());
  assert.equal(await page.evaluate(() => window.__track.readyState), 'ended');
  assert.equal(await page.evaluate(() => document.getElementById('camVideo').srcObject), null);
  assert.equal(await page.locator('#camIdle').isHidden(), false);

  await page.click('#btnCamToggle');
  await page.waitForFunction(() => CamScanner.isRunning(), null, { timeout: 4000 });
  const hiddenStopped = await page.evaluate(() => {
    window.__track2 = document.getElementById('camVideo').srcObject.getVideoTracks()[0];
    try {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    } catch (e) {
      return 'undef';
    }
    document.dispatchEvent(new Event('visibilitychange'));
    return window.__track2.readyState;
  });
  if (hiddenStopped === 'undef') {
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await page.waitForFunction(() => !CamScanner.isRunning());
  } else {
    assert.equal(hiddenStopped, 'ended');
    assert.equal(await page.evaluate(() => CamScanner.isRunning()), false);
  }
});

test('decoded camera payload reuses match, and a second code is not blocked by the first', async ({ page }) => {
  await page.evaluate(() => {
    CamScanner.start = (video, cb) => {
      window.__camCb = cb;
      return Promise.resolve('zxing');
    };
  });
  await page.click('#btnCamToggle');
  await page.waitForFunction(() => window.__camCb);
  await page.evaluate(() => window.__camCb('6901111222233'));
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('苹果'));
  await page.evaluate(() => window.__camCb('6901111222233'));
  await page.waitForTimeout(40);
  let text = await logs(page);
  assert.match(text, /忽略重复扫码: 6901111222233/);
  assert.equal(text.split('匹配成功: 6901111222233').length - 1, 1);
  await page.evaluate(() => window.__camCb('1234'));
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('四位'));
  assert.equal(await page.locator('#btnReprint').isDisabled(), false);
});

test('hand entry submits only on confirm, and keyboard-wedge keys are ignored', async ({ page }) => {
  await page.evaluate(() => {
    const code = '6901111222233';
    for (const ch of code) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }));
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(200);
  assert.match(await matchText(page), /开始扫描/);

  await page.click('#btnManual');
  assert.equal(await page.evaluate(() => window.__wms.isManual()), true);
  await page.fill('#barcodeInput', '6901111222233');
  await page.waitForTimeout(350);
  assert.doesNotMatch(await matchText(page), /苹果/);
  await page.click('#btnManualSubmit');
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('苹果'));
  assert.equal(await page.locator('#barcodeInput').inputValue(), '');

  await page.fill('#barcodeInput', '1234');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('四位'));
});

test('700ms duplicate debounce still applies, then a later scan is accepted', async ({ page }) => {
  await page.evaluate(() => window.__wms.submitScan('6901111222233'));
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('苹果'));
  await page.evaluate(() => window.__wms.submitScan('6901111222233'));
  await page.waitForTimeout(30);
  let text = await logs(page);
  assert.match(text, /忽略重复扫码: 6901111222233/);
  assert.equal(text.split('匹配成功: 6901111222233').length - 1, 1);
  await page.waitForTimeout(720);
  await page.evaluate(() => window.__wms.submitScan('6901111222233'));
  await page.waitForTimeout(40);
  text = await logs(page);
  assert.equal(text.split('匹配成功: 6901111222233').length - 1, 2);
});

test('leading zero, fullwidth, UPC-E and ambiguous choice still use the old matcher', async ({ page }) => {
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

  await page.evaluate(() => window.__wms.submitScan('012345678905'));
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('不会自动打印'));
  const info = await matchText(page);
  assert.match(info, /商品甲/);
  assert.match(info, /商品乙/);
  assert.equal(await page.locator('#btnReprint').isDisabled(), true);
  await page.locator('.match-choice', { hasText: '商品甲' }).click();
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('商品甲'));
});

test('1D decode keeps invalid check digits and still reads Code 128, Code 39, UPC-A and EAN-13', async ({ page }) => {
  const decoded = await page.evaluate(() => {
    function js(format, text) {
      const canvas = document.createElement('canvas');
      JsBarcode(canvas, text, { format: format, displayValue: false, margin: 24, width: 3, height: 140, background: '#ffffff', lineColor: '#000000' });
      return CamScanner.decodeCanvas(canvas);
    }
    const blank = document.createElement('canvas');
    blank.width = 420;
    blank.height = 140;
    const bctx = blank.getContext('2d');
    bctx.fillStyle = '#fff';
    bctx.fillRect(0, 0, 420, 140);
    const sideways = document.createElement('canvas');
    const src = window.__drawEan('73014669', 'ean8');
    sideways.width = src.height;
    sideways.height = src.width;
    const sctx = sideways.getContext('2d');
    sctx.fillStyle = '#fff';
    sctx.fillRect(0, 0, sideways.width, sideways.height);
    sctx.translate(sideways.width, 0);
    sctx.rotate(Math.PI / 2);
    sctx.drawImage(src, 0, 0);
    return {
      bad8: CamScanner.decodeCanvas(window.__drawEan('73014661', 'ean8')),
      bad8b: CamScanner.decodeCanvas(window.__drawEan('73009058', 'ean8')),
      good8: CamScanner.decodeCanvas(window.__drawEan('73014669', 'ean8')),
      bad13: CamScanner.decodeCanvas(window.__drawEan('6901111222233', 'ean13')),
      code128: js('CODE128', '73014661'),
      code39: js('CODE39', '73014661'),
      upc: js('UPC', '042100005264'),
      ean13: js('EAN13', '6901234567892'),
      blank: CamScanner.decodeCanvas(blank),
      sideways: CamScanner.decodeCanvas(sideways, { thorough: true }),
      gtinBad: CamScanner.gtinOk('73014661'),
      gtinGood: CamScanner.gtinOk('73014669'),
    };
  });
  assert.equal(decoded.bad8.text, '73014661');
  assert.equal(decoded.bad8.format, 'EAN_8');
  assert.equal(decoded.bad8.lenient, true);
  assert.notEqual(decoded.bad8.text, '73014669');
  assert.equal(decoded.bad8b.text, '73009058');
  assert.equal(decoded.bad8b.format, 'EAN_8');
  assert.equal(decoded.good8.text, '73014669');
  assert.equal(decoded.good8.lenient, false);
  assert.equal(decoded.bad13.text, '6901111222233');
  assert.equal(decoded.bad13.format, 'EAN_13');
  assert.equal(decoded.bad13.lenient, true);
  assert.equal(decoded.code128.text, '73014661');
  assert.equal(decoded.code128.format, 'CODE_128');
  assert.equal(decoded.code128.lenient, false);
  assert.equal(decoded.code39.text, '73014661');
  assert.equal(decoded.code39.format, 'CODE_39');
  assert.equal(decoded.upc.text, '042100005264');
  assert.equal(decoded.upc.format, 'UPC_A');
  assert.equal(decoded.ean13.text, '6901234567892');
  assert.equal(decoded.ean13.format, 'EAN_13');
  assert.equal(decoded.blank, null);
  assert.equal(decoded.sideways && decoded.sideways.text, '73014669');
  assert.equal(decoded.gtinBad, false);
  assert.equal(decoded.gtinGood, true);

  await page.evaluate(() => window.__wms.submitScan('73014661'));
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('CX-01怀表【绿】'));
  const raw = await page.locator('#lastRawValue').innerText();
  assert.equal(raw, '73014661');
});

test('the first raw read is shown immediately, including a bad check digit, and a held repeat does not print again', async ({ page }) => {
  const out = await page.evaluate(() => {
    const gate = CamScanner.createAcceptor({ awayMs: 1500 });
    return {
      bad: gate.accept('73014661', 'EAN_8', 0),
      held: gate.accept('73014661', 'EAN_8', 80),
      weak: gate.accept('ABC39', 'CODE_39', 200),
      again: gate.accept('73014661', 'EAN_8', 2000),
    };
  });
  assert.equal(out.bad.text, '73014661');
  assert.equal(out.bad.print, true);
  assert.equal(out.held.text, '73014661');
  assert.equal(out.held.print, false);
  assert.equal(out.weak.text, 'ABC39');
  assert.equal(out.weak.print, true);
  assert.equal(out.again.text, '73014661');
  assert.equal(out.again.print, true);

  await page.evaluate(() => {
    window.__wms.setPrinter({
      properties: { writeWithoutResponse: true, write: false },
      writeValueWithoutResponse() { return Promise.resolve(); },
      writeValue() { return Promise.resolve(); },
    });
    window.__wms.onCameraRead({ text: '73014661', format: 'EAN_8', print: true });
  });
  await page.waitForFunction(() => document.getElementById('lastRawValue').textContent === '73014661');
  const shown = await page.locator('#matchInfo').innerText();
  assert.match(shown, /73014661/);
  assert.match(shown, /CX-01怀表/);
  assert.match(await page.locator('#camStatus').innerText(), /已识别：73014661/);
  assert.match(await page.locator('#camStatus').innerText(), /EAN_8/);
  assert.equal((await logs(page)).split('匹配成功: 73014661').length - 1, 1);
  await page.evaluate(() => window.__wms.onCameraRead({ text: '73014661', format: 'EAN_8', print: false }));
  await page.waitForTimeout(40);
  assert.equal((await logs(page)).split('匹配成功: 73014661').length - 1, 1);
  assert.equal(await page.locator('#lastRawValue').innerText(), '73014661');

  await page.evaluate(() => window.__wms.onCameraRead({ text: '999000111', format: 'CODE_128', print: true }));
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('未匹配到条码'));
  assert.equal(await page.locator('#lastRawValue').innerText(), '999000111');
  assert.match(await page.locator('#matchInfo').innerText(), /999000111/);
});

test('a running camera says it has not read a barcode yet', async ({ page }) => {
  await page.click('#btnCamToggle');
  await page.waitForFunction(() => {
    const t = document.getElementById('camStatus').textContent;
    return t.indexOf('尚未识别到条码') >= 0;
  }, null, { timeout: 4000 });
  assert.match(await page.locator('#camStatus').innerText(), /摄像头已开，尚未识别到条码/);
  assert.equal(await page.locator('#lastRawValue').innerText(), '—');
});

test('next scan updates the UI while the previous print is still sending', async ({ page }) => {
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
  await page.evaluate(() => window.__wms.submitScan('6901111222233'));
  await page.waitForFunction(() => window.__writes >= 1, null, { timeout: 2000 });
  const started = Date.now();
  await page.evaluate(() => window.__wms.submitScan('1234'));
  await page.waitForFunction(() => document.getElementById('matchInfo').textContent.includes('四位'), null, { timeout: 400 });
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
    return new TextDecoder().decode(all);
  });
  assert.match(head, /^! 0 200 200 8 2\r\nPAGE-WIDTH 8\r\nCG 1 8 0 0 /);
  assert.match(head, /\r\nGAP-SENSE\r\nFORM\r\nPRINT\r\n$/);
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

test('phone width keeps the scan button on screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const box = await page.locator('#btnCamToggle').boundingBox();
  assert.ok(box && box.width > 240 && box.y > 0 && box.y < 844);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
  assert.equal(overflow, false);
  assert.equal(await page.locator('#excelFile').count(), 1);
  assert.match(await page.locator('#importMethodNote').innerText(), /尚未导入|导入/);
});

const server = await startServer();
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
  ],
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
