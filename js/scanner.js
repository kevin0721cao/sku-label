/* 后置摄像头扫码。
   读到什么就立刻把原文字交给页面，不改校验位，也不等第二次一致。
   同一个码一直对着时，print=false，只用来拦住自动打印。 */
var CamScanner = (() => {
  const ROI = { w: 0.94, h: 0.7 };
  const RETAIL = { EAN_8: 1, EAN_13: 1, UPC_A: 1, UPC_E: 1 };

  let video = null;
  let stream = null;
  let track = null;
  let running = false;
  let timer = null;
  let frame = 0;
  let onCode = null;
  let onFrame = null;
  let acceptor = null;
  let readers = null;

  const work = document.createElement('canvas');
  const wctx = work.getContext('2d', { willReadFrequently: true });

  function err(code) {
    const e = new Error(code);
    e.code = code;
    return e;
  }

  function gtinOk(text) {
    if (!/^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(text)) return true;
    const body = text.slice(0, -1);
    let sum = 0;
    for (let i = body.length - 1, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) {
      sum += (body.charCodeAt(i) - 48) * w;
    }
    return (10 - (sum % 10)) % 10 === text.charCodeAt(text.length - 1) - 48;
  }

  // 第一次读到就返回原文。print 只表示「可以自动打印」：同一个码还在画面里时为 false。
  function createAcceptor(opts) {
    const awayMs = opts && Number.isFinite(Number(opts.awayMs)) ? Number(opts.awayMs) : 1500;
    let last = { code: '', at: 0 };
    function accept(text, format, now) {
      text = String(text || '').trim();
      if (!text) return null;
      now = Number.isFinite(now) ? now : Date.now();
      const held = last.code === text && (now - last.at) <= awayMs;
      if (held) last.at = now;
      else last = { code: text, at: now };
      return { text: text, format: format || '', print: !held };
    }
    function reset() {
      last = { code: '', at: 0 };
    }
    return { accept, reset, awayMs: awayMs };
  }

  function cameraErrorKey(e) {
    if (!e) return '';
    // DOMException.code is a legacy number (NotFoundError is 8). Only our own errors put a string in code.
    if (typeof e.code === 'string' && e.code) return e.code;
    if (typeof e.name === 'string' && e.name && e.name !== 'Error') return e.name;
    return '';
  }

  function describeCameraError(e) {
    const name = cameraErrorKey(e);
    const msg = (e && e.message) || '';
    if (name === 'INSECURE' || msg === 'INSECURE') {
      return '当前不是安全连接，浏览器不允许打开摄像头。请用 https:// 打开本页（GitHub Pages 网址即可）。';
    }
    if (name === 'NO_CAMERA_API' || msg === 'NO_CAMERA_API') {
      return '这个浏览器没有摄像头接口。iPhone 请用 Bluefy 或 Safari 打开本页，并允许使用相机。';
    }
    if (name === 'NO_DECODER' || msg === 'NO_DECODER') {
      return '条码识别组件没有加载成功。请刷新本页后再点「开始扫描」。';
    }
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      return '摄像头权限被拒绝。请到手机系统设置里允许这个浏览器使用相机，然后重新打开本页。iPhone：设置 → Bluefy（或 Safari）→ 相机 → 允许。';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
      return '没有找到可用的摄像头。请确认手机有相机，并且没有被其它应用占用。';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
      return '摄像头打不开，可能正被其它应用占用。请关掉占用相机的应用后再试。';
    }
    return '无法打开摄像头：' + (msg || name || '未知错误');
  }

  function browserHintText(env) {
    const ua = env && env.ua != null ? String(env.ua) : (navigator.userAgent || '');
    const bluetooth = env && Object.prototype.hasOwnProperty.call(env, 'bluetooth')
      ? !!env.bluetooth
      : !!(navigator.bluetooth && navigator.bluetooth.requestDevice);
    const iOS = /iPad|iPhone|iPod/i.test(ua);
    const bluefy = /Bluefy/i.test(ua);
    if (iOS && bluefy) {
      return '当前是 Bluefy：点「开始扫描」并允许相机，用后置摄像头对准商品条码。连接汉印打印机仍用上方按钮。';
    }
    if (iOS && bluetooth) {
      return '当前浏览器可以扫码，也可以连接汉印打印机。请允许相机，用后置摄像头对准商品条码。';
    }
    if (iOS) {
      return 'iPhone 请用 Bluefy 打开本页（App Store 免费安装）。Bluefy 才能在同一个浏览器里用后置摄像头扫码，并蓝牙连接汉印打印机。Safari 可以扫码，但不能连接这台打印机。';
    }
    if (!bluetooth) {
      return '用后置摄像头对准商品条码。连接汉印打印机：安卓用 Chrome，iPhone 用 Bluefy。';
    }
    return '用后置摄像头对准商品上的条码。匹配成功后按上方的份数打印。';
  }

  function ensureReaders() {
    if (readers) return readers;
    const Z = window.ZXing;
    if (!Z || !Z.MultiFormatReader || !Z.EAN13Reader) throw err('NO_DECODER');
    const oneD = [
      Z.BarcodeFormat.EAN_13,
      Z.BarcodeFormat.EAN_8,
      Z.BarcodeFormat.UPC_A,
      Z.BarcodeFormat.UPC_E,
      Z.BarcodeFormat.CODE_128,
      Z.BarcodeFormat.CODE_39,
      Z.BarcodeFormat.CODE_93,
      Z.BarcodeFormat.ITF,
      Z.BarcodeFormat.CODABAR,
    ];
    function make(formats, hard) {
      const hints = new Map();
      hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, formats);
      if (hard) hints.set(Z.DecodeHintType.TRY_HARDER, true);
      const reader = new Z.MultiFormatReader();
      reader.setHints(hints);
      return reader;
    }
    readers = {
      fast: make(oneD, false),
      qr: make([Z.BarcodeFormat.QR_CODE], false),
    };
    return readers;
  }

  const turned = document.createElement('canvas');
  const tctx = turned.getContext('2d', { willReadFrequently: true });

  function turn(src, dir) {
    turned.width = Math.max(1, src.height);
    turned.height = Math.max(1, src.width);
    tctx.setTransform(1, 0, 0, 1, 0, 0);
    tctx.fillStyle = '#fff';
    tctx.fillRect(0, 0, turned.width, turned.height);
    if (dir < 0) {
      tctx.translate(0, turned.height);
      tctx.rotate(-Math.PI / 2);
    } else {
      tctx.translate(turned.width, 0);
      tctx.rotate(Math.PI / 2);
    }
    tctx.drawImage(src, 0, 0);
    tctx.setTransform(1, 0, 0, 1, 0, 0);
    return turned;
  }

  function readStrict(canvas, thorough) {
    const hit = tryDecode(readers.fast, canvas, thorough);
    if (!hit) return null;
    return { text: hit.text, format: hit.format, lenient: false };
  }

  function readLenient(canvas) {
    return asRetail(withLenientEan(() => tryDecode(readers.fast, canvas, true)));
  }

  function tryBinarizers(reader, canvas, kinds) {
    const Z = window.ZXing;
    const lum = new Z.HTMLCanvasElementLuminanceSource(canvas);
    for (let i = 0; i < kinds.length; i++) {
      const bin = kinds[i] === 'hybrid' ? new Z.HybridBinarizer(lum) : new Z.GlobalHistogramBinarizer(lum);
      try {
        const r = reader.decodeWithState(new Z.BinaryBitmap(bin));
        const text = String(r.getText() || '').trim();
        const format = Z.BarcodeFormat[r.getBarcodeFormat()] || '';
        try { reader.reset(); } catch (e) {}
        if (text) return { text: text, format: format };
      } catch (e) {
        try { reader.reset(); } catch (e2) {}
      }
    }
    return null;
  }

  function tryDecode(reader, canvas, thorough) {
    const kinds = thorough ? ['global', 'hybrid'] : ['global'];
    return tryBinarizers(reader, canvas, kinds);
  }

  // 相机画面：先严格读，失败再关 EAN/UPC 校验位读。原文原样返回，不改数字。
  function readLive(canvas, thorough) {
    const kinds = thorough ? ['hybrid', 'global'] : ['hybrid'];
    const strict = tryBinarizers(readers.fast, canvas, kinds);
    if (strict) return { text: strict.text, format: strict.format, lenient: false };
    return asRetail(withLenientEan(() => tryBinarizers(readers.fast, canvas, ['hybrid'])));
  }

  function withLenientEan(fn) {
    const Parent = Object.getPrototypeOf(window.ZXing.EAN13Reader);
    if (!Parent || typeof Parent.checkChecksum !== 'function') return fn();
    const orig = Parent.checkChecksum;
    Parent.checkChecksum = function () { return true; };
    try { return fn(); }
    finally { Parent.checkChecksum = orig; }
  }

  function asRetail(res) {
    if (!res || !RETAIL[res.format]) return null;
    res.lenient = !gtinOk(res.text);
    return res;
  }

  function decodeCanvas(canvas, opts) {
    ensureReaders();
    const thorough = !!(opts && opts.thorough);
    let found = readStrict(canvas, thorough) || readLenient(canvas);
    if (!found && thorough) {
      found = readStrict(turn(canvas, 1), false) || readLenient(turn(canvas, 1))
        || readStrict(turn(canvas, -1), false) || readLenient(turn(canvas, -1));
    }
    if (found) return found;
    if (!opts || opts.qr !== false) {
      const qr = tryDecode(readers.qr, canvas, true);
      if (qr) return { text: qr.text, format: qr.format, lenient: false };
    }
    return null;
  }

  const fullCv = document.createElement('canvas');
  const fullCtx = fullCv.getContext('2d', { willReadFrequently: true });

  function grabOnto(canvas, ctx, sx, sy, sw, sh, scale) {
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function grab(sx, sy, sw, sh, scale) {
    return grabOnto(work, wctx, sx, sy, sw, sh, scale);
  }

  function decodeFrame() {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return null;
    const longEdge = Math.max(vw, vh);
    const fullScale = Math.min(1, 1200 / longEdge);
    const full = grabOnto(fullCv, fullCtx, 0, 0, vw, vh, fullScale);
    let res = readLive(full, true);
    if (res) return res;
    const sw = Math.max(1, Math.round(vw * ROI.w));
    const sh = Math.max(1, Math.round(vh * ROI.h));
    const sx = Math.max(0, Math.round((vw - sw) / 2));
    const sy = Math.max(0, Math.round((vh - sh) / 2));
    const up = sw < 1100 ? Math.min(2.2, 1100 / sw) : 1;
    const roi = grab(sx, sy, sw, sh, up);
    res = readLive(roi, false);
    if (res) return res;
    const dir = frame % 2 === 0 ? 1 : -1;
    res = readLive(turn(roi, dir), false);
    if (res) return res;
    if (frame % 3 === 0) {
      res = readLive(turn(roi, -dir), false);
      if (res) return res;
    }
    if (frame % 5 === 0) {
      const qr = tryBinarizers(readers.qr, full, ['hybrid']);
      if (qr) return { text: qr.text, format: qr.format, lenient: false };
    }
    return null;
  }

  function tick() {
    if (!running) return;
    if (!document.hidden && video && video.readyState >= 2 && video.videoWidth) {
      frame += 1;
      let res = null;
      try {
        res = decodeFrame();
        if (res && acceptor && onCode) {
          const verdict = acceptor.accept(res.text, res.format, Date.now());
          if (verdict) onCode(verdict);
        }
      } catch (e) { /* 单帧失败不影响下一帧 */ }
      if (onFrame) {
        try { onFrame({ frames: frame, text: res ? res.text : '', format: res ? res.format : '' }); }
        catch (e2) {}
      }
    }
    if (running) timer = setTimeout(tick, document.hidden ? 400 : 40);
  }

  function caps() {
    try { return track && track.getCapabilities ? track.getCapabilities() : {}; }
    catch (e) { return {}; }
  }

  async function apply(adv) {
    try {
      if (!track || !track.applyConstraints) return false;
      await track.applyConstraints({ advanced: [adv] });
      return true;
    } catch (e) { return false; }
  }

  async function openStream() {
    const tries = [
      { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } },
      { audio: false, video: { facingMode: { ideal: 'environment' } } },
      { audio: false, video: true },
    ];
    let last;
    for (let i = 0; i < tries.length; i++) {
      try { return await navigator.mediaDevices.getUserMedia(tries[i]); }
      catch (e) {
        last = e;
        const n = e && e.name;
        if (n === 'NotAllowedError' || n === 'PermissionDeniedError' || n === 'SecurityError') throw e;
        if (i === tries.length - 1) throw e;
      }
    }
    throw last || err('NO_CAMERA_API');
  }

  async function start(videoEl, cb, opts) {
    if (running) stop();
    video = videoEl;
    onCode = cb;
    onFrame = opts && opts.onFrame;
    acceptor = createAcceptor({
      dupMs: opts && opts.dupMs,
      awayMs: opts && opts.awayMs,
    });
    if (!window.isSecureContext) throw err('INSECURE');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw err('NO_CAMERA_API');
    ensureReaders();
    try {
      stream = await openStream();
    } catch (e) {
      stop();
      throw e;
    }
    track = (stream.getVideoTracks && stream.getVideoTracks()[0]) || (stream.getTracks && stream.getTracks()[0]) || null;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.playsInline = true;
    video.muted = true;
    video.srcObject = stream;
    try { await video.play(); } catch (e) {}
    const c = caps();
    if (c.focusMode && c.focusMode.indexOf('continuous') >= 0) await apply({ focusMode: 'continuous' });
    if (c.exposureMode && c.exposureMode.indexOf('continuous') >= 0) await apply({ exposureMode: 'continuous' });
    running = true;
    frame = 0;
    tick();
    return 'zxing';
  }

  function stop() {
    running = false;
    onFrame = null;
    if (timer) clearTimeout(timer);
    timer = null;
    if (stream && stream.getTracks) {
      stream.getTracks().forEach((t) => { try { t.stop(); } catch (e) {} });
    }
    stream = null;
    track = null;
    if (video) {
      try { video.pause(); } catch (e) {}
      video.srcObject = null;
    }
  }

  function resetLast() { if (acceptor) acceptor.reset(); }

  async function torch(on) {
    return caps().torch ? apply({ torch: !!on }) : false;
  }
  function hasTorch() { return !!caps().torch; }
  function zoomRange() {
    const z = caps().zoom;
    return z && z.max > z.min ? { min: z.min, max: z.max, step: z.step || 0.1 } : null;
  }
  async function setZoom(v) {
    const z = zoomRange();
    if (!z) return false;
    return apply({ zoom: Math.max(z.min, Math.min(z.max, v)) });
  }
  async function focusAt(x, y) {
    const c = caps();
    let ok = false;
    if (c.focusMode && c.focusMode.indexOf('single-shot') >= 0) {
      ok = await apply({ focusMode: 'single-shot', pointsOfInterest: [{ x: x, y: y }] });
    } else if (c.pointsOfInterest || c.focusMode) {
      ok = await apply({ pointsOfInterest: [{ x: x, y: y }] });
    }
    if (c.focusMode && c.focusMode.indexOf('continuous') >= 0) {
      setTimeout(() => { apply({ focusMode: 'continuous' }); }, 1500);
    }
    return ok;
  }

  return {
    start: start,
    stop: stop,
    resetLast: resetLast,
    torch: torch,
    hasTorch: hasTorch,
    zoomRange: zoomRange,
    setZoom: setZoom,
    focusAt: focusAt,
    decodeCanvas: decodeCanvas,
    describeCameraError: describeCameraError,
    browserHintText: browserHintText,
    createAcceptor: createAcceptor,
    gtinOk: gtinOk,
    ROI: ROI,
    isRunning: () => running,
    videoSize: () => (video ? [video.videoWidth || 0, video.videoHeight || 0] : [0, 0]),
  };
})();
