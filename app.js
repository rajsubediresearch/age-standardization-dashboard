/* ============================================================
   Age Standardization Dashboard — app.js  v2.2
   Teaching-focused: live formula substitution, population
   color-coding, preset age schemes, hide/show rows, undo.

   v2.2 fixes
   - Byar 95% CI upper limit now uses (O+1), as Byar's method requires
   - Exact Poisson 95% CI for the SMR shown alongside Byar's
   - Indirectly standardized rate = SMR × crude rate of the STANDARD
     population (weighted by standard population sizes)
   - Direct method: optional study population sizes give the true
     crude rate and a Fay–Feuer (gamma) 95% CI for the standardized rate
     (the old "crude (mean) rate" was an unweighted mean of rates)
   - Rate unit selector (per 1,000 / 10,000 / 100,000) is used in
     every calculation, not only in labels
   - Observed events are kept when the tables re-render
   - Interpretation says whether the 95% CI includes the null
   ============================================================ */

'use strict';

/* ── State ── */
let method         = 'direct';
let ageGroups      = [];
let stdPop         = [];   // direct: {pop: standard N, rate: study rate} · indirect: {rate: standard rate, pop: standard N}
let studyPop       = [];   // {pop: study N}  (direct: optional, indirect: required)
let lastResult     = null;
let studyRateLabel = 'Rate';
let rateBase       = 1000; // rates are per rateBase persons
let observedEvents = 280;  // indirect method
let prevState      = null; // one-level undo snapshot

const RATE_BASES = [1000, 10000, 100000];
const Z975 = 1.959963984540054;

/* ── Age group presets ── */
const PRESETS = {
  who_abridged: {
    label: 'WHO abridged (default)',
    groups: ['0–4','5–14','15–24','25–34','35–44','45–54','55–64','65–74','75+'],
  },
  who_5yr: {
    label: 'WHO 5-year bands',
    groups: ['0–4','5–9','10–14','15–19','20–24','25–29','30–34','35–39',
             '40–44','45–49','50–54','55–59','60–64','65–69','70–74','75–79','80–84','85+'],
  },
  us_census: {
    label: 'US Census broad',
    groups: ['<18','18–44','45–64','65–74','75+'],
  },
  working_age: {
    label: 'Working-age focused',
    groups: ['<15','15–24','25–44','45–54','55–64','65+'],
  },
  custom: {
    label: 'Custom',
    groups: [],
  },
};

/* ── Default data (WHO abridged, rates per 1,000) ── */
const DEFAULTS = {
  direct: {
    stdPop:    [8000,10000,12000,11000,10000,8500,7000,5000,2500],
    studyRate: [2.1, 0.5,  1.2,  1.8,  4.1,  9.3, 22.0,48.5,95.0],
    studyPop:  [1200,1800, 2200, 2000, 1900, 1600, 1300, 900, 400],
  },
  indirect: {
    stdRate:  [2.0, 0.4,  1.0,  1.5,  3.8,  8.5, 20.0,45.0,90.0],
    stdPop:   [8000,10000,12000,11000,10000,8500, 7000, 5000,2500],
    studyPop: [1200,1800, 2200, 2000, 1900, 1600, 1300, 900, 400],
    studyObs: 280,
  },
};

/* ── Hidden rows set ── */
let hiddenRows = new Set();

const fmtBase = () => rateBase.toLocaleString('en-US');
const perLabel = () => `per ${fmtBase()}`;

/* ============================================================
   Statistics helpers (no dependencies)
   ============================================================ */
