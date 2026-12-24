/* Guest access mini-game for the public landing page (backend/lib/guest-access.ts).
 * Embed:  <div id="guest-access"></div><script src="/api/public/guest/game.js" defer></script>
 * Plain script, no bundle: the landing page is shown to logged-out visitors, who can't load /bundle.js.
 * Accent colour: set --guest-accent on #guest-access (or any parent). */
(function () {
  'use strict';

  var API = '/api/public/guest/';
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var LABELS = {
    ram: 'Arbeitsspeicher (RAM)',
    ssd: 'SSD (M.2)',
    akku: 'Akku',
    wlan: 'WLAN-Karte',
    luefter: 'Lüfter',
    cmos: 'BIOS-Batterie'
  };
  // Four cells of the board, centre points in SVG units (board is 400 × 250, tray below it).
  var CELLS = [[105, 70], [295, 70], [105, 185], [295, 185]];
  var TRAY = [200, 315];

  // Proof of work off the main thread so dragging stays smooth. Plain SHA-256 because crypto.subtle is
  // async per hash (tens of thousands of awaits) and missing on plain-http dev hosts.
  var WORKER_SRC = [
    'var K=[0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];',
    'var W=new Int32Array(64);',
    'function firstWord(s){',
    '  var n=s.length,bl=((n+9+63)>>6)<<6,b=new Uint8Array(bl),i,j;',
    '  for(i=0;i<n;i++)b[i]=s.charCodeAt(i);',
    '  b[n]=0x80;var bits=n*8;b[bl-4]=bits>>>24;b[bl-3]=bits>>>16;b[bl-2]=bits>>>8;b[bl-1]=bits;',
    '  var h0=0x6a09e667,h1=0xbb67ae85,h2=0x3c6ef372,h3=0xa54ff53a,h4=0x510e527f,h5=0x9b05688c,h6=0x1f83d9ab,h7=0x5be0cd19;',
    '  for(var o=0;o<bl;o+=64){',
    '    for(j=0;j<16;j++)W[j]=(b[o+4*j]<<24)|(b[o+4*j+1]<<16)|(b[o+4*j+2]<<8)|b[o+4*j+3];',
    '    for(j=16;j<64;j++){var x=W[j-15],y=W[j-2];',
    '      W[j]=(((x>>>7)|(x<<25))^((x>>>18)|(x<<14))^(x>>>3))+W[j-16]+(((y>>>17)|(y<<15))^((y>>>19)|(y<<13))^(y>>>10))+W[j-7]|0;}',
    '    var a=h0,c=h2,d=h3,e=h4,f=h5,g=h6,h=h7,bb=h1;',
    '    for(j=0;j<64;j++){',
    '      var t1=h+(((e>>>6)|(e<<26))^((e>>>11)|(e<<21))^((e>>>25)|(e<<7)))+((e&f)^(~e&g))+K[j]+W[j]|0;',
    '      var t2=(((a>>>2)|(a<<30))^((a>>>13)|(a<<19))^((a>>>22)|(a<<10)))+((a&bb)^(a&c)^(bb&c))|0;',
    '      h=g;g=f;f=e;e=d+t1|0;d=c;c=bb;bb=a;a=t1+t2|0;}',
    '    h0=h0+a|0;h1=h1+bb|0;h2=h2+c|0;h3=h3+d|0;h4=h4+e|0;h5=h5+f|0;h6=h6+g|0;h7=h7+h|0;}',
    '  return [h0,h1];}',
    'function zeroBits(w){return w[0]!==0?Math.clz32(w[0]):32+Math.clz32(w[1]);}',
    'onmessage=function(ev){var n=ev.data.nonce,d=ev.data.difficulty;',
    '  for(var c=0;;c++){if(zeroBits(firstWord(n+":"+c))>=d){postMessage(String(c));return;}}};'
  ].join('\n');

  var CSS = [
    '.ga-start{font:inherit;font-weight:600;padding:.7em 1.4em;border-radius:999px;border:0;cursor:pointer;color:#fff;background:var(--guest-accent,#1d1d1b)}',
    '.ga-start:disabled{opacity:.6;cursor:wait}',
    '.ga-overlay{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(15,23,42,.55)}',
    '.ga-dialog{background:#fff;color:#1d1d1b;border-radius:14px;max-width:440px;width:100%;padding:18px 18px 14px;box-shadow:0 20px 50px rgba(0,0,0,.3);font-family:inherit}',
    '.ga-dialog h2{margin:0 0 4px;font-size:1.15rem}',
    '.ga-dialog p{margin:0 0 10px;font-size:.92rem;color:#475569}',
    '.ga-svg{display:block;width:100%;height:auto;touch-action:none;user-select:none;-webkit-user-select:none}',
    '.ga-slot{cursor:pointer;outline:none}',
    '.ga-slot:focus-visible .ga-cell,.ga-slot.ga-hover .ga-cell{stroke:var(--guest-accent,#1d1d1b);stroke-width:3}',
    '.ga-part{cursor:grab}',
    '.ga-part.ga-dragging{cursor:grabbing}',
    '.ga-status{min-height:1.4em;font-size:.9rem;margin:6px 0 8px}',
    '.ga-status.ga-error{color:#b91c1c}',
    '.ga-actions{display:flex;justify-content:flex-end}',
    '.ga-close{font:inherit;background:none;border:1px solid #cbd5e1;border-radius:8px;padding:.35em .9em;cursor:pointer;color:#334155}'
  ].join('\n');

  function el(tag, attrs, parent) {
    var node = document.createElementNS(SVG_NS, tag);
    for (var k in attrs) node.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(node);
    return node;
  }

  // One shape per part type; the slot shows it as a dashed outline, the loose part filled.
  function drawShape(type, g, filled) {
    var stroke = filled ? '#1e293b' : '#64748b';
    var base = { fill: filled ? '#e2e8f0' : 'none', stroke: stroke, 'stroke-width': 2 };
    if (!filled) base['stroke-dasharray'] = '6 4';
    function shape(tag, a) { var o = {}; for (var k in base) o[k] = base[k]; for (var j in a) o[j] = a[j]; return el(tag, o, g); }
    function line(a) { a.stroke = stroke; a['stroke-width'] = 1.5; return el('line', a, g); }
    switch (type) {
      case 'ram':
        shape('path', { d: 'M-70 -10 H70 V10 H6 V4 H-6 V10 H-70 Z' });
        for (var i = -55; i <= 55; i += 22) shape('rect', { x: i - 8, y: -6, width: 14, height: 8, 'stroke-width': 1.2 });
        break;
      case 'ssd':
        shape('path', { d: 'M-50 -14 H44 V14 H-50 Z M44 -5 H50 V5 H44' });
        shape('rect', { x: -38, y: -8, width: 26, height: 16, 'stroke-width': 1.2 });
        shape('rect', { x: -6, y: -8, width: 26, height: 16, 'stroke-width': 1.2 });
        break;
      case 'akku':
        shape('rect', { x: -60, y: -30, width: 120, height: 60, rx: 6 });
        line({ x1: -20, y1: -30, x2: -20, y2: 30 });
        line({ x1: 20, y1: -30, x2: 20, y2: 30 });
        break;
      case 'wlan':
        shape('rect', { x: -22, y: -22, width: 44, height: 44, rx: 3 });
        shape('circle', { cx: -9, cy: -10, r: 4, 'stroke-width': 1.2 });
        shape('circle', { cx: 9, cy: -10, r: 4, 'stroke-width': 1.2 });
        break;
      case 'luefter':
        shape('circle', { r: 34 });
        for (var a = 0; a < 360; a += 72) shape('path', { d: 'M0 0 Q14 -10 8 -28', transform: 'rotate(' + a + ')', 'stroke-width': 1.5, fill: 'none' });
        shape('circle', { r: 7 });
        break;
      case 'cmos':
        shape('circle', { r: 17 });
        shape('text', { 'text-anchor': 'middle', y: 5, 'font-size': 13, 'font-family': 'sans-serif', fill: stroke, stroke: 'none' }).textContent = '+';
        break;
    }
  }

  function injectCss() {
    if (document.getElementById('ga-style')) return;
    var style = document.createElement('style');
    style.id = 'ga-style';
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  function startWork(nonce, difficulty) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
      var worker;
      try { worker = new Worker(url); } catch (err) { URL.revokeObjectURL(url); reject(err); return; }
      worker.onmessage = function (ev) { resolve(ev.data); worker.terminate(); URL.revokeObjectURL(url); };
      worker.onerror = function (err) { reject(err); worker.terminate(); URL.revokeObjectURL(url); };
      worker.postMessage({ nonce: nonce, difficulty: difficulty });
    });
  }

  function Game(mount) {
    this.mount = mount;
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = 'ga-start';
    this.button.textContent = mount.getAttribute('data-label') || 'Als Gast ansehen';
    mount.appendChild(this.button);
    this.button.addEventListener('click', this.open.bind(this));
  }

  Game.prototype.open = function () {
    var self = this;
    this.overlay = document.createElement('div');
    this.overlay.className = 'ga-overlay';
    this.overlay.innerHTML =
      '<div class="ga-dialog" role="dialog" aria-modal="true" aria-labelledby="ga-title">' +
      '<h2 id="ga-title">Kurzer Handgriff</h2>' +
      '<p id="ga-task">Ziehe das Teil unten in den passenden Steckplatz. Mit der Tastatur: Steckplatz wählen und Enter drücken.</p>' +
      '<div class="ga-board"></div>' +
      '<div class="ga-status" role="status" aria-live="polite"></div>' +
      '<div class="ga-actions"><button type="button" class="ga-close">Abbrechen</button></div></div>';
    document.body.appendChild(this.overlay);
    this.status = this.overlay.querySelector('.ga-status');
    this.overlay.querySelector('.ga-close').addEventListener('click', function () { self.close(); });
    this.overlay.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') self.close(); });
    this.newRound();
  };

  Game.prototype.close = function () {
    if (this.overlay) this.overlay.remove();
    this.overlay = null;
    this.button.focus();
  };

  Game.prototype.setStatus = function (text, isError) {
    this.status.textContent = text;
    this.status.className = 'ga-status' + (isError ? ' ga-error' : '');
  };

  Game.prototype.newRound = function () {
    var self = this;
    this.busy = true;
    this.setStatus('Lade…');
    fetch(API + 'challenge', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (res) { if (!res.ok) throw new Error('challenge ' + res.status); return res.json(); })
      .then(function (data) {
        if (!self.overlay) return;
        self.challenge = data;
        // Started at once so the work is usually done by the time the part is placed.
        self.work = startWork(data.nonce, data.difficulty);
        self.render(data);
        self.busy = false;
        self.setStatus('');
      })
      .catch(function () { self.setStatus('Das Spiel konnte nicht geladen werden. Bitte später nochmals versuchen.', true); });
  };

  Game.prototype.render = function (data) {
    var self = this;
    var board = this.overlay.querySelector('.ga-board');
    board.innerHTML = '';
    var svg = el('svg', { viewBox: '0 0 400 370', class: 'ga-svg', role: 'group', 'aria-describedby': 'ga-task' }, board);
    el('rect', { x: 2, y: 2, width: 396, height: 246, rx: 12, fill: '#d1fae5', stroke: '#065f46', 'stroke-width': 2 }, svg);
    for (var t = 0; t < 6; t++) el('path', { d: 'M' + (20 + t * 62) + ' 125 h30 v-20 h20', stroke: '#6ee7b7', 'stroke-width': 2, fill: 'none' }, svg);
    el('rect', { x: 2, y: 262, width: 396, height: 106, rx: 12, fill: '#f1f5f9', stroke: '#cbd5e1' }, svg);

    this.slots = [];
    data.slots.forEach(function (type, index) {
      var c = CELLS[index];
      var g = el('g', { class: 'ga-slot', tabindex: 0, role: 'button', 'aria-label': 'Steckplatz ' + (index + 1) + ': ' + LABELS[type], transform: 'translate(' + c[0] + ' ' + c[1] + ')' }, svg);
      el('rect', { class: 'ga-cell', x: -88, y: -48, width: 176, height: 96, rx: 8, fill: '#ecfdf5', stroke: '#a7f3d0', 'stroke-width': 1.5 }, g);
      drawShape(type, g, false);
      g.addEventListener('click', function () { if (!self.dragMoved) self.place(index); });
      g.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); self.place(index); }
      });
      self.slots.push(g);
    });

    var part = el('g', { class: 'ga-part', 'aria-label': 'Teil: ' + LABELS[data.part], transform: 'translate(' + TRAY[0] + ' ' + TRAY[1] + ')' }, svg);
    el('rect', { x: -80, y: -42, width: 160, height: 84, fill: 'transparent' }, part); // larger grab area
    drawShape(data.part, part, true);
    this.svg = svg;
    this.part = part;
    this.bindDrag();
  };

  Game.prototype.toSvg = function (ev) {
    var pt = this.svg.createSVGPoint();
    pt.x = ev.clientX; pt.y = ev.clientY;
    return pt.matrixTransform(this.svg.getScreenCTM().inverse());
  };

  Game.prototype.slotAt = function (p) {
    for (var i = 0; i < CELLS.length; i++) {
      if (Math.abs(p.x - CELLS[i][0]) <= 88 && Math.abs(p.y - CELLS[i][1]) <= 48) return i;
    }
    return -1;
  };

  Game.prototype.movePart = function (x, y) {
    this.part.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
  };

  Game.prototype.bindDrag = function () {
    var self = this;
    var part = this.part;
    var offset = null;
    this.dragMoved = false;
    part.addEventListener('pointerdown', function (ev) {
      if (self.busy) return;
      var p = self.toSvg(ev);
      offset = { x: p.x - TRAY[0], y: p.y - TRAY[1] };
      self.dragMoved = false;
      part.setPointerCapture(ev.pointerId);
      part.classList.add('ga-dragging');
      ev.preventDefault();
    });
    part.addEventListener('pointermove', function (ev) {
      if (!offset) return;
      var p = self.toSvg(ev);
      self.dragMoved = true;
      self.movePart(p.x - offset.x, p.y - offset.y);
      var hit = self.slotAt(p);
      self.slots.forEach(function (s, i) { s.classList.toggle('ga-hover', i === hit); });
    });
    function end(ev) {
      if (!offset) return;
      offset = null;
      part.classList.remove('ga-dragging');
      self.slots.forEach(function (s) { s.classList.remove('ga-hover'); });
      var hit = self.slotAt(self.toSvg(ev));
      if (hit >= 0 && self.dragMoved) self.place(hit);
      else self.movePart(TRAY[0], TRAY[1]);
      // Reset after the click event that follows pointerup, so a drop doesn't count twice.
      setTimeout(function () { self.dragMoved = false; }, 0);
    }
    part.addEventListener('pointerup', end);
    part.addEventListener('pointercancel', end);
  };

  Game.prototype.place = function (index) {
    var self = this;
    if (this.busy || !this.challenge) return;
    this.busy = true;
    this.movePart(CELLS[index][0], CELLS[index][1]);
    this.setStatus('Einen Moment…');
    var challenge = this.challenge;
    this.work
      .then(function (work) {
        return fetch(API + 'verify', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge: challenge.challenge, slot: index, work: work })
        });
      })
      .then(function (res) { return res.json().then(function (body) { return { ok: res.ok, body: body }; }); })
      .then(function (result) {
        if (result.ok && result.body.token) {
          self.setStatus('Passt! Du wirst weitergeleitet…');
          var url = result.body.loginUrl;
          window.location.href = url + (url.indexOf('?') >= 0 ? '&' : '?') + 'token=' + encodeURIComponent(result.body.token);
          return;
        }
        // Each game allows one try, so a wrong slot always deals a new board.
        self.setStatus(result.body.error === 'wrong-slot' ? 'Das passt leider nicht. Neuer Versuch…' : 'Das hat nicht geklappt. Neuer Versuch…', true);
        setTimeout(function () { if (self.overlay) self.newRound(); }, 1400);
      })
      .catch(function () {
        self.setStatus('Verbindung fehlgeschlagen. Neuer Versuch…', true);
        setTimeout(function () { if (self.overlay) self.newRound(); }, 2000);
      });
  };

  function init() {
    var script = document.currentScript;
    var mount = document.getElementById('guest-access');
    if (!mount) {
      mount = document.createElement('div');
      mount.id = 'guest-access';
      if (script && script.parentNode) script.parentNode.insertBefore(mount, script);
      else document.body.appendChild(mount);
    }
    injectCss();
    new Game(mount);
  }

  // currentScript is only set while the script first runs, so resolve the mount point now.
  if (document.readyState === 'loading') {
    var current = document.currentScript;
    document.addEventListener('DOMContentLoaded', function () {
      if (!document.getElementById('guest-access') && current && current.parentNode) {
        var m = document.createElement('div');
        m.id = 'guest-access';
        current.parentNode.insertBefore(m, current);
      }
      init();
    });
  } else {
    init();
  }
})();
