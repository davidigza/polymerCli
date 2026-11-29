/* Adaptador de suites HTML WCT al runner Mocha del navegador, controlado por Vitest. */
(function () {
  'use strict';
  mocha.setup({ ui: 'tdd', timeout: 10000 });
  window.describe = window.suite; window.it = window.test; window.before = window.suiteSetup; window.after = window.suiteTeardown; window.beforeEach = window.setup; window.afterEach = window.teardown;
  window.WCT = { loadSuites: function (paths) { if (!Array.isArray(paths)) throw new Error('WCT.loadSuites requiere un array'); window.__polymerLoadedSuites = (window.__polymerLoadedSuites || []).concat(paths); } };
  var cleanups = [];
  function flushPolymer() {
    if (window.Polymer && typeof Polymer.flush === 'function') Polymer.flush();
    else if (window.Polymer && Polymer.dom) Polymer.dom.flush();
  }
  window.fixture = function (id, model, callback) {
    if (typeof model === 'function') { callback = model; model = undefined; }
    var source = document.getElementById(id);
    if (!source) throw new Error('Fixture no encontrado: ' + id);
    var template = source.querySelector('template');
    if (!template) throw new Error('Fixture sin template: ' + id);
    var fragment = document.importNode(template.content, true);
    var nodes = Array.prototype.slice.call(fragment.childNodes);
    var elements = nodes.filter(function (node) { return node.nodeType === 1; });
    var parent = document.createElement('div'); document.body.appendChild(parent); parent.appendChild(fragment);
    cleanups.push(function () { parent.remove(); });
    if (model) elements.forEach(function (element) { Object.keys(model).forEach(function (key) { element[key] = model[key]; }); });
    flushPolymer();
    var result = elements.length === 1 ? elements[0] : elements;
    if (callback) setTimeout(function () { callback(result); }, 0);
    return result;
  };
  fixture.restore = function () { cleanups.splice(0).forEach(function (fn) { fn(); }); };
  window.flush = function (callback) {
    flushPolymer();
    if (callback) setTimeout(callback, 0);
  };
  window.flushAsynchronousOperations = flushPolymer;
  window.waitFor = function (callback, next, interval, timeout) {
    var start = Date.now();
    (function retry() {
      try { callback(); if (next) next(); }
      catch (error) { if (Date.now() - start >= (timeout || 5000)) { if (next) next(error); else throw error; } else setTimeout(retry, interval || 10); }
    })();
  };
  window.__polymerRunTests = function () {
    if (window.__polymerTestsStarted) return;
    window.__polymerTestsStarted = true;
    mocha.suite.afterEach(function () { fixture.restore(); if (window.sinon) sinon.restore(); });
    var failures = [], passed = 0;
    var runner = mocha.run(function (count) { window.__polymerTestResult = { failures: count, passed: passed, errors: failures }; });
    runner.on('pass', function () { passed++; });
    runner.on('fail', function (test, error) { failures.push({ title: test.fullTitle(), message: error.message, stack: error.stack }); });
  };
})();