function logGamma(x) {
  // Lanczos approximation (g = 7, n = 9)
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

// Regularized lower incomplete gamma P(a, x)
function gammaP(a, x) {
  if (x <= 0) return 0;
  if (x < a + 1) {
    let sum = 1 / a, term = sum;
    for (let n = 1; n < 1000; n++) {
      term *= x / (a + n); sum += term;
      if (Math.abs(term) < Math.abs(sum) * 1e-15) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
  }
  // continued fraction for Q(a, x)
  let b = x + 1 - a, c = 1 / 1e-300, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c; h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return 1 - Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
}

// Quantile of a gamma distribution with the given shape and scale (bisection on P)
function qgamma(p, shape, scale = 1) {
  if (shape <= 0 || p <= 0) return 0;
  let lo = 0, hi = Math.max(1, shape);
  while (gammaP(shape, hi) < p) hi *= 2;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (gammaP(shape, mid) < p) lo = mid; else hi = mid;
    if (hi - lo < 1e-12 * Math.max(1, hi)) break;
  }
  return ((lo + hi) / 2) * scale;
}

// Byar's approximation to the exact Poisson 95% CI for O/E
function byarCI(O, E) {
  const lower = O > 0
    ? (O * Math.pow(1 - 1 / (9 * O) - Z975 / (3 * Math.sqrt(O)), 3)) / E
    : 0;
  const O1 = O + 1;
  const upper = (O1 * Math.pow(1 - 1 / (9 * O1) + Z975 / (3 * Math.sqrt(O1)), 3)) / E;
  return [Math.max(0, lower), upper];
}

// Exact (Garwood) Poisson 95% CI for O/E
function exactPoissonCI(O, E) {
  const lower = O > 0 ? qgamma(0.025, O, 1) / E : 0;
  const upper = qgamma(0.975, O + 1, 1) / E;
  return [lower, upper];
}

// Fay & Feuer (1997) gamma 95% CI for a directly standardized rate.
// events[i], persons[i] for the study population; weights[i] sum to 1. Returns per-person rates.
function fayFeuerCI(events, persons, weights) {
  const k = weights.map((w, i) => w / persons[i]);
  const dsr = k.reduce((s, ki, i) => s + ki * events[i], 0);
  const v = k.reduce((s, ki, i) => s + ki * ki * events[i], 0);
  const wm = Math.max(...k);
  const lower = dsr > 0 && v > 0 ? qgamma(0.025, (dsr * dsr) / v, v / dsr) : 0;
  const upper = qgamma(0.975, ((dsr + wm) ** 2) / (v + wm * wm), (v + wm * wm) / (dsr + wm));
  return [lower, upper];
}

/* ============================================================
   Init
   ============================================================ */
document.addEventListener('DOMContentLoaded', () => {
  buildPresetDropdown();
  loadDefaults();
});

function buildPresetDropdown() {
  const sel = document.getElementById('preset-select');
  if (!sel) return;
  Object.entries(PRESETS).forEach(([key, p]) => {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = p.label;
    sel.appendChild(opt);
  });
  sel.value = 'who_abridged';
  sel.addEventListener('change', () => applyPreset(sel.value));
}

/* ============================================================
   Method switching
   ============================================================ */
function setMethod(m) {
  saveUndo();
  method = m;
  document.getElementById('btn-direct').classList.toggle('active', m === 'direct');
  document.getElementById('btn-indirect').classList.toggle('active', m === 'indirect');
  loadDefaults();
}

/* ============================================================
   Presets
   ============================================================ */
function applyPreset(key) {
  if (key === 'custom') return; // let user type freely
  saveUndo();
  const groups = PRESETS[key].groups;
  const oldLen = ageGroups.length;
  ageGroups = [...groups];
  hiddenRows = new Set();

  // Resize data arrays: keep existing values row by row, pad new rows with zeros
  const newLen = groups.length;
  stdPop   = Array.from({ length: newLen }, (_, i) => i < oldLen && stdPop[i]   ? stdPop[i]   : { pop: 0, rate: 0 });
  studyPop = Array.from({ length: newLen }, (_, i) => i < oldLen && studyPop[i] ? studyPop[i] : { pop: 0 });
  clearError();
  clearResults();
  render();
}

/* ============================================================
   Load defaults
   ============================================================ */
function loadDefaults() {
  ageGroups = [...PRESETS.who_abridged.groups];
  hiddenRows = new Set();
  rateBase = 1000;

  if (method === 'direct') {
    stdPop = DEFAULTS.direct.stdPop.map((n, i) => ({ pop: n, rate: DEFAULTS.direct.studyRate[i] }));
    studyPop = DEFAULTS.direct.studyPop.map(n => ({ pop: n }));
  } else {
    stdPop = DEFAULTS.indirect.stdRate.map((r, i) => ({ rate: r, pop: DEFAULTS.indirect.stdPop[i] }));
    studyPop = DEFAULTS.indirect.studyPop.map(n => ({ pop: n }));
    observedEvents = DEFAULTS.indirect.studyObs;
  }

  const sel = document.getElementById('preset-select');
  if (sel) sel.value = 'who_abridged';

  render();
  clearError();
  clearResults();
}

function resetAgeGroupsOnly() {
  saveUndo();
  const sel = document.getElementById('preset-select');
  const key = sel ? sel.value : 'who_abridged';
  if (key === 'custom') return;
  applyPreset(key);
}

/* ============================================================
   Undo
   ============================================================ */
function saveUndo() {
  prevState = {
    method,
    ageGroups: JSON.parse(JSON.stringify(ageGroups)),
    stdPop:    JSON.parse(JSON.stringify(stdPop)),
    studyPop:  JSON.parse(JSON.stringify(studyPop)),
    hiddenRows: new Set(hiddenRows),
    studyRateLabel, rateBase, observedEvents,
  };
  document.getElementById('undo-btn').disabled = false;
}

function undo() {
  if (!prevState) return;
  ({ method, ageGroups, stdPop, studyPop, hiddenRows, studyRateLabel, rateBase, observedEvents } = prevState);
  prevState = null;
  document.getElementById('undo-btn').disabled = true;
  document.getElementById('btn-direct').classList.toggle('active', method === 'direct');
  document.getElementById('btn-indirect').classList.toggle('active', method === 'indirect');
  clearError();
  clearResults();
  render();
}

/* ============================================================
   Add / remove / toggle age groups
   ============================================================ */
function addAgeGroup() {
  saveUndo();
  ageGroups.push('');
  stdPop.push({ pop: 0, rate: 0 });
  studyPop.push({ pop: 0 });
  const sel = document.getElementById('preset-select');
  if (sel) sel.value = 'custom';
  render();
}

function removeAgeGroup(i) {
  saveUndo();
  ageGroups.splice(i, 1);
  stdPop.splice(i, 1);
  studyPop.splice(i, 1);
  const newHidden = new Set();
  hiddenRows.forEach(r => { if (r > i) newHidden.add(r - 1); else if (r < i) newHidden.add(r); });
  hiddenRows = newHidden;
  render();
}

function toggleHideRow(i) {
  saveUndo();
  if (hiddenRows.has(i)) hiddenRows.delete(i);
  else hiddenRows.add(i);
  render();
}

function setRateBase(v) {
  saveUndo();
  rateBase = +v || 1000;
  clearResults();
  render();
}

/* ============================================================
   Render
   ============================================================ */
function render() {
  renderAgeGroupList();
  if (method === 'direct') renderDirectTables();
  else                      renderIndirectTables();
  updateHiddenCount();
}

function updateHiddenCount() {
  const badge = document.getElementById('hidden-count');
  if (!badge) return;
  const n = hiddenRows.size;
  badge.textContent = n > 0 ? `${n} hidden` : '';
  badge.style.display = n > 0 ? 'inline-block' : 'none';
}

function renderAgeGroupList() {
  const el = document.getElementById('ag-list');
  let html = `<div class="ag-header-row" style="grid-template-columns:1fr 58px">
    <span>Label</span><span style="text-align:center">Actions</span>
  </div>`;
  ageGroups.forEach((ag, i) => {
    const hidden = hiddenRows.has(i);
    html += `
      <div class="ag-row${hidden ? ' ag-row-hidden' : ''}" style="grid-template-columns:1fr 58px">
        <input type="text" value="${escHtml(ag)}"
               onchange="ageGroups[${i}]=this.value; render()"
               placeholder="e.g. 25–34"
               ${hidden ? 'style="opacity:0.4"' : ''} />
        <div style="display:flex;gap:3px;justify-content:center">
          <button class="btn-icon${hidden ? ' btn-icon-muted' : ''}"
                  onclick="toggleHideRow(${i})"
                  title="${hidden ? 'Show row' : 'Hide row (exclude from computation)'}">
            ${hidden ? eyeOffIcon() : eyeIcon()}
          </button>
          <button class="btn-icon btn-icon-danger"
                  onclick="removeAgeGroup(${i})"
                  title="Delete row">✕</button>
        </div>
      </div>`;
  });
  el.innerHTML = html;
}

function eyeIcon() {
  return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
}
function eyeOffIcon() {
  return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;
}

// Measure name + unit selector, shared by both methods
function rateControlsHTML() {
  const safeLabel = escHtml(studyRateLabel || 'Rate');
  const opts = RATE_BASES.map(b =>
    `<option value="${b}"${b === rateBase ? ' selected' : ''}>per ${b.toLocaleString('en-US')}</option>`).join('');
  return `
    <div class="rate-label-row">
      <label class="rate-label-text">Measure:</label>
      <input type="text" id="rate-label-input" value="${safeLabel}"
             oninput="studyRateLabel=this.value; document.querySelectorAll('.rate-col-name').forEach(e=>e.textContent=this.value||'Rate')"
             placeholder="e.g. Mortality rate, Incidence rate"
             class="rate-label-input" />
      <select id="rate-base-select" class="rate-label-input rate-base-select" onchange="setRateBase(this.value)"
              title="Rates are entered per this many persons; all calculations use it">${opts}</select>
    </div>`;
}

function renderDirectTables() {
  document.getElementById('std-pop-section').style.display = 'block';
  document.getElementById('study-pop-section').style.display = 'none';
  document.getElementById('std-pop-label').textContent = 'Age-group data';
  document.getElementById('method-desc').innerHTML =
    `<div class="method-plain">
      <strong>What this does:</strong> Direct standardization asks — <em>"If the study population had the same age structure as the standard population, what would its overall rate be?"</em>
      It applies the study population's age-specific rates to the standard population's age distribution to produce a single comparable rate.
      Entering the study population's size in each age group (optional) also gives its true crude rate and a 95% confidence interval.
    </div>`;

  const el = document.getElementById('std-pop-table');
  const safeLabel = escHtml(studyRateLabel || 'Rate');
  let html = rateControlsHTML() + `
    <div class="ag-header-row table-header-direct" style="grid-template-columns:70px 1fr 1fr 1fr">
      <span>Age group</span>
      <span class="col-std">Pop (N)<span class="pop-badge pop-badge-std">standard</span></span>
      <span class="col-study"><span class="rate-col-name">${safeLabel}</span> ${perLabel()}<span class="pop-badge pop-badge-study">study pop</span></span>
      <span class="col-study">Pop (N), optional<span class="pop-badge pop-badge-study">study pop</span></span>
    </div>`;
  ageGroups.forEach((ag, i) => {
    if (hiddenRows.has(i)) return;
    html += `
      <div class="ag-row" style="grid-template-columns:70px 1fr 1fr 1fr">
        <input class="readonly" type="text" value="${escHtml(ag)}" readonly />
        <input type="number" min="0" value="${stdPop[i]?.pop ?? 0}"
               onchange="stdPop[${i}].pop=+this.value" class="input-std"/>
        <input type="number" min="0" step="0.01" value="${stdPop[i]?.rate ?? 0}"
               onchange="stdPop[${i}].rate=+this.value" class="input-study"/>
        <input type="number" min="0" value="${studyPop[i]?.pop || ''}" placeholder="—"
               onchange="studyPop[${i}]={pop:+this.value}" class="input-study"/>
      </div>`;
  });
  el.innerHTML = html;
}

function renderIndirectTables() {
  document.getElementById('std-pop-section').style.display = 'block';
  document.getElementById('study-pop-section').style.display = 'none';
  document.getElementById('std-pop-label').textContent = 'Age-group data';
  document.getElementById('method-desc').innerHTML =
    `<div class="method-plain">
      <strong>What this does:</strong> Indirect standardization asks — <em>"How many events would we expect in the study population if it experienced the same age-specific rates as the standard population?"</em>
      The SMR (Standardized Mortality/Morbidity Ratio) compares what actually happened to what was expected.
    </div>`;

  const el = document.getElementById('std-pop-table');
  const safeLabel = escHtml(studyRateLabel || 'Rate');
  let html = rateControlsHTML() + `
    <div class="ag-header-row" style="grid-template-columns:70px 1fr 1fr 1fr">
      <span>Age group</span>
      <span class="col-std"><span class="rate-col-name">${safeLabel}</span> ${perLabel()}<span class="pop-badge pop-badge-std">standard</span></span>
      <span class="col-std">Pop (N)<span class="pop-badge pop-badge-std">standard</span></span>
      <span class="col-study">Pop (N)<span class="pop-badge pop-badge-study">study pop</span></span>
    </div>`;
  ageGroups.forEach((ag, i) => {
    if (hiddenRows.has(i)) return;
    html += `
      <div class="ag-row" style="grid-template-columns:70px 1fr 1fr 1fr">
        <input class="readonly" type="text" value="${escHtml(ag)}" readonly />
        <input type="number" min="0" step="0.01" value="${stdPop[i]?.rate ?? 0}"
               onchange="stdPop[${i}].rate=+this.value" class="input-std"/>
        <input type="number" min="0" value="${stdPop[i]?.pop ?? 0}"
               onchange="stdPop[${i}].pop=+this.value" class="input-std"/>
        <input type="number" min="0" value="${studyPop[i]?.pop ?? 0}"
               onchange="studyPop[${i}]={pop:+this.value}" class="input-study"/>
      </div>`;
  });
  html += `
    <div class="obs-block">
      <div class="section-label">Observed events in study population (total)</div>
      <input type="number" id="indirect-obs-val" class="obs-input"
             min="0" step="1" value="${observedEvents}"
             oninput="observedEvents=+this.value" />
    </div>`;
  el.innerHTML = html;
}

/* ============================================================
   Compute
   ============================================================ */
function compute() {
  clearError();
  const activeGroups = ageGroups.filter((_, i) => !hiddenRows.has(i));
  const n = activeGroups.length;
  if (n < 2)                              return showError('Please enable at least 2 age groups before computing.');
  if (activeGroups.some(ag => !ag.trim())) return showError('Please label all visible age groups before computing.');
  if (method === 'direct') computeDirect();
  else                      computeIndirect();
}

const f2 = x => (x == null || !isFinite(x)) ? '—' : x.toFixed(2);
const f3 = x => (x == null || !isFinite(x)) ? '—' : x.toFixed(3);

/* ── Direct ── */
function computeDirect() {
  const activeIndices = ageGroups.map((_, i) => i).filter(i => !hiddenRows.has(i));
  const activeRows = activeIndices.map(i => ({
    ag:      ageGroups[i],
    pop:     +stdPop[i]?.pop  || 0,     // standard N
    rate:    +stdPop[i]?.rate || 0,     // study rate per rateBase
    studyN:  +studyPop[i]?.pop || 0,    // study N (optional)
  }));

  const stdTotalPop = activeRows.reduce((s, r) => s + r.pop, 0);
  if (stdTotalPop <= 0)
    return showError('Standard population totals to zero. Please check your entries.');

  const rows = activeRows.map(r => {
    const weight   = r.pop / stdTotalPop;
    const expected = (r.rate / rateBase) * r.pop;           // events expected in the standard pop
    const events   = r.studyN > 0 ? (r.rate / rateBase) * r.studyN : null;  // implied study events
    return { ...r, weight, expected, events };
  });

  const stdRate       = rows.reduce((s, r) => s + r.weight * r.rate, 0);   // per rateBase
  const totalExpected = rows.reduce((s, r) => s + r.expected, 0);

  // Crude rate and CI need the study population in every visible age group
  const haveStudy = rows.every(r => r.studyN > 0);
  const someStudy = rows.some(r => r.studyN > 0);
  if (someStudy && !haveStudy)
    return showError('Enter the study population size for every visible age group, or leave the whole column blank.');

  let crudeRate = null, ciLow = null, ciHigh = null, studyTotal = null, studyEvents = null;
  if (haveStudy) {
    studyTotal  = rows.reduce((s, r) => s + r.studyN, 0);
    studyEvents = rows.reduce((s, r) => s + r.events, 0);
    crudeRate   = (studyEvents / studyTotal) * rateBase;
    const [lo, hi] = fayFeuerCI(rows.map(r => r.events), rows.map(r => r.studyN), rows.map(r => r.weight));
    ciLow = lo * rateBase; ciHigh = hi * rateBase;
  }

  const rateColName = studyRateLabel || 'Rate';
  const formulaSteps = buildDirectFormula(rows, stdTotalPop, stdRate, rateColName,
    { haveStudy, crudeRate, studyTotal, studyEvents, ciLow, ciHigh });

  const tableHead = `<tr>
    <th>Age group</th>
    <th class="th-std">Pop (N)<span class="th-badge th-badge-std">standard</span></th>
    <th class="th-std">Weight (wᵢ)<span class="th-badge th-badge-std">standard</span></th>
    <th class="th-study">${escHtml(rateColName)} ${perLabel()}<span class="th-badge th-badge-study">study pop</span></th>
    ${haveStudy ? `<th class="th-study">Pop (N)<span class="th-badge th-badge-study">study pop</span></th>
    <th class="th-study">Events<span class="th-badge th-badge-study">study pop</span></th>` : ''}
    <th>Expected events<span class="th-badge">in standard pop</span></th>
  </tr>`;

  const tableBody = rows.map(r => `
    <tr>
      <td>${escHtml(r.ag)}</td>
      <td class="num td-std">${r.pop.toLocaleString()}</td>
      <td class="num td-std">${(r.weight * 100).toFixed(1)}%</td>
      <td class="num td-study">${r.rate.toFixed(2)}</td>
      ${haveStudy ? `<td class="num td-study">${r.studyN.toLocaleString()}</td>
      <td class="num td-study">${r.events.toFixed(1)}</td>` : ''}
      <td class="num">${r.expected.toFixed(1)}</td>
    </tr>`).join('');

  let interpretation =
    `The directly age-standardized rate is <strong>${f2(stdRate)} ${perLabel()}</strong>` +
    (haveStudy ? ` (95% CI ${f2(ciLow)} – ${f2(ciHigh)}, Fay–Feuer gamma method)` : '') +
    `, using a standard population of N = ${stdTotalPop.toLocaleString()}. `;
  if (haveStudy) {
    const diff = stdRate - crudeRate;
    interpretation +=
      `The study population's crude rate is <strong>${f2(crudeRate)} ${perLabel()}</strong>. ` +
      (Math.abs(diff) < 0.005
        ? `The two are the same, so the study population's age structure matches the standard's.`
        : `The standardized rate is ${diff > 0 ? 'higher' : 'lower'} than the crude rate because the standard population has a ` +
          `${diff > 0 ? 'larger' : 'smaller'} share of people in the age groups with high rates than the study population does.`);
  } else {
    interpretation += `Enter the study population's size in each age group to also get its crude rate and a 95% CI.`;
  }
  interpretation +=
    `<br><br>To compare two populations, standardize each to the <em>same</em> standard population — the difference is then free of confounding by age.`;

  const metrics = [
    { label: 'Standardized rate', value: f2(stdRate), unit: perLabel(), color: 'neutral' },
  ];
  if (haveStudy) {
    metrics.push({ label: '95% CI (Fay–Feuer)', value: `${f2(ciLow)} – ${f2(ciHigh)}`, unit: perLabel(), color: 'neutral' });
    metrics.push({ label: 'Crude rate', value: f2(crudeRate), unit: `${perLabel()} · study pop`, color: 'study' });
  }
  metrics.push({ label: 'Standard pop (N)', value: stdTotalPop.toLocaleString(), unit: 'total · standard', color: 'std' });

  presentResults({
    title: 'Direct standardization results',
    metrics, tableHead, tableBody, formulaSteps, rateColName,
    interpretation, method: 'direct',
    rows, stdRate, stdTotalPop, totalExpected, crudeRate, ciLow, ciHigh, haveStudy, rateBase,
  });
}

/* ── Indirect ── */
function computeIndirect() {
  const obs = +observedEvents;
  if (!(obs >= 0) || !Number.isFinite(obs)) return showError('Observed events must be 0 or more.');

  const activeIndices = ageGroups.map((_, i) => i).filter(i => !hiddenRows.has(i));
  const rows = activeIndices.map(i => {
    const stdRate = +stdPop[i]?.rate || 0;
    const stdPopN = +stdPop[i]?.pop  || 0;
    const studyN  = +studyPop[i]?.pop || 0;
    return { ag: ageGroups[i], stdRate, stdPopN, studyN, exp: (stdRate / rateBase) * studyN };
  });
  const expected = rows.reduce((s, r) => s + r.exp, 0);
  if (expected <= 0)
    return showError('Expected events total to zero. Check standard rates and study population sizes.');

  const smr = obs / expected;
  const [ciLow, ciHigh] = byarCI(obs, expected);
  const [exLow, exHigh] = exactPoissonCI(obs, expected);

  // Crude rate of the standard population, weighted by the standard population sizes
  const stdN = rows.reduce((s, r) => s + r.stdPopN, 0);
  const stdCrudeRate = stdN > 0 ? rows.reduce((s, r) => s + r.stdRate * r.stdPopN, 0) / stdN : null;
  const indirectStdRate = stdCrudeRate != null ? smr * stdCrudeRate : null;

  const formulaSteps = buildIndirectFormula(rows, obs, expected, smr, stdCrudeRate, indirectStdRate,
    ciLow, ciHigh, exLow, exHigh, stdN);

  const rateColName = studyRateLabel || 'Rate';
  const tableHead = `<tr>
    <th>Age group</th>
    <th class="th-std">${escHtml(rateColName)} ${perLabel()}<span class="th-badge th-badge-std">standard</span></th>
    <th class="th-std">Pop (N)<span class="th-badge th-badge-std">standard</span></th>
    <th class="th-study">Pop (N)<span class="th-badge th-badge-study">study pop</span></th>
    <th>Expected events</th>
  </tr>`;

  const tableBody = rows.map(r => `
    <tr>
      <td>${escHtml(r.ag)}</td>
      <td class="num td-std">${r.stdRate.toFixed(2)}</td>
      <td class="num td-std">${r.stdPopN.toLocaleString()}</td>
      <td class="num td-study">${r.studyN.toLocaleString()}</td>
      <td class="num">${r.exp.toFixed(2)}</td>
    </tr>`).join('');

  const includesNull = ciLow <= 1 && ciHigh >= 1;
  const pct = Math.abs((smr - 1) * 100).toFixed(1);
  const dir = smr > 1 ? 'more' : 'fewer';
  let interpretation = (smr === 1)
    ? `SMR = <strong>1.000</strong>: the study population had exactly as many events as expected under the standard rates. `
    : `SMR = <strong>${f3(smr)}</strong>: the study population had <strong>${pct}% ${dir}</strong> events than expected if it had experienced the standard population's age-specific rates ` +
      `(observed = ${obs}, expected = ${expected.toFixed(1)}). `;
  interpretation +=
    `95% CI (Byar's approximation): ${f3(ciLow)} – ${f3(ciHigh)}; exact Poisson: ${f3(exLow)} – ${f3(exHigh)}. ` +
    (includesNull
      ? `The interval <strong>includes 1</strong>, so the data are compatible with no difference from the standard population.`
      : `The interval <strong>excludes 1</strong>, so the difference from the standard population is unlikely to be due to chance alone.`) +
    `<br><br>An SMR above 1 suggests excess risk in the study population; below 1, lower risk (in occupational cohorts, often the healthy-worker effect). ` +
    `SMRs from different study populations use different age weights, so compare them with care.`;

  const metrics = [
    { label: 'SMR', value: f3(smr), unit: 'Obs ÷ Exp', color: smr > 1 && !includesNull ? 'warn' : 'neutral' },
    { label: '95% CI (Byar)', value: `${f3(ciLow)} – ${f3(ciHigh)}`, unit: includesNull ? 'includes 1' : 'excludes 1', color: 'neutral' },
    { label: 'Observed / expected', value: `${obs} / ${expected.toFixed(1)}`, unit: 'events · study pop', color: 'study' },
    { label: 'Indirect std. rate', value: f2(indirectStdRate), unit: stdCrudeRate != null ? perLabel() : 'needs standard pop N', color: 'std' },
  ];

  presentResults({
    title: 'Indirect standardization results (SMR)',
    metrics, tableHead, tableBody, formulaSteps, rateColName,
    interpretation, method: 'indirect',
    rows, smr, obs, expected, indirectStdRate, stdCrudeRate, ciLow, ciHigh, exLow, exHigh, includesNull, rateBase,
  });
}

/* ============================================================
   Live formula builders
   ============================================================ */
function buildDirectFormula(rows, stdTotalPop, stdRate, rateLabel, extra) {
  const wTerms = rows.slice(0, 3).map(r =>
    `  w(${escHtml(r.ag)}) = ${r.pop.toLocaleString()} ÷ ${stdTotalPop.toLocaleString()} = <strong>${(r.weight*100).toFixed(1)}%</strong>`
  ).join('\n');
  const ellipsis = rows.length > 3 ? `\n  … (${rows.length} groups total)` : '';

  const wrTerms = rows.slice(0, 3).map(r =>
    `  ${(r.weight*100).toFixed(1)}% × ${r.rate.toFixed(2)} = <strong>${(r.weight*r.rate).toFixed(3)}</strong>`
  ).join('\n');

  const steps = [
    {
      step: 1,
      title: 'Compute weights (wᵢ) from the standard population',
      formula: 'wᵢ = (standard pop in group i) ÷ (total standard pop)',
      substitution: wTerms + ellipsis,
    },
    {
      step: 2,
      title: 'Multiply each weight by the study population\'s age-specific rate (rᵢ)',
      formula: `wᵢ × rᵢ  where rᵢ = ${escHtml(rateLabel)} ${perLabel()} in the study population`,
      substitution: wrTerms + ellipsis,
    },
    {
      step: 3,
      title: 'Sum all weighted rates → age-standardized rate (ASR)',
      formula: 'ASR = Σ (wᵢ × rᵢ)',
      substitution: `  = <strong>${f2(stdRate)} ${perLabel()}</strong>`,
    },
  ];
  if (extra.haveStudy) {
    steps.push({
      step: 4,
      title: 'Crude rate of the study population (for comparison)',
      formula: `Crude rate = (Σ events) ÷ (Σ study pop) × ${fmtBase()},  events in group i = rᵢ ÷ ${fmtBase()} × nᵢ`,
      substitution: `  = ${extra.studyEvents.toFixed(1)} ÷ ${extra.studyTotal.toLocaleString()} × ${fmtBase()} = <strong>${f2(extra.crudeRate)} ${perLabel()}</strong>`,
    });
    steps.push({
      step: 5,
      title: '95% confidence interval for the ASR (Fay & Feuer gamma method)',
      formula: 'Treats the ASR as a weighted sum of Poisson counts: var = Σ (wᵢ / nᵢ)² × dᵢ, then gamma quantiles',
      substitution: `  Lower: <strong>${f2(extra.ciLow)}</strong> · Upper: <strong>${f2(extra.ciHigh)}</strong>  ${perLabel()}`,
    });
  }
  return steps;
}

function buildIndirectFormula(rows, obs, expected, smr, stdCrudeRate, indirectStdRate, ciLow, ciHigh, exLow, exHigh, stdN) {
  const expTerms = rows.slice(0, 3).map(r =>
    `  (${r.stdRate.toFixed(2)} ÷ ${fmtBase()}) × ${r.studyN.toLocaleString()} = <strong>${r.exp.toFixed(2)}</strong>`
  ).join('\n');
  const ellipsis = rows.length > 3 ? `\n  … (${rows.length} groups total)` : '';

  const steps = [
    {
      step: 1,
      title: 'Compute expected events per age group',
      formula: `Expected events (group i) = (standard rate ÷ ${fmtBase()}) × study pop (N)`,
      substitution: expTerms + ellipsis,
    },
    {
      step: 2,
      title: 'Sum expected events across all groups',
      formula: 'E = Σ expected events',
      substitution: `  = <strong>${expected.toFixed(2)}</strong> expected events`,
    },
    {
      step: 3,
      title: 'Compute SMR',
      formula: 'SMR = Observed ÷ Expected',
      substitution: `  = ${obs} ÷ ${expected.toFixed(2)} = <strong>${f3(smr)}</strong>`,
    },
    {
      step: 4,
      title: '95% confidence interval for the SMR',
      formula: 'Byar: lower = O(1 − 1/(9O) − 1.96/(3√O))³ ÷ E,  upper = (O+1)(1 − 1/(9(O+1)) + 1.96/(3√(O+1)))³ ÷ E',
      substitution: `  Byar:  <strong>${f3(ciLow)} – ${f3(ciHigh)}</strong>\n  Exact Poisson (for comparison):  ${f3(exLow)} – ${f3(exHigh)}`,
    },
  ];
  steps.push({
    step: 5,
    title: 'Indirectly standardized rate',
    formula: 'Indirect std. rate = SMR × crude rate of the standard population,  crude rate = Σ(rateᵢ × Nᵢ) ÷ Σ Nᵢ',
    substitution: stdCrudeRate != null
      ? `  Standard crude rate = ${f2(stdCrudeRate)} ${perLabel()} (standard N = ${stdN.toLocaleString()})\n  = ${f3(smr)} × ${f2(stdCrudeRate)} = <strong>${f2(indirectStdRate)} ${perLabel()}</strong>`
      : `  Enter the standard population sizes to compute this.`,
  });
  return steps;
}

function presentResults(data) {
  lastResult = data;
  clearResults();
  document.getElementById('empty-state').style.display = 'none';

  const el = document.getElementById('results');
  el.style.display = 'block';

  const metrics = data.metrics.map(m => `
    <div class="metric-card metric-card-${m.color || 'neutral'}">
      <div class="metric-label">${m.label}</div>
      <div class="metric-value">${m.value}</div>
      <div class="metric-unit">${m.unit}</div>
    </div>`).join('');

  const formulaHTML = data.formulaSteps.map(s => `
    <div class="formula-step">
      <div class="formula-step-header">
        <span class="formula-step-num">Step ${s.step}</span>
        <span class="formula-step-title">${s.title}</span>
      </div>
      <div class="formula-eq">${s.formula}</div>
      <pre class="formula-sub">${s.substitution}</pre>
    </div>`).join('');

  const smrClass = (data.method === 'indirect' && data.smr > 1 && !data.includesNull) ? ' warn' : '';

  el.innerHTML = `
    <div class="result-section">
      <div class="result-title">${data.title}</div>

      <div class="metric-grid">${metrics}</div>

      <div class="formula-block">
        <div class="formula-block-label">Step-by-step computation</div>
        ${formulaHTML}
      </div>

      <div class="table-wrap">
        <table class="result-table">
          <thead>${data.tableHead}</thead>
          <tbody>${data.tableBody}</tbody>
        </table>
      </div>

      <div class="interpretation-box${smrClass}">${data.interpretation}</div>

      <div class="download-bar">
        <button class="dl-btn" onclick="downloadCSV()">⬇ CSV</button>
        <button class="dl-btn" onclick="downloadTXT()">⬇ TXT report</button>
        <button class="dl-btn" onclick="downloadHTML()">⬇ HTML report</button>
      </div>
    </div>`;
}

/* ============================================================
   Downloads
   ============================================================ */
function buildTXTReport() {
  if (!lastResult) return '';
  const d   = lastResult;
  const sep  = '='.repeat(60);
  const sep2 = '-'.repeat(40);
  let lines  = [sep, 'AGE STANDARDIZATION REPORT', sep, ''];

  lines.push('Method: ' + (d.method === 'direct'
    ? 'Direct standardization'
    : 'Indirect standardization (SMR)'));
  lines.push('');
  lines.push('KEY RESULTS');
  lines.push(sep2);
  d.metrics.forEach(m => lines.push(`  ${m.label}: ${m.value} ${m.unit}`));
  lines.push('');
  lines.push('COMPUTATION STEPS');
  lines.push(sep2);
  d.formulaSteps.forEach(s => {
    lines.push(`Step ${s.step}: ${s.title}`);
    lines.push(`  Formula: ${s.formula}`);
    lines.push(s.substitution.replace(/<[^>]+>/g,''));
    lines.push('');
  });
  lines.push('AGE-GROUP TABLE');
  lines.push(sep2);
  const per = `per ${(d.rateBase || 1000).toLocaleString('en-US')}`;
  if (d.method === 'direct') {
    const rc = `${d.rateColName || 'Rate'} ${per}`;
    lines.push(`Age group    | Std pop (N) | Weight  | ${rc} [study]` + (d.haveStudy ? ' | Study pop (N) | Events' : '') + ' | Expected (std pop)');
    d.rows.forEach(r => lines.push(
      `${pad(r.ag,12)} | ${pad(r.pop,11)} | ${pad((r.weight*100).toFixed(1)+'%',7)} | ${pad(r.rate.toFixed(2), rc.length + 8)}` +
      (d.haveStudy ? ` | ${pad(r.studyN,13)} | ${pad(r.events.toFixed(1),6)}` : '') + ` | ${r.expected.toFixed(1)}`
    ));
  } else {
    const rc = `${d.rateColName || 'Rate'} ${per}`;
    lines.push(`Age group    | ${rc} [standard] | Std pop (N) | Study pop (N) | Expected`);
    d.rows.forEach(r => lines.push(
      `${pad(r.ag,12)} | ${pad(r.stdRate.toFixed(2), rc.length + 11)} | ${pad(r.stdPopN,11)} | ${pad(r.studyN,13)} | ${r.exp.toFixed(2)}`
    ));
  }
  lines.push('');
  lines.push('INTERPRETATION');
  lines.push(sep2);
  lines.push(d.interpretation.replace(/<[^>]+>/g, ''));
  lines.push('');
  lines.push('Generated by Age Standardization Dashboard');
  lines.push('https://rajsubediresearch.github.io/age-standardization-dashboard');
  return lines.join('\n');
}

function downloadTXT() {
  const txt = buildTXTReport();
  triggerDownload('data:text/plain;charset=utf-8,' + encodeURIComponent(txt),
    'age_standardization_report.txt');
}

function downloadCSV() {
  if (!lastResult) return;
  const d = lastResult;
  const per = `per ${(d.rateBase || 1000).toLocaleString('en-US')}`;
  const rc = `${d.rateColName || 'Rate'} (${per})`;
  const f = (x, k = 3) => (x == null || !isFinite(x)) ? '' : x.toFixed(k);
  let rows = [];
  if (d.method === 'direct') {
    rows.push(['Age group', 'Std pop (N) [standard]', 'Weight (%) [standard]', rc + ' [study pop]']
      .concat(d.haveStudy ? ['Study pop (N) [study pop]', 'Events [study pop]'] : [])
      .concat(['Expected events [standard pop]']));
    d.rows.forEach(r => rows.push([r.ag, r.pop, (r.weight*100).toFixed(2), r.rate]
      .concat(d.haveStudy ? [r.studyN, r.events.toFixed(2)] : [])
      .concat([r.expected.toFixed(2)])));
    rows.push([]);
    rows.push([`Age-standardized rate (${per})`, f(d.stdRate)]);
    if (d.haveStudy) {
      rows.push([`95% CI lower, Fay-Feuer (${per})`, f(d.ciLow)]);
      rows.push([`95% CI upper, Fay-Feuer (${per})`, f(d.ciHigh)]);
      rows.push([`Crude rate, study pop (${per})`, f(d.crudeRate)]);
    }
    rows.push(['Standard population (N)', d.stdTotalPop]);
  } else {
    rows.push(['Age group', rc + ' [standard]', 'Std pop (N) [standard]', 'Pop N [study pop]', 'Expected events']);
    d.rows.forEach(r => rows.push([r.ag, r.stdRate, r.stdPopN, r.studyN, r.exp.toFixed(3)]));
    rows.push([]);
    rows.push(['Observed events', d.obs]);
    rows.push(['Expected events', f(d.expected)]);
    rows.push(['SMR', f(d.smr, 4)]);
    rows.push(['95% CI lower (Byar)', f(d.ciLow, 4)]);
    rows.push(['95% CI upper (Byar)', f(d.ciHigh, 4)]);
    rows.push(['95% CI lower (exact Poisson)', f(d.exLow, 4)]);
    rows.push(['95% CI upper (exact Poisson)', f(d.exHigh, 4)]);
    rows.push([`Standard population crude rate (${per})`, f(d.stdCrudeRate)]);
    rows.push([`Indirectly standardized rate (${per})`, f(d.indirectStdRate)]);
  }
  const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
  triggerDownload('data:text/csv;charset=utf-8,' + encodeURIComponent(csv),
    'age_standardization_results.csv');
}

function downloadHTML() {
  if (!lastResult) return;
  const d = lastResult;
  const stepsHTML = d.formulaSteps.map(s => `
    <div style="margin-bottom:14px;padding:10px 14px;background:#f8f8f5;border-left:3px solid #2563eb;border-radius:0 6px 6px 0">
      <div style="font-size:11px;font-weight:700;color:#2563eb;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:3px">Step ${s.step} — ${s.title}</div>
      <div style="font-size:13px;margin-bottom:6px;color:#333">${s.formula}</div>
      <pre style="font-size:12px;margin:0;font-family:'Fira Code',monospace;white-space:pre-wrap">${s.substitution.replace(/<[^>]+>/g,'')}</pre>
    </div>`).join('');

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<title>Age Standardization Report</title>
<style>
  body{font-family:system-ui,sans-serif;max-width:820px;margin:40px auto;padding:0 24px;color:#1a1917;background:#fff}
  h1{font-size:22px;font-weight:600;margin-bottom:4px}
  .sub{color:#666;font-size:13px;margin-bottom:24px}
  h2{font-size:15px;font-weight:600;margin:24px 0 10px;padding-bottom:6px;border-bottom:1px solid #e5e5e5}
  .metric-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:18px}
  @media(max-width:600px){.metric-grid{grid-template-columns:1fr 1fr}}
  .metric-card{background:#f9f9f6;border:1px solid #e5e3dc;border-radius:8px;padding:12px}
  .metric-label{font-size:10px;font-weight:600;color:#999;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:4px}
  .metric-value{font-size:22px;font-weight:600}
  .metric-unit{font-size:11px;color:#999;margin-top:2px}
  table{border-collapse:collapse;width:100%;font-size:12px;margin-bottom:16px}
  th{background:#f9f9f6;padding:7px 10px;text-align:left;font-size:10px;font-weight:600;color:#666;text-transform:uppercase;border-bottom:1px solid #e5e5e5}
  td{padding:7px 10px;border-bottom:1px solid #f0f0f0}
  .th-std{background:#eff6ff;color:#1d4ed8}
  .th-study{background:#fff7ed;color:#c2410c}
  .interp{background:#f0fdf4;border:1px solid #86efac;border-radius:8px;padding:12px 14px;font-size:13px;color:#166534;line-height:1.65}
  .interp.warn{background:#fffbeb;border-color:#fcd34d;color:#92400e}
  footer{margin-top:40px;font-size:11px;color:#aaa;border-top:1px solid #eee;padding-top:14px}
</style></head><body>
<h1>Age Standardization Report</h1>
<p class="sub">Method: ${d.method === 'direct' ? 'Direct standardization' : 'Indirect standardization (SMR)'}</p>
<h2>Key results</h2>
<div class="metric-grid">
  ${d.metrics.map(m => `<div class="metric-card"><div class="metric-label">${m.label}</div><div class="metric-value">${m.value}</div><div class="metric-unit">${m.unit}</div></div>`).join('')}
</div>
<h2>Step-by-step computation</h2>
${stepsHTML}
<h2>Age-group table</h2>
<table><thead>${d.tableHead}</thead><tbody>${d.tableBody}</tbody></table>
<h2>Interpretation</h2>
<div class="interp${(d.method==='indirect'&&d.smr>1&&!d.includesNull)?' warn':''}">${d.interpretation}</div>
<footer>Generated by Age Standardization Dashboard — open source, educational use only.<br>
https://rajsubediresearch.github.io/age-standardization-dashboard</footer>
</body></html>`;

  triggerDownload('data:text/html;charset=utf-8,' + encodeURIComponent(html),
    'age_standardization_report.html');
}

/* ============================================================
   Utilities
   ============================================================ */
function triggerDownload(dataUri, filename) {
  const a = document.createElement('a');
  a.href = dataUri; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
}
function showError(msg) {
  const el = document.getElementById('error-msg');
  el.textContent = msg; el.style.display = 'block';
}
function clearError() { document.getElementById('error-msg').style.display = 'none'; }
function clearResults() {
  const el = document.getElementById('results');
  el.innerHTML = ''; el.style.display = 'none';
  document.getElementById('empty-state').style.display = 'flex';
}
function escHtml(str) {
  return String(str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function pad(val, len) { return String(val).padEnd(len); }
