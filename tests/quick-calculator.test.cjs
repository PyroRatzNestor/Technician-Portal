const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'dashboard.html'), 'utf8');
const base = html.slice(html.indexOf('const f1='), html.indexOf('const PARTS='));
const landscape = html.slice(
  html.indexOf('/* ---------- landscape technical references ---------- */'),
  html.indexOf('/* ---------- filtration catalog references ---------- */')
);
const tools = vm.runInNewContext(`${base}\n${landscape}\ntools`, { PARTS: [], esc: String });
const init = html.slice(html.indexOf('function initQuickCalculators(){'), html.indexOf('function openDec('));

function load(saved = 'pressure_head') {
  const selected = [];
  const stored = {};
  const nodes = {
    '#quick_calc': {
      value: '',
      options: [],
      appendChild(option) { this.options.push(option); },
      addEventListener(event, callback) { assert.equal(event, 'change'); this.change = callback; }
    },
    '#quickConverter': {},
    '#quickCalc': {}
  };
  vm.runInNewContext(`${init}\ninitQuickCalculators()`, {
    tools,
    $: selector => nodes[selector],
    store: {get: () => saved, set: (key, value) => { stored[key] = value; }},
    document: {createElement: tag => { assert.equal(tag, 'option'); return {}; }},
    mountCalc: (selector, key) => selected.push([selector, key])
  });
  return {nodes, selected, stored};
}

test('quick dropdown includes every calculator exactly once, including contextual lookups', () => {
  const {nodes} = load();
  const options = nodes['#quick_calc'].options;
  assert.equal(options.length, Object.keys(tools).length);
  assert.equal(new Set(options.map(o => o.value)).size, options.length);
  for (const [key, tool] of Object.entries(tools)) {
    assert.ok(options.some(o => o.value === key && o.textContent === tool.name), key);
  }
  for (const key of ['tdh', 'sys', 'pipe', 'convwire', 'pathwire', 'dec_hunter', 'dec_rb',
    'landprecip', 'landwire', 'hdlrun', 'ph3', 'coords']) assert.ok(tools[key], key);
});

test('all quick selections mount locally and converter restores without a calculator instance', () => {
  const {nodes, selected, stored} = load();
  const select = nodes['#quick_calc'];
  assert.equal(nodes['#quickConverter'].hidden, false);
  assert.equal(nodes['#quickCalc'].hidden, true);
  for (const key of Object.keys(tools)) {
    select.value = key;
    select.change();
    assert.deepEqual(selected.at(-1), ['#quickCalc', key]);
    assert.equal(nodes['#quickConverter'].hidden, true);
    assert.equal(nodes['#quickCalc'].hidden, false);
    assert.equal(stored.tracerQuickCalculator, key);
  }
  select.value = 'pressure_head';
  select.change();
  assert.equal(nodes['#quickConverter'].hidden, false);
  assert.equal(nodes['#quickCalc'].hidden, true);
  assert.equal(nodes['#quickCalc'].innerHTML, '');
});

test('quick calculator restores selection and falls back for removed tools', () => {
  assert.deepEqual(load('pipe').selected, [['#quickCalc', 'pipe']]);
  assert.equal(load('psrwire').nodes['#quick_calc'].value, 'pressure_head');
});

test('embedded controls are instance-scoped and optional inputs remain supported', () => {
  const mount = html.slice(html.indexOf('function mountCalc('), html.indexOf('function initQuickCalculators('));
  assert.match(mount, /prefix=host\.id\+'\s*_'/);
  assert.match(mount, /!\['r','gauge','ref','vs','slip'\]\.includes\(id\)/);
  assert.match(mount, /tracerQuickTool_/);
  assert.match(mount, /data-calc-notes/);
  assert.match(mount, /bindCoordinateCopy\(output,v\)/);
  assert.doesNotMatch(html, /id="cpc"/);
  assert.match(html, /id="quick_calc"/);
  assert.match(html, /id="quickConverter"/);
});

