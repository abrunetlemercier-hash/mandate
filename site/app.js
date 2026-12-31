(function () {
  'use strict';
  var BASE = 'https://github.com/abrunetlemercier-hash/mandate/releases/download/v0.1.0/';
  var LABEL = {
    'mac-arm64': 'Mac (Apple silicon)', 'mac-intel': 'Mac (Intel)',
    'windows': 'Windows', 'linux': 'Linux'
  };
  var PATTERNS = {
    'mac-arm64': /arm64\.dmg$/i,
    'mac-intel': /^(?!.*arm64).*\.dmg$/i,
    'windows': /Setup.*\.exe$/i,
    'linux': /\.AppImage$/i
  };
  // Fallback (v0.1.0), mirrors the HTML so the page works if the API fails.
  var info = {
    'mac-arm64': { url: BASE + 'Mandate-0.1.0-arm64.dmg', size: '117 MB', name: 'Mandate-0.1.0-arm64.dmg' },
    'mac-intel': { url: BASE + 'Mandate-0.1.0.dmg', size: '124 MB', name: 'Mandate-0.1.0.dmg' },
    'windows': { url: BASE + 'Mandate-Setup-0.1.0.exe', size: '119 MB', name: 'Mandate-Setup-0.1.0.exe' },
    'linux': { url: BASE + 'Mandate-0.1.0.AppImage', size: '123 MB', name: 'Mandate-0.1.0.AppImage' }
  };
  var version = '0.1.0';
  var os = null; // 'mac-arm64' | 'mac-intel' | 'windows' | 'linux' | null (mobile/unknown)
  var mobile = false;

  function $(s, r) { return (r || document).querySelector(s); }

  function webglRenderer() {
    try {
      var c = document.createElement('canvas');
      var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (!gl) return '';
      var ext = gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '') : '';
    } catch (e) { return ''; }
  }

  function macArch() {
    var r = webglRenderer();
    if (/Apple/i.test(r)) return Promise.resolve('mac-arm64');
    if (/Intel|AMD|Radeon|NVIDIA|GeForce/i.test(r)) return Promise.resolve('mac-intel');
    return Promise.resolve('mac-arm64'); // unknown: Apple silicon is the common case
  }

  function detect() {
    var uad = navigator.userAgentData;
    var ua = navigator.userAgent || '';
    var plat = ((uad && uad.platform) || navigator.platform || '').toLowerCase();
    if (/android|iphone|ipad|ipod/i.test(ua) || (uad && uad.mobile)) { mobile = true; return Promise.resolve(null); }
    // iPadOS reports as a Mac but has touch points
    if (/mac/.test(plat) && navigator.maxTouchPoints > 1) { mobile = true; return Promise.resolve(null); }
    if (/win/.test(plat) || /Windows/.test(ua)) return Promise.resolve('windows');
    if (/mac/.test(plat) || /Macintosh|Mac OS X/.test(ua)) {
      if (uad && uad.getHighEntropyValues) {
        return uad.getHighEntropyValues(['architecture']).then(function (v) {
          if (v.architecture === 'arm') return 'mac-arm64';
          if (v.architecture === 'x86') return 'mac-intel';
          return macArch();
        }, macArch);
      }
      return macArch();
    }
    if (/linux|x11/.test(plat) || /Linux|X11/.test(ua)) return Promise.resolve('linux');
    return Promise.resolve(null);
  }

  function render() {
    // table
    Object.keys(info).forEach(function (k) {
      var row = $('tr[data-row="' + k + '"]');
      if (!row) return;
      $('.file', row).textContent = info[k].name;
      $('.size', row).textContent = info[k].size;
      $('a.dl', row).href = info[k].url;
      row.classList.toggle('hl', k === os);
    });
    // primary button
    var key = os || 'mac-arm64';
    var btn = $('#dl-primary');
    var label = $('#dl-label');
    var meta = $('#dl-meta');
    btn.href = info[key].url;
    if (mobile) {
      btn.href = '#downloads';
      label.textContent = 'See downloads';
      meta.textContent = 'v' + version + ' · Mac, Windows, Linux';
      $('#mobile-note').hidden = false;
      $('#others').hidden = true;
      return;
    }
    label.textContent = 'Download for ' + LABEL[key];
    meta.textContent = 'v' + version + ' · ' + info[key].size + ' · free';
    // other choices, always shown
    var others = $('#others');
    others.textContent = 'Other systems:';
    Object.keys(LABEL).forEach(function (k) {
      if (k === key) return;
      var a = document.createElement('a');
      a.href = info[k].url;
      a.textContent = LABEL[k];
      others.appendChild(a);
    });
  }

  function mb(bytes) { return Math.floor(bytes / 1048576) + ' MB'; } // MiB, as GitHub shows

  function upgrade(rel) {
    if (!rel || !Array.isArray(rel.assets)) return;
    var found = 0;
    Object.keys(PATTERNS).forEach(function (k) {
      for (var i = 0; i < rel.assets.length; i++) {
        var a = rel.assets[i];
        if (PATTERNS[k].test(a.name) && /^https:\/\/github\.com\//.test(a.browser_download_url)) {
          info[k] = { url: a.browser_download_url, size: mb(a.size), name: a.name };
          found++;
          return;
        }
      }
    });
    if (found && rel.tag_name) version = String(rel.tag_name).replace(/^v/, '');
  }

  detect().then(function (k) { os = k; render(); }).then(function () {
    var ctl = ('AbortController' in window) ? new AbortController() : null;
    var t = ctl && setTimeout(function () { ctl.abort(); }, 6000);
    return fetch('https://api.github.com/repos/abrunetlemercier-hash/mandate/releases/latest',
      { headers: { Accept: 'application/vnd.github+json' }, signal: ctl ? ctl.signal : undefined })
      .then(function (r) { clearTimeout(t); if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (rel) { upgrade(rel); render(); });
  }).catch(function () { /* keep the hardcoded v0.1.0 fallback */ });
})();
