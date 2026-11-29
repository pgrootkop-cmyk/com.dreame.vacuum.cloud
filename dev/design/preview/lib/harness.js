/*
 * Preview harness core: loads a view's HTML from a configurable source, injects a mock `Homey`
 * (settings, widget or pairing flavour) plus the emulated Homey stylesheet, and mounts it in a
 * phone frame. Shared by dev/design/preview/index.html and dev/design/variants/index.html.
 *
 * Over HTTP the view source is fetched live. On file:// it comes from views.bundle.js
 * (node dev/design/preview/bundle.mjs).
 */
(function (global) {
  'use strict';

  var SCRIPT_URL = (document.currentScript && document.currentScript.src) || global.location.href;
  var DESIGN_ROOT = new URL('../../', SCRIPT_URL).href;   // .../dev/design/
  var REPO_ROOT = new URL('../../', DESIGN_ROOT).href;    // checkout root
  var LIB_URL = new URL('./', SCRIPT_URL).href;

  var VIEWS = {
    settings: { id: 'settings', label: 'App settings', kind: 'settings', surface: 'settings', path: 'settings/index.html' },
    pair: { id: 'pair', label: 'Pairing · login', kind: 'pair', surface: 'pair', path: 'drivers/vacuum/pair/login.html' },
    map: {
      id: 'map', label: 'Map widget', kind: 'widget', surface: 'vacuum-map', widgetId: 'vacuum-map', title: 'Vacuum Map',
      path: 'widgets/vacuum-map/public/index.html', compose: 'widgets/vacuum-map/widget.compose.json',
      defaults: { height: '75%', settings: { colorScheme: 'Dreame Light', labelSize: 'medium', showRoomNames: true, showStatus: true } },
    },
    consumables: {
      id: 'consumables', label: 'Consumables widget', kind: 'widget', surface: 'consumables', widgetId: 'consumables', title: 'Vacuum Consumables',
      path: 'widgets/consumables/public/index.html', compose: 'widgets/consumables/widget.compose.json',
      defaults: { height: null, settings: { allowReset: false } },
    },
    rooms: {
      id: 'rooms', label: 'Rooms widget', kind: 'widget', surface: 'rooms', widgetId: 'rooms', title: 'Vacuum Rooms',
      path: 'widgets/rooms/public/index.html', compose: 'widgets/rooms/widget.compose.json',
      defaults: { height: null, settings: { showHidden: false } },
    },
  };
  var VIEW_ORDER = ['settings', 'pair', 'map', 'consumables', 'rooms'];

  var FRAMES = [
    { id: '360x800', w: 360, h: 800, label: '360 × 800', note: 'Android compact' },
    { id: '375x667', w: 375, h: 667, label: '375 × 667', note: 'iPhone SE' },
    { id: '393x852', w: 393, h: 852, label: '393 × 852', note: 'iPhone 15' },
    { id: '412x915', w: 412, h: 915, label: '412 × 915', note: 'Pixel 8 Pro' },
    { id: '720x1000', w: 720, h: 1000, label: '720 × 1000', note: 'Homey web app settings panel' },
  ];

  var DASH_GUTTER = 16; // assumed dashboard side margin; Homey does not document it

  // ── Utilities ────────────────────────────────────────────────────────────────────────────────

  function h(tag, attrs, children) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'html') n.innerHTML = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(n.style, v);
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : String(v));
    });
    (Array.isArray(children) ? children : [children]).forEach(function (c) {
      if (c == null || c === false) return;
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return n;
  }

  var ICONS = {
    back: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
    reload: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/></svg>',
    gear: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
    open: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4.5h5.5V10M19.5 4.5 11 13M18 14v4.5a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1H10"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    robot: '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="8.5"/><rect x="9.6" y="5.6" width="4.8" height="3.8" rx="1.4"/><path d="M5.5 14h13" stroke-linecap="round"/></svg>',
  };

  function deepMerge(a, b) {
    var out = Array.isArray(a) ? a.slice() : Object.assign({}, a);
    Object.keys(b || {}).forEach(function (k) {
      if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a && typeof a[k] === 'object') out[k] = deepMerge(a[k], b[k]);
      else out[k] = b[k];
    });
    return out;
  }

  function translate(strings, key, tokens) {
    var parts = String(key).split('.'), node = strings;
    for (var i = 0; i < parts.length && node != null; i++) node = node[parts[i]];
    if (typeof node !== 'string') return key;
    var s = node;
    Object.keys(tokens || {}).forEach(function (k) { s = s.split('__' + k + '__').join(String(tokens[k])); });
    return s;
  }

  // ── Source loading ───────────────────────────────────────────────────────────────────────────

  function bundleKey(url) {
    var abs = new URL(url, global.location.href).href.split('#')[0].split('?')[0];
    return abs.indexOf(REPO_ROOT) === 0 ? decodeURIComponent(abs.slice(REPO_ROOT.length)) : null;
  }

  function loadText(url) {
    var abs = new URL(url, global.location.href).href;
    var fromBundle = function () {
      var b = global.__VIEW_BUNDLE__;
      var key = bundleKey(abs);
      if (b && key && Object.prototype.hasOwnProperty.call(b.files, key)) return Promise.resolve(b.files[key]);
      return Promise.reject(new Error(global.location.protocol === 'file:'
        ? 'Not in views.bundle.js: ' + (key || abs) + '. On file:// run "node dev/design/preview/bundle.mjs", or serve the repo over HTTP.'
        : 'Could not load ' + abs));
    };
    if (global.location.protocol === 'file:') return fromBundle();
    return fetch(abs, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + abs);
      return r.text();
    }).catch(function (err) {
      return fromBundle().catch(function () { throw err; });
    });
  }

  function loadJson(url) {
    return loadText(url).then(function (t) { return JSON.parse(t); });
  }

  /**
   * source: { type: 'base', base: 'url/' } (production layout under a base path) or
   *         { type: 'variant', letter: 'a'|'b'|'c' } (dev/design/variants/<view>/<letter>.html)
   */
  function viewUrl(view, source) {
    if (source && source.type === 'variant') return new URL('variants/' + view.id + '/' + source.letter + '.html', DESIGN_ROOT).href;
    var base = source && source.base ? source.base : REPO_ROOT;
    return new URL(view.path, new URL(base, global.location.href)).href;
  }
  function baseUrl(source) {
    if (source && source.type === 'base' && source.base) return new URL(source.base, global.location.href).href;
    return REPO_ROOT;
  }

  // ── Context: one backend + strings + theme shared by every frame on the page ─────────────────

  function Context(opts) {
    var o = opts || {};
    this.theme = o.theme === 'dark' ? 'dark' : 'light';
    this.strings = deepMerge({}, global.DreameStrings || {});
    this.backend = new global.DreameBackend.Backend(o.scenario || 'docked', { strings: this.strings, latency: o.latency || 'normal' });
    this.deviceIndex = o.deviceIndex || 0;
    this.frames = {};
    this.seq = 0;
    this.logListeners = [];
    this.composeCache = {};
    this.manifest = o.manifest || null; // variants manifest (proposed widget settings / heights)
    global.DreameHarness.register(this);
    var self = this;
    this.backend.onChange(function (b, entry) {
      if (entry && entry.method) self.log({ type: 'api', entry: entry });
      if (entry && entry.toast) self.toastAll(entry.toast);
    });
  }

  Context.prototype.setScenario = function (id) { this.backend.load(id); this.backend.log = []; };
  Context.prototype.onLog = function (fn) { this.logListeners.push(fn); };
  Context.prototype.log = function (item) {
    item.at = item.at || Date.now();
    this.logListeners.forEach(function (fn) { try { fn(item); } catch (e) { console.error(e); } });
  };
  Context.prototype.loadStrings = function (source) {
    var self = this;
    var url = new URL('locales/en.json', baseUrl(source)).href;
    return loadJson(url).then(function (json) {
      self.strings = deepMerge(global.DreameStrings || {}, json);
      self.backend.strings = self.strings;
      return { ok: true, url: url };
    }, function () {
      self.strings = deepMerge({}, global.DreameStrings || {});
      self.backend.strings = self.strings;
      return { ok: false, url: url };
    });
  };
  Context.prototype.widgetDevice = function () {
    var devs = this.backend.devices;
    return devs[Math.min(this.deviceIndex, devs.length - 1)] || null;
  };
  Context.prototype.toastAll = function (text) {
    Object.keys(this.frames).forEach(function (id) {
      var f = this.frames[id];
      if (f && f.toast) f.toast(text);
    }, this);
  };

  // Widget manifest: production widget.compose.json under the base, with variant proposals on top.
  Context.prototype.widgetManifest = function (view, source) {
    var self = this;
    var url = new URL(view.compose, source && source.type === 'base' ? baseUrl(source) : REPO_ROOT).href;
    var load = this.composeCache[url] || (this.composeCache[url] = loadJson(url).catch(function () { return null; }));
    return load.then(function (compose) {
      var settings = {};
      var defs = [];
      var height = view.defaults.height;
      if (compose) {
        (compose.settings || []).forEach(function (s) { settings[s.id] = s.value; defs.push(s); });
        height = compose.height !== undefined ? compose.height : null;
      } else {
        settings = Object.assign({}, view.defaults.settings);
      }
      var proposal = source && source.type === 'variant' && self.manifest && self.manifest[view.id] && self.manifest[view.id][source.letter];
      if (proposal) {
        (proposal.settings || []).forEach(function (s) {
          if (!(s.id in settings)) defs.push(s);
          settings[s.id] = s.value;
        });
        if (proposal.height !== undefined) height = proposal.height;
      }
      return { height: height, settings: settings, defs: defs, composeFound: !!compose };
    });
  };

  // ── Building the iframe document ─────────────────────────────────────────────────────────────

  function injectDocument(html, viewDirUrl, frameId) {
    var src = String(html)
      .replace(/<script[^>]*src=["']\/homey\.js["'][^>]*>\s*<\/script>/gi, '<!-- /homey.js provided by the preview harness -->')
      .replace(/<link[^>]*href=["']\/homey(-widget)?\.css["'][^>]*>/gi, '<!-- Homey stylesheet emulated by the preview harness -->');
    var boot = '<base href="' + viewDirUrl + '">' +
      '<link rel="stylesheet" href="' + LIB_URL + 'homey-theme.css" data-harness>' +
      '<script>(function(){try{window.parent.DreameHarness._attach(window,' + JSON.stringify(frameId) + ');}catch(e){console.error("[harness] attach failed",e);}})();<\/script>';
    if (/<head[^>]*>/i.test(src)) return src.replace(/<head([^>]*)>/i, function (m) { return m + boot; });
    if (/<html[^>]*>/i.test(src)) return src.replace(/<html([^>]*)>/i, function (m) { return m + '<head>' + boot + '</head>'; });
    return '<!DOCTYPE html><html><head>' + boot + '</head><body>' + src + '</body></html>';
  }

  // ── Mock Homey objects ───────────────────────────────────────────────────────────────────────

  var WIDGET_API = ['ready', 'api', 'on', '__', 'getWidgetInstanceId', 'getSettings', 'setHeight', 'popup', 'hapticFeedback', 'getDeviceIds'];

  function guard(obj, frame, flavour) {
    if (typeof Proxy === 'undefined') return obj;
    return new Proxy(obj, {
      get: function (target, prop) {
        if (prop in target || typeof prop !== 'string' || prop === 'then' || prop === 'toJSON' || prop.charAt(0) === '_') return target[prop];
        frame.ctx.log({ type: 'warn', frame: frame.label, text: 'Homey.' + prop + ' is not part of the ' + flavour + ' API (docs).' });
        return undefined;
      },
    });
  }

  function makeHomey(win, frame) {
    var ctx = frame.ctx, view = frame.view, kind = view.kind;
    var listeners = {};
    function logCall(name, detail) { ctx.log({ type: 'homey', frame: frame.label, text: 'Homey.' + name + (detail ? ' ' + detail : '') }); }
    function t(key, tokens) { return translate(ctx.strings, key, tokens); }
    function on(event, cb) { (listeners[event] = listeners[event] || []).push(cb); return H; }
    var H;

    if (kind === 'settings') {
      var store = ctx.settingsStore || (ctx.settingsStore = {});
      H = {
        ready: function () { logCall('ready()'); frame.markReady(); },
        get: function (name, cb) {
          if (typeof name === 'function') { cb = name; name = null; }
          var v = name == null ? Object.assign({}, store) : store[name];
          setTimeout(function () { cb && cb(null, v === undefined ? null : v); }, 30);
        },
        set: function (name, value, cb) {
          store[name] = JSON.parse(JSON.stringify(value));
          logCall('set(' + JSON.stringify(name) + ')');
          setTimeout(function () { cb && cb(null); (listeners['settings.set'] || []).forEach(function (fn) { fn(name); }); }, 30);
        },
        unset: function (name, cb) {
          delete store[name];
          setTimeout(function () { cb && cb(null); (listeners['settings.unset'] || []).forEach(function (fn) { fn(name); }); }, 30);
        },
        on: on,
        api: function (method, path, body, cb) {
          if (typeof body === 'function') { cb = body; body = null; }
          var p = ctx.backend.request('settings', method, path, body);
          if (typeof cb === 'function') { p.then(function (r) { cb(null, r); }, function (e) { cb(e); }); return undefined; }
          return p;
        },
        alert: function (message, icon, cb) {
          if (typeof icon === 'function') { cb = icon; icon = null; }
          logCall('alert()', JSON.stringify(String(message)).slice(0, 80));
          var p = frame.dialog('alert', message);
          p.then(function () { cb && cb(null); });
          return typeof cb === 'function' ? undefined : p.then(function () {});
        },
        confirm: function (message, icon, cb) {
          if (typeof icon === 'function') { cb = icon; icon = null; }
          logCall('confirm()', JSON.stringify(String(message)).slice(0, 80));
          var p = frame.dialog('confirm', message);
          p.then(function (ok) { cb && cb(null, ok); });
          return typeof cb === 'function' ? undefined : p;
        },
        popup: function (url) { logCall('popup()', url); },
        openURL: function (url) { logCall('openURL()', url); },
        __: t,
      };
      return guard(H, frame, 'settings');
    }

    if (kind === 'widget') {
      var dev = ctx.widgetDevice();
      H = {
        ready: function (args) {
          logCall('ready(' + (args ? JSON.stringify(args) : '') + ')');
          if (args && args.height != null) {
            if (frame.manifest.height != null && frame.manifest.composeFound) ctx.log({ type: 'warn', frame: frame.label, text: 'Height set in widget.compose.json and in ready(); the docs say to use one.' });
            frame.setHeight(args.height);
          }
          frame.markReady();
        },
        api: function (method, path, body) { return ctx.backend.request(view.surface, method, path, body); },
        on: on,
        __: t,
        getWidgetInstanceId: function () { return 'preview-' + view.id + '-' + (frame.source.type === 'variant' ? frame.source.letter : 'prod'); },
        getSettings: function () { return Object.assign({}, frame.manifest.settings); },
        setHeight: function (height) {
          logCall('setHeight(' + JSON.stringify(height) + ')');
          frame.setHeight(height);
          return Promise.resolve();
        },
        popup: function (url) { logCall('popup()', url); return Promise.resolve(); },
        hapticFeedback: function () { frame.haptic(); },
        getDeviceIds: function () { return dev ? [dev.vacuumData.homeyId] : []; },
      };
      return guard(H, frame, 'widget');
    }

    // Pairing view
    var viewStore = {};
    H = {
      emit: function (event, data, cb) {
        logCall('emit(' + JSON.stringify(event) + ')');
        var p = pairHandler(frame, event, data);
        if (typeof cb === 'function') { p.then(function (r) { cb(null, r); }, function (e) { cb(e); }); }
        return p;
      },
      on: on,
      setTitle: function (title) { frame.setSheetTitle(title); },
      setSubtitle: function (subtitle) { frame.setSheetSubtitle(subtitle); },
      showView: function (id) { logCall('showView(' + JSON.stringify(id) + ')'); frame.showPairTemplate(id); },
      nextView: function () { logCall('nextView()'); frame.showPairTemplate('list_devices'); },
      prevView: function () { logCall('prevView()'); frame.reload(); },
      getCurrentView: function () { return 'login'; },
      createDevice: function (d) { return Promise.resolve(d); },
      getZone: function () { return Promise.resolve('zone-home'); },
      getOptions: function () { return Promise.resolve({}); },
      setNavigationClose: function () { logCall('setNavigationClose()'); },
      done: function () { logCall('done()'); frame.showPairTemplate('done'); },
      alert: function (message, icon, cb) {
        if (typeof icon === 'function') { cb = icon; icon = null; }
        logCall('alert()', JSON.stringify(String(message)).slice(0, 80));
        var p = frame.dialog('alert', message, icon);
        return p.then(function () { if (cb) cb(null); });
      },
      confirm: function (message, icon, cb) {
        if (typeof icon === 'function') { cb = icon; icon = null; }
        logCall('confirm()', JSON.stringify(String(message)).slice(0, 80));
        var p = frame.dialog('confirm', message, icon);
        return p.then(function (ok) { if (cb) cb(null, ok); return ok; });
      },
      popup: function (url) { logCall('popup()', url); },
      __: t,
      showLoadingOverlay: function () { frame.overlay(true); },
      hideLoadingOverlay: function () { frame.overlay(false); },
      getViewStoreValue: function (v, k) { return Promise.resolve((viewStore[v] || {})[k]); },
      setViewStoreValue: function (v, k, val) { (viewStore[v] = viewStore[v] || {})[k] = val; return Promise.resolve(); },
    };
    return guard(H, frame, 'pairing');
  }

  // Driver side of the pairing session: what drivers/vacuum/driver.js would answer.
  function pairHandler(frame, event, data) {
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        if (event !== 'login') { resolve(null); return; }
        var d = data || {};
        var user = String(d.username || '').trim();
        var pass = String(d.password || '');
        if (!user || !pass) { reject(new Error('Enter your e-mail address and password.')); return; }
        if (/offline/i.test(user)) { reject(new Error('Could not reach the Dreame servers. Check your internet connection and try again.')); return; }
        if (pass === 'wrong') { reject(new Error('Incorrect e-mail address or password.')); return; }
        if (d.region === 'cn') { reject(new Error('No Dreame account was found for this e-mail address in the China region. Pick your region, or Detect automatically.')); return; }
        resolve(true);
      }, 900 + Math.random() * 500);
    });
  }

  // ── Frame ────────────────────────────────────────────────────────────────────────────────────

  function Frame(container, opts) {
    this.ctx = opts.ctx;
    this.view = VIEWS[opts.view];
    this.source = opts.source || { type: 'base' };
    this.size = FRAMES.filter(function (f) { return f.id === opts.frame; })[0] || FRAMES[2];
    this.caption = opts.caption || '';
    this.id = 'f' + (++this.ctx.seq);
    this.label = this.view.label + ' · ' + (this.source.type === 'variant' ? 'variant ' + this.source.letter.toUpperCase() : 'production') + ' · ' + this.size.id;
    this.zoom = opts.zoom || 1;
    this.manifest = { height: null, settings: {}, defs: [] };
    this.ctx.frames[this.id] = this;
    this.build(container);
    this.reload();
  }

  Frame.prototype.build = function (container) {
    var self = this, view = this.view, size = this.size;
    this.el = h('figure', { class: 'pv-frame', 'data-kind': view.kind, 'data-theme': this.ctx.theme });
    var cap = h('figcaption', { class: 'pv-cap' }, [
      h('span', { class: 'pv-cap-title', text: view.label }),
      h('span', { class: 'pv-cap-meta', text: (this.source.type === 'variant' ? 'Variant ' + this.source.letter.toUpperCase() : 'Production') + ' · ' + size.label }),
    ]);
    var tools = h('div', { class: 'pv-tools' }, [
      h('button', { type: 'button', class: 'pv-tool', title: 'Reload this frame', 'aria-label': 'Reload ' + view.label, html: ICONS.reload, onclick: function () { self.reload(); } }),
      view.kind === 'widget' ? h('button', { type: 'button', class: 'pv-tool', title: 'Widget settings', 'aria-label': 'Widget settings for ' + view.label, html: ICONS.gear, onclick: function () { self.toggleSettings(); } }) : null,
      h('a', { class: 'pv-tool', title: 'Open the source file', 'aria-label': 'Open the source of ' + view.label, target: '_blank', rel: 'noopener', html: ICONS.open, href: viewUrl(view, this.source) }),
    ]);
    if (this.caption) cap.appendChild(h('span', { class: 'pv-cap-note', text: this.caption }));
    cap.appendChild(tools);

    this.phone = h('div', { class: 'pv-phone', style: { width: size.w + 'px', height: size.h + 'px' } });
    this.scaler = h('div', { class: 'pv-scaler', style: { width: size.w * this.zoom + 'px', height: size.h * this.zoom + 'px' } }, this.phone);
    this.phone.style.transform = 'scale(' + this.zoom + ')';

    var status = h('div', { class: 'pv-status' }, [h('span', { text: '9:41' }), h('span', { class: 'pv-status-icons', html: '<i></i><i></i><b></b>' })]);
    this.phone.appendChild(status);

    this.iframe = h('iframe', { class: 'pv-iframe', title: view.label + ' preview', loading: 'eager' });

    if (view.kind === 'settings') {
      this.phone.appendChild(h('div', { class: 'pv-nav' }, [h('span', { class: 'pv-nav-back', html: ICONS.back }), h('span', { class: 'pv-nav-title', text: 'Dreame' }), h('span')]));
      this.body = h('div', { class: 'pv-body pv-body-page' }, this.iframe);
    } else if (view.kind === 'pair') {
      this.sheetTitle = h('span', { class: 'pv-sheet-title', text: translate(this.ctx.strings, 'pair.login.title') });
      this.sheetSub = h('span', { class: 'pv-sheet-sub' });
      this.phone.appendChild(h('div', { class: 'pv-sheet-head' }, [
        h('span', { class: 'pv-sheet-titles' }, [this.sheetTitle, this.sheetSub]),
        h('span', { class: 'pv-sheet-close', html: ICONS.close }),
      ]));
      this.body = h('div', { class: 'pv-body pv-body-page' }, this.iframe);
    } else {
      this.widgetTitle = h('div', { class: 'pv-widget-title', text: view.title });
      this.card = h('div', { class: 'pv-widget-card', style: { width: (size.w - DASH_GUTTER * 2) + 'px' } }, this.iframe);
      this.body = h('div', { class: 'pv-body pv-dash' }, [
        h('div', { class: 'pv-dash-head' }, [h('span', { class: 'pv-dash-name', text: 'Home' }), h('span', { class: 'pv-dash-sub', text: 'Dashboard' })]),
        this.widgetTitle,
        this.card,
        h('div', { class: 'pv-dash-ghost', style: { width: (size.w - DASH_GUTTER * 2) + 'px' } }),
      ]);
    }
    this.phone.appendChild(this.body);
    this.loading = h('div', { class: 'pv-loading', role: 'status' }, [h('span', { class: 'pv-spinner' })]);
    (view.kind === 'widget' ? this.card : this.body).appendChild(this.loading);
    this.layer = h('div', { class: 'pv-layer' });
    this.phone.appendChild(this.layer);
    this.toastEl = h('div', { class: 'pv-toast', role: 'status', 'aria-live': 'polite' });
    this.phone.appendChild(this.toastEl);
    this.hapticEl = h('div', { class: 'pv-haptic' });
    this.phone.appendChild(this.hapticEl);

    this.settingsPanel = h('div', { class: 'pv-settings', hidden: true });

    this.el.appendChild(cap);
    this.el.appendChild(this.scaler);
    this.el.appendChild(this.settingsPanel);
    container.appendChild(this.el);
  };

  Frame.prototype.reload = function () {
    var self = this, view = this.view;
    this.ready = false;
    this.loading.hidden = false;
    this.loading.classList.remove('pv-loading-stuck');
    this.iframe.classList.add('pv-hidden');
    this.layer.textContent = '';
    clearTimeout(this.readyTimer);
    var url = viewUrl(view, this.source);
    var dir = url.slice(0, url.lastIndexOf('/') + 1);
    var prep = view.kind === 'widget' ? this.ctx.widgetManifest(view, this.source) : Promise.resolve(null);
    prep.then(function (manifest) {
      if (manifest) {
        self.manifest = manifest;
        self.applyHeight(manifest.height == null ? 160 : manifest.height);
        self.renderSettingsPanel();
      }
      return loadText(url);
    }).then(function (html) {
      self.iframe.srcdoc = injectDocument(html, dir, self.id);
      self.readyTimer = setTimeout(function () {
        if (self.ready) return;
        self.loading.classList.add('pv-loading-stuck');
        self.loading.setAttribute('data-msg', 'Homey.ready() was not called within 8 s');
        self.ctx.log({ type: 'warn', frame: self.label, text: 'Homey.ready() was not called within 8 s. Homey keeps showing its loader.' });
        if (view.kind === 'pair') self.markReady();
      }, view.kind === 'pair' ? 400 : 8000);
    }).catch(function (err) {
      self.loading.hidden = true;
      self.layer.appendChild(h('div', { class: 'pv-error' }, [h('strong', { text: 'Could not load this view' }), h('span', { text: err.message })]));
      self.ctx.log({ type: 'error', frame: self.label, text: err.message });
    });
  };

  Frame.prototype.destroy = function () {
    clearTimeout(this.readyTimer);
    delete this.ctx.frames[this.id];
    if (this.el.parentNode) this.el.parentNode.removeChild(this.el);
  };

  Frame.prototype.markReady = function () {
    if (this.ready) return;
    this.ready = true;
    this.loading.hidden = true;
    this.iframe.classList.remove('pv-hidden');
  };

  Frame.prototype.applyHeight = function (height) {
    if (this.view.kind !== 'widget') return;
    var w = this.size.w - DASH_GUTTER * 2;
    var px;
    if (typeof height === 'string' && /%$/.test(height.trim())) px = Math.round(w * parseFloat(height) / 100);
    else px = Math.round(Number(height));
    if (!isFinite(px) || px <= 0) px = 160;
    this.card.style.height = px + 'px';
    this.iframe.style.height = px + 'px';
    this.currentHeight = px;
  };
  Frame.prototype.setHeight = function (height) {
    this.applyHeight(height == null ? (this.manifest.height == null ? 160 : this.manifest.height) : height);
  };

  Frame.prototype.haptic = function () {
    var el = this.hapticEl;
    el.classList.remove('on');
    void el.offsetWidth;
    el.classList.add('on');
  };

  Frame.prototype.toast = function (text) {
    var el = this.toastEl;
    el.textContent = text;
    el.classList.add('on');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(function () { el.classList.remove('on'); }, 2600);
  };

  Frame.prototype.overlay = function (on) {
    if (!on) { if (this.overlayEl) { this.overlayEl.remove(); this.overlayEl = null; } return; }
    if (this.overlayEl) return;
    this.overlayEl = h('div', { class: 'pv-overlay' }, h('span', { class: 'pv-spinner' }));
    this.layer.appendChild(this.overlayEl);
  };

  Frame.prototype.setSheetTitle = function (t) { if (this.sheetTitle) this.sheetTitle.textContent = t; };
  Frame.prototype.setSheetSubtitle = function (t) { if (this.sheetSub) this.sheetSub.textContent = t; };

  // Native-style alert/confirm drawn over the frame (Homey shows its own dialog, not window.alert).
  Frame.prototype.dialog = function (type, message, icon) {
    var self = this;
    return new Promise(function (resolve) {
      var close = function (v) { wrap.remove(); resolve(v); };
      var ok = h('button', { type: 'button', class: 'pv-dlg-btn pv-dlg-ok', text: 'OK', onclick: function () { close(true); } });
      var buttons = [ok];
      if (type === 'confirm') buttons.unshift(h('button', { type: 'button', class: 'pv-dlg-btn', text: 'Cancel', onclick: function () { close(false); } }));
      var wrap = h('div', { class: 'pv-dlg-wrap', onkeydown: function (e) { if (e.key === 'Escape') close(type === 'alert'); } }, h('div', { class: 'pv-dlg', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': type === 'confirm' ? 'Confirm' : 'Message' }, [
        icon ? h('div', { class: 'pv-dlg-icon pv-dlg-icon-' + icon, text: icon === 'error' ? '!' : 'i' }) : null,
        h('p', { class: 'pv-dlg-msg', text: String(message) }),
        h('div', { class: 'pv-dlg-btns' }, buttons),
      ]));
      self.layer.appendChild(wrap);
      setTimeout(function () { ok.focus(); }, 30);
    });
  };

  // Homey's built-in pairing templates after the custom login view.
  Frame.prototype.showPairTemplate = function (id) {
    var self = this;
    this.layer.textContent = '';
    var devs = this.ctx.backend.devices.map(function (d) { return d.vacuumData; });
    var screen;
    if (id === 'list_devices') {
      this.setSheetTitle('Select Vacuum');
      var picked = {};
      var next = h('button', { type: 'button', class: 'pv-tpl-next', text: 'Next', disabled: true, onclick: function () { self.showPairTemplate('add_devices'); } });
      screen = h('div', { class: 'pv-tpl' }, [
        h('ul', { class: 'pv-tpl-list' }, devs.map(function (d) {
          var row = h('li', { class: 'pv-tpl-row', tabindex: '0', role: 'checkbox', 'aria-checked': 'false', onclick: function () {
            picked[d.id] = !picked[d.id];
            row.setAttribute('aria-checked', picked[d.id] ? 'true' : 'false');
            next.disabled = !Object.keys(picked).some(function (k) { return picked[k]; });
          } }, [h('span', { class: 'pv-tpl-icon', html: ICONS.robot }), h('span', { class: 'pv-tpl-name' }, [h('b', { text: d.name }), h('small', { text: d.model })]), h('span', { class: 'pv-tpl-check', html: ICONS.check })]);
          return row;
        })),
        h('div', { class: 'pv-tpl-foot' }, [h('button', { type: 'button', class: 'pv-tpl-back', text: 'Back', onclick: function () { self.setSheetTitle(translate(self.ctx.strings, 'pair.login.title')); self.reload(); } }), next]),
        h('p', { class: 'pv-tpl-note', text: 'Homey template (list_devices), mocked by the harness.' }),
      ]);
    } else if (id === 'add_devices' || id === 'done') {
      this.setSheetTitle('Devices Added');
      screen = h('div', { class: 'pv-tpl pv-tpl-done' }, [
        h('span', { class: 'pv-tpl-done-icon', html: ICONS.check }),
        h('p', { text: 'Your vacuum was added to Homey.' }),
        h('button', { type: 'button', class: 'pv-tpl-back', text: 'Start over', onclick: function () { self.setSheetTitle(translate(self.ctx.strings, 'pair.login.title')); self.reload(); } }),
        h('p', { class: 'pv-tpl-note', text: 'Homey template (add_devices), mocked by the harness.' }),
      ]);
    } else {
      screen = h('div', { class: 'pv-tpl' }, h('p', { text: 'Homey would now show the view "' + id + '".' }));
    }
    this.layer.appendChild(screen);
  };

  Frame.prototype.toggleSettings = function () {
    this.settingsPanel.hidden = !this.settingsPanel.hidden;
  };

  Frame.prototype.renderSettingsPanel = function () {
    var self = this, p = this.settingsPanel;
    p.textContent = '';
    var m = this.manifest;
    p.appendChild(h('div', { class: 'pv-settings-head', text: 'Widget settings' + (m.composeFound ? '' : ' (built-in defaults)') }));
    (m.defs.length ? m.defs : Object.keys(m.settings).map(function (k) { return { id: k, type: typeof m.settings[k] === 'boolean' ? 'checkbox' : 'text', title: { en: k } }; })).forEach(function (def) {
      var title = def.title && (def.title.en || def.title) || def.id;
      var row;
      if (def.type === 'checkbox') {
        var cb = h('input', { type: 'checkbox' });
        cb.checked = !!m.settings[def.id];
        cb.addEventListener('change', function () { m.settings[def.id] = cb.checked; self.reload(); });
        row = h('label', { class: 'pv-set-row' }, [cb, h('span', { text: title })]);
      } else if (def.type === 'dropdown') {
        var sel = h('select', {}, (def.values || []).map(function (v) { return h('option', { value: v.id, text: (v.title && (v.title.en || v.title)) || v.id }); }));
        sel.value = m.settings[def.id];
        sel.addEventListener('change', function () { m.settings[def.id] = sel.value; self.reload(); });
        row = h('label', { class: 'pv-set-row pv-set-col' }, [h('span', { text: title }), sel]);
      } else {
        var inp = h('input', { type: 'text', value: m.settings[def.id] == null ? '' : m.settings[def.id] });
        inp.addEventListener('change', function () { m.settings[def.id] = inp.value; self.reload(); });
        row = h('label', { class: 'pv-set-row pv-set-col' }, [h('span', { text: title }), inp]);
      }
      p.appendChild(row);
    });
    p.appendChild(h('div', { class: 'pv-settings-meta', text: 'Height: ' + (m.height == null ? 'set by Homey.ready({ height })' : JSON.stringify(m.height)) }));
  };

  // Called from inside the iframe, before the view's own scripts run.
  function attach(win, frameId) {
    var ctx = null, frame = null;
    Object.keys(global.DreameHarness._contexts).forEach(function (k) {
      var c = global.DreameHarness._contexts[k];
      if (c.frames[frameId]) { ctx = c; frame = c.frames[frameId]; }
    });
    if (!frame) throw new Error('Unknown frame ' + frameId);
    var doc = win.document;
    doc.documentElement.setAttribute('data-homey-surface', frame.view.kind === 'widget' ? 'widget' : frame.view.kind);
    if (ctx.theme === 'dark') doc.documentElement.classList.add('homey-dark-mode');

    // Surface console errors in the harness log.
    ['error', 'warn'].forEach(function (level) {
      var orig = win.console[level].bind(win.console);
      win.console[level] = function () {
        var text = Array.prototype.map.call(arguments, function (a) { return a && a.message ? a.message : (typeof a === 'string' ? a : JSON.stringify(a)); }).join(' ');
        ctx.log({ type: level === 'error' ? 'error' : 'warn', frame: frame.label, text: text });
        orig.apply(null, arguments);
      };
    });
    win.addEventListener('error', function (e) { ctx.log({ type: 'error', frame: frame.label, text: e.message + ' (' + (e.lineno || '?') + ')' }); });

    var Homey = makeHomey(win, frame);
    win.Homey = Homey;
    frame.homey = Homey;

    function i18n() {
      doc.querySelectorAll('[data-i18n]').forEach(function (n) {
        var key = n.getAttribute('data-i18n');
        var s = translate(ctx.strings, key);
        if (s !== key) n.textContent = s;
      });
    }
    if (frame.view.kind !== 'pair') {
      doc.addEventListener('DOMContentLoaded', function () {
        i18n();
        setTimeout(function () {
          if (typeof win.onHomeyReady === 'function') {
            try { win.onHomeyReady(Homey); } catch (e) { ctx.log({ type: 'error', frame: frame.label, text: 'onHomeyReady threw: ' + e.message }); throw e; }
          } else {
            ctx.log({ type: 'warn', frame: frame.label, text: 'No global onHomeyReady(Homey) function found.' });
          }
        }, 60);
      });
    } else {
      doc.addEventListener('DOMContentLoaded', i18n);
    }
  }

  global.DreameHarness = {
    VIEWS: VIEWS,
    VIEW_ORDER: VIEW_ORDER,
    FRAMES: FRAMES,
    DESIGN_ROOT: DESIGN_ROOT,
    REPO_ROOT: REPO_ROOT,
    Context: Context,
    Frame: Frame,
    viewUrl: viewUrl,
    loadText: loadText,
    translate: translate,
    h: h,
    _contexts: {},
    _attach: attach,
    register: function (ctx) { var id = 'c' + Object.keys(this._contexts).length; this._contexts[id] = ctx; return id; },
  };
})(window);