test('Hz and RPM rejects invalid poles and slip and does not infer running speed without slip', () => {
  assert.match(tools.hz.calc({hz:50,poles:4,slip:4}), /1500 RPM.*1440 RPM/);
  assert.match(tools.hz.calc({hz:60,poles:3,slip:2.5}), /positive even whole number/);
  assert.match(tools.hz.calc({hz:60,poles:2,slip:-5}), /between 0 and 100%/);
  assert.match(tools.hz.calc({hz:60,poles:2,slip:150}), /between 0 and 100%/);
  const noSlip = tools.hz.calc({hz:60,poles:2,slip:NaN});
  assert.match(noSlip, /Synchronous <b>3600 RPM<\/b>.*running speed unavailable without slip/);
  assert.doesNotMatch(noSlip, /approx\. running/);
});

test('transducer scaling rejects invalid and overflowing values and supports the gauge comparison', () => {
  assert.match(tools.xdcr.calc({lo:0,hi:100,ma:12,gauge:50}), /50\.0 psi.*0\.0 psi/);
  assert.match(tools.xdcr.calc({lo:0,hi:100,ma:3.7,gauge:NaN}), /-1\.9 psi.*outside 4–20 mA/);
  assert.match(tools.xdcr.calc({lo:0,hi:0,ma:12,gauge:NaN}), /high range must differ/);
  assert.match(tools.xdcr.calc({lo:0,hi:1e200,ma:20,gauge:NaN}), /outside the supported range/);
  assert.match(tools.xdcr.calc({lo:0,hi:100,ma:NaN,gauge:50}), /Enter finite low\/high range/);
});

test('flow sensor checks integer pulse counts, positive references and finite results', () => {
  assert.match(tools.flowcal.calc({kf:10,n:500,t:60,ref:50}), /Measured flow.*50\.0 gpm.*0\.0%/);
  assert.match(tools.flowcal.calc({kf:10,n:0,t:60,ref:NaN}), /Measured flow.*0\.0 gpm/);
  assert.match(tools.flowcal.calc({kf:10,n:1.5,t:60,ref:NaN}), /data-result-valid="false".*whole number/);
  assert.match(tools.flowcal.calc({kf:10,n:500,t:60,ref:-2}), /data-result-valid="false".*Reference flow must be above zero/);
  assert.match(tools.flowcal.calc({kf:1e-308,n:500,t:1e-308,ref:NaN}), /data-result-valid="false".*outside the supported numeric range/);
  assert.match(tools.flowcal.calc({kf:0,n:500,t:60,ref:NaN}), /data-result-valid="false"/);
});

test('drip precipitation calculates the spacing average and rejects invalid or overflowing inputs', () => {
  const calc = values => tools.drip.calc({gph:1,row:12,emit:12,length:0,area:0,...values});
  assert.match(calc({}), /Application rate <b>1\.60 in\/hr<\/b>/);
  assert.match(calc({gph:2,row:18}), /Application rate <b>2\.14 in\/hr<\/b>.*12 in × 12 in\) <b>3\.21 in\/hr/);
  assert.match(calc({gph:0.001}), /Application rate <b>0\.00160 in\/hr/);
  for (const values of [{gph:0},{row:-1},{emit:NaN},{length:-1},{area:-1},{gph:1e200,row:1e-200,emit:1e-200},{row:1e200,emit:1e200},{area:1e308,row:1e-308}]) {
    assert.match(calc(values), /data-result-valid="false"/);
  }
});

test('drip flow estimates distinguish installed tubing from area-based layout', () => {
  const calc = values => tools.drip.calc({gph:0.6,row:18,emit:12,length:0,area:0,...values});
  assert.match(calc({length:1200,area:1800}), /0\.64 in\/hr.*100 ft.*60\.00 GPH.*1\.00 GPM.*1200 ft emitter tubing.*720\.00 GPH.*12\.00 GPM.*1800 sq ft.*1200\.00 ft.*720\.00 GPH.*12\.00 GPM/);
  assert.match(calc({emit:18,length:1200}), /100 ft.*40\.00 GPH.*1200 ft emitter tubing.*480\.00 GPH.*8\.00 GPM/);
  assert.doesNotMatch(calc({}), /ft emitter tubing: estimated|For .* sq ft/);
});
