const $ = id => document.getElementById(id);
const STORE = 'fuelAnalysisData.v1';
const SOURCE_STORE = 'fuelAnalysisSources.v1';
const reportOnly = document.body.classList.contains('report-only');
let all = [];        // every stored flight record
let sources = [];    // uploaded reports represented by stored flights
let charts = {};
let storeMigrated = false;

// ---------- helpers ----------
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = v => { const n = parseFloat(String(v).replace(/,/g, '')); return isNaN(n) ? null : n; };
const pad = n => String(n).padStart(2, '0');
function toISO(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) { const d = new Date(v.getTime() + 12 * 3600e3); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  if (typeof v === 'number') { const d = new Date(Math.round((v - 25569) * 86400e3)); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]);
  m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/); if (m) return m[3] + '-' + pad(m[2]) + '-' + pad(m[1]);   // dd/mm/yyyy
  const d = new Date(s); return isNaN(d) ? null : d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}
const utc = iso => new Date(iso + 'T12:00:00Z');
const fmtDay = iso => utc(iso).toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'2-digit', timeZone:'UTC'});
const fmtMonth = month => utc(month + '-01').toLocaleDateString('en-GB', {month:'long', year:'numeric', timeZone:'UTC'});
function isoWeek(iso) {
  const d = utc(iso);
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d - yearStart) / 864e5 + 1) / 7);
}
function fmtWeekRange(iso) {
  const start = utc(iso), end = utc(weekEnd(iso));
  const startLabel = start.toLocaleDateString('en-US', {month:'long', day:'numeric', timeZone:'UTC'});
  const endLabel = end.toLocaleDateString('en-US', {month:'long', day:'numeric', timeZone:'UTC'});
  return startLabel + ' – ' + endLabel + ', ' + end.getUTCFullYear();
}
function weekStart(iso, startDow) {
  const d = utc(iso); const back = (d.getUTCDay() - startDow + 7) % 7;
  d.setUTCDate(d.getUTCDate() - back); return d.toISOString().slice(0, 10);
}
function weekEnd(iso) { const d = utc(iso); d.setUTCDate(d.getUTCDate() + 6); return d.toISOString().slice(0, 10); }
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
const pct = list => { const o = sum(list, r => r.ofp); return o ? sum(list, r => r.saves) / o * 100 : 0; };
const f1 = v => v.toFixed(1) + '%';
const kg = v => Math.round(v).toLocaleString();
const sgn = v => (v >= 0 ? '+' : '') + Math.round(v).toLocaleString();

function group(list, keyFn) {
  const m = new Map();
  list.forEach(r => { const k = keyFn(r); if (k == null || k === '') return; if (!m.has(k)) m.set(k, []); m.get(k).push(r); });
  return m;
}

function flightSnapshot(r) {
  return {
    date:r.date, dep:r.dep || '', arr:r.arr || '', ac:r.ac || '', flt:r.flt || '',
    from:r.from || '', to:r.to || '', capt:r.capt || '', captName:r.captName || '',
    fo:r.fo || '', foName:r.foName || '', ofp:r.ofp, act:r.act, saves:r.saves
  };
}

// ---------- load / store ----------
function loadStore() {
  const embedded = $('fuel-report-data');
  if (embedded) { all = JSON.parse(embedded.textContent); return; }
  try {
    const storedFlights = localStorage.getItem(STORE);
    if (storedFlights) {
      all = JSON.parse(storedFlights);
      if (!Array.isArray(all)) throw new Error('Stored flight data is not a list.');
    }
  } catch (e) { alert('Could not read stored flight data: ' + e.message); all = []; }
  try {
    const storedSources = localStorage.getItem(SOURCE_STORE);
    if (storedSources) {
      sources = JSON.parse(storedSources);
      if (!Array.isArray(sources)) throw new Error('Stored upload history is not a list.');
    }
  } catch (e) { alert('Could not read upload history; existing flights will be grouped as previously stored data. ' + e.message); sources = []; }
  const knownIds = new Set(sources.map(s => s.id));
  const hasUntrackedFlights = all.some(r => !Array.isArray(r.sources) || !r.sources.length || r.sources.some(id => !knownIds.has(id)));
  if (hasUntrackedFlights || (!sources.length && all.length)) {
    if (!knownIds.has('legacy')) sources.unshift({id:'legacy', name:'Previously stored flights (source unknown)', importedAt:null, legacy:true});
    const validIds = new Set(sources.map(s => s.id));
    all.forEach(r => {
      const currentIds = Array.isArray(r.sources) ? r.sources.filter(id => validIds.has(id)) : [];
      if (!currentIds.length || (Array.isArray(r.sources) && r.sources.some(id => !validIds.has(id)))) currentIds.push('legacy');
      r.sources = [...new Set(currentIds)];
      if (!r.sourceRows) r.sourceRows = r.sources.reduce((rows, id) => { rows[id] = flightSnapshot(r); return rows; }, {});
    });
    storeMigrated = true;
  }
  all.forEach(r => {
    r.sourceRows = r.sourceRows || {};
    (r.sources || []).forEach(id => {
      if (!r.sourceRows[id]) { r.sourceRows[id] = flightSnapshot(r); storeMigrated = true; }
    });
  });
}
function saveStore() {
  if (reportOnly) return;
  let previousFlights, previousSources, captured = false;
  try {
    previousFlights = localStorage.getItem(STORE);
    previousSources = localStorage.getItem(SOURCE_STORE);
    captured = true;
    localStorage.setItem(SOURCE_STORE, JSON.stringify(sources));
    localStorage.setItem(STORE, JSON.stringify(all));
    storeMigrated = false;
    return true;
  } catch (e) {
    if (captured) {
      try {
        if (previousSources === null) localStorage.removeItem(SOURCE_STORE); else localStorage.setItem(SOURCE_STORE, previousSources);
        if (previousFlights === null) localStorage.removeItem(STORE); else localStorage.setItem(STORE, previousFlights);
      } catch (restoreError) {
        alert('Could not save your data, and the previous stored data could not be fully restored: ' + restoreError.message);
        return false;
      }
    }
    alert('Browser storage is full or blocked. Your changes were not saved. Use "Download merged CSV" to keep a copy.');
    return false;
  }
}

const NO_DELAY = /^(|-+|n\/a|na|nil|none|null)$/i;
const cleanDelay = v => { const s = String(v == null ? '' : v).trim(); return NO_DELAY.test(s) ? '' : s; };
function delayLabel(s) { const m = s.match(/\bDC[-\s]?(\d{1,2})\b/i); return m ? 'DC-' + pad(m[1]) : s; }

function parseRows(json) {
  const out = []; let skipped = 0;
  json.forEach(r => {
    const g = k => { const key = Object.keys(r).find(x => x.trim().toLowerCase() === k); return key ? r[key] : null; };
    const date = toISO(g('report date')), ofp = num(g('ofp burn off')), act = num(g('actual burn off'));
    let saves = num(g('fuel saves')); if (saves == null && ofp != null && act != null) saves = ofp - act;
    if (!date || ofp == null || saves == null) { skipped++; return; }
    const gx = re => { const key = Object.keys(r).find(x => re.test(x)); return key ? cleanDelay(r[key]) : ''; };
    out.push({date, dep:gx(/delay.*dep|dep.*delay/i), arr:gx(/delay.*arr|arr.*delay/i), ac:String(g('a/c type') || '').trim(), flt:String(g('flight no') || '').trim(), from:String(g('from') || '').trim(), to:String(g('to') || '').trim(),
      capt:String(g('captain') || '').trim(), captName:String(g('captain name') || '').trim(), fo:String(g('fo') || '').trim(), foName:String(g('fo name') || '').trim(),
      ofp, act:act == null ? ofp - saves : act, saves});
  });
  return {out, skipped};
}

if (!reportOnly) {
$('file').addEventListener('change', async e => {
  const files = [...e.target.files]; if (!files.length) return;
  const previousAll = JSON.parse(JSON.stringify(all)), previousSources = sources.slice();
  let added = 0, dup = 0, skipped = 0, upd = 0;
  const idx = new Map(all.map(r => [keyOf(r), r]));
  for (const f of files) {
    try {
      const buf = await f.arrayBuffer();
      const wb = XLSX.read(buf, {type:'array', cellDates:true, raw:/\.csv$/i.test(f.name)});
      const json = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {defval:null, raw:/\.csv$/i.test(f.name)});
      const {out, skipped:s} = parseRows(json); skipped += s;
      if (!out.length) continue;
      const source = {id:'upload-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9), name:f.name, importedAt:new Date().toISOString()};
      sources.push(source);
      out.forEach(r => {
        const k = keyOf(r), old = idx.get(k);
        if (old) {
          dup++;
          old.sources = Array.isArray(old.sources) ? old.sources : [];
          if (!old.sources.includes(source.id)) old.sources.push(source.id);
          old.sourceRows = old.sourceRows || {};
          old.sourceRows[source.id] = flightSnapshot(r);
          if ((r.dep || r.arr) && (old.dep !== r.dep || old.arr !== r.arr)) { old.dep = r.dep; old.arr = r.arr; upd++; }
        } else {
          const record = {...r, sources:[source.id], sourceRows:{[source.id]:flightSnapshot(r)}};
          idx.set(k, record); all.push(record); added++;
        }
      });
    } catch (err) { alert('Could not read ' + f.name + ': ' + err.message); }
  }
  if (!saveStore()) { all = previousAll; sources = previousSources; e.target.value = ''; refresh(''); return; }
  e.target.value = '';
  refresh('Added ' + added + ' flights' + (dup ? ', ' + dup + ' already stored' : '') + (upd ? ' (delay reasons updated on ' + upd + ')' : '') + (skipped ? ', skipped ' + skipped + ' unreadable rows' : '') + '. ');
});
const keyOf = r => [r.date, r.flt, r.from, r.to, r.capt, r.ac].join('|');

function renderUploadList() {
  const counts = new Map(sources.map(source => [source.id, 0]));
  all.forEach(r => (r.sources || []).forEach(id => counts.set(id, (counts.get(id) || 0) + 1)));
  const ordered = sources.slice().sort((a, b) => (b.importedAt || '').localeCompare(a.importedAt || ''));
  $('uploadList').innerHTML = ordered.map(source => {
    const when = source.importedAt ? new Date(source.importedAt).toLocaleString() : 'Original upload date unavailable';
    const note = source.legacy ? 'Older records; original file is unknown' : when;
    return `<label class="upload-item"><input type="checkbox" class="upload-select" value="${esc(source.id)}"><span><strong>${esc(source.name)}</strong><small>${(counts.get(source.id) || 0).toLocaleString()} flights · ${esc(note)}</small></span></label>`;
  }).join('');
  $('uploadListEmpty').classList.toggle('hidden', ordered.length > 0);
  $('selectAllUploads').checked = false;
  updateUploadSelection();
}

function updateUploadSelection() {
  const boxes = [...document.querySelectorAll('.upload-select')];
  const selected = boxes.filter(box => box.checked).length;
  $('selectedUploadCount').textContent = selected + ' selected';
  $('deleteUploads').disabled = selected === 0;
  $('selectAllUploads').checked = boxes.length > 0 && selected === boxes.length;
  $('selectAllUploads').indeterminate = selected > 0 && selected < boxes.length;
}

function deleteSelectedUploads() {
  const selected = new Set([...document.querySelectorAll('.upload-select:checked')].map(box => box.value));
  if (!selected.size) return;
  const count = selected.size;
  if (!confirm(`Delete ${count} selected report${count === 1 ? '' : 's'}? Flights only found in those reports will be removed. Flights also found in other reports will be kept. This cannot be undone.`)) return;
  const previousAll = JSON.parse(JSON.stringify(all)), previousSources = sources.slice();
  const sourceById = new Map(sources.map(source => [source.id, source]));
  sources = sources.filter(source => !selected.has(source.id));
  all = all.flatMap(record => {
    const remaining = (record.sources || []).filter(id => !selected.has(id));
    if (!remaining.length) return [];
    record.sources = remaining;
    selected.forEach(id => { if (record.sourceRows) delete record.sourceRows[id]; });
    const chronological = remaining.slice().sort((a, b) => {
      const left = sourceById.get(a), right = sourceById.get(b);
      return (left && left.importedAt || '').localeCompare(right && right.importedAt || '');
    });
    const baseId = chronological[0];
    const base = record.sourceRows && record.sourceRows[baseId];
    if (base) Object.assign(record, base);
    const latestWithDelay = chronological.slice().reverse().find(id => {
      const row = record.sourceRows && record.sourceRows[id];
      return row && (row.dep || row.arr);
    });
    const delayedRow = latestWithDelay && record.sourceRows[latestWithDelay];
    if (delayedRow) { record.dep = delayedRow.dep || ''; record.arr = delayedRow.arr || ''; }
    record.sources = remaining;
    return [record];
  });
  if (!saveStore()) { all = previousAll; sources = previousSources; renderUploadList(); return; }
  $('uploadManager').close();
  refresh('Removed ' + count + ' report' + (count === 1 ? '' : 's') + '. ');
}

$('manageUploads').addEventListener('click', () => { renderUploadList(); $('uploadManager').showModal(); });
$('closeUploadManager').addEventListener('click', () => $('uploadManager').close());
$('uploadList').addEventListener('change', updateUploadSelection);
$('selectAllUploads').addEventListener('change', e => {
  document.querySelectorAll('.upload-select').forEach(box => { box.checked = e.target.checked; });
  updateUploadSelection();
});
$('deleteUploads').addEventListener('click', deleteSelectedUploads);

$('clear').addEventListener('click', () => {
  if (!confirm('Remove all stored flight data from this browser?')) return;
  const previousAll = all, previousSources = sources;
  all = []; sources = [];
  if (!saveStore()) { all = previousAll; sources = previousSources; }
  refresh('');
});
$('export').addEventListener('click', () => {
  if (!all.length) return;
  const head = ['Report Date','A/C Type','Flight No','From','To','Captain','Captain Name','FO','FO Name','OFP Burn Off','Actual Burn Off','Fuel Saves','Delay Reason (Dep)','Delay Reason (Arr)'];
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  const lines = [head.join(',')].concat(all.slice().sort((a, b) => a.date.localeCompare(b.date)).map(r =>
    [r.date, r.ac, r.flt, r.from, r.to, r.capt, r.captName, r.fo, r.foName, r.ofp, r.act, r.saves, r.dep || '', r.arr || ''].map(q).join(',')));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lines.join('\n')], {type:'text/csv'}));
  a.download = 'fuel-data-merged.csv'; a.click();
});

$('downloadHtml').addEventListener('click', async () => {
  const button = $('downloadHtml');
  button.disabled = true;
  button.textContent = 'Preparing report...';
  try {
    const fetchText = async url => {
      const response = await fetch(url);
      if (!response.ok) throw new Error('Could not load ' + url + ' (HTTP ' + response.status + ').');
      return response.text();
    };
    const [css, chartSource, appSource] = await Promise.all([
      fetchText(new URL('style.css', location.href)),
      fetchText('https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js'),
      fetchText(new URL('app.js', location.href))
    ]);
    const copy = document.documentElement.cloneNode(true);
    const copyHead = copy.querySelector('head');
    const copyBody = copy.querySelector('body');
    copyBody.classList.add('report-only');
    copy.querySelector('.upload-card').remove();
    copy.querySelector('#uploadManager').remove();
    copy.querySelector('.topbar-note').textContent = 'VIEW-ONLY REPORT · ' + new Date().toLocaleDateString('en-GB');
    copy.querySelector('.metric-note').textContent += ' This shared file is a read-only dashboard with embedded flight data.';
    copy.querySelectorAll('.download-html, .print-button').forEach(el => el.remove());
    copy.querySelectorAll('link[rel="stylesheet"], script').forEach(el => el.remove());

    const style = document.createElement('style');
    style.textContent = css + '\nbody.report-only .table-wrap, body.report-only .scroll { max-height: none; overflow: visible; }';
    copyHead.append(style);

    const reportFlights = all.map(({sources, sourceRows, ...record}) => record);
    const data = document.createElement('script');
    data.type = 'application/json';
    data.id = 'fuel-report-data';
    data.textContent = JSON.stringify(reportFlights).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
    copyBody.append(data);

    const chart = document.createElement('script');
    chart.textContent = chartSource;
    copyHead.append(chart);

    const app = document.createElement('script');
    app.textContent = appSource;
    copyBody.append(app);

    const html = '<!DOCTYPE html>\n' + copy.outerHTML;
    const url = URL.createObjectURL(new Blob([html], {type:'text/html'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'fuel-dashboard-' + ($('month').value || 'report') + '.html';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    alert('Could not create the view-only HTML report: ' + error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Download view-only HTML';
  }
});
}

// ---------- refresh ----------
function refresh(msg) {
  if (!all.length) {
    if ($('status')) $('status').textContent = 'No data loaded yet.';
    $('report').classList.add('hidden'); return;
  }
  const dates = all.map(r => r.date).sort();
  if ($('status')) $('status').textContent = (msg || '') + 'Stored: ' + all.length.toLocaleString() + ' flights, ' + fmtDay(dates[0]) + ' to ' + fmtDay(dates[dates.length - 1]) + '.';
  const prevAc = $('ac').value, prevMonth = $('month').value;
  const acs = [...new Set(all.map(r => r.ac))].sort();
  $('ac').innerHTML = acs.map(a => `<option>${esc(a)}</option>`).join('') + (acs.length > 1 ? '<option value="*">All aircraft</option>' : '');
  if (prevAc && [...$('ac').options].some(o => o.value === prevAc)) $('ac').value = prevAc;
  $('report').classList.remove('hidden');
  render(prevMonth);
}
['ac','month','minFlights'].forEach(id => $(id).addEventListener('input', () => render($('month').value)));
window.addEventListener('resize', fitWeeklyTable);
window.addEventListener('beforeprint', () => {
  Object.values(charts).forEach(chart => chart.resize());
  document.querySelectorAll('.scroll, .table-wrap').forEach(el => { el.dataset.screenMaxHeight = el.style.maxHeight; el.style.maxHeight = 'none'; });
});
window.addEventListener('afterprint', () => {
  Object.values(charts).forEach(chart => chart.resize());
  document.querySelectorAll('.scroll, .table-wrap').forEach(el => { el.style.maxHeight = el.dataset.screenMaxHeight || ''; delete el.dataset.screenMaxHeight; });
});

function draw(id, type, labels, values, opts = {}) {
  if (charts[id]) charts[id].destroy();
  const horiz = opts.horizontal;
  const colors = opts.colors || values.map(v => v < 0 ? '#c55147' : '#c65d16');
  const datasets = [{
    label: opts.trendline ? (opts.seriesLabel || 'Fuel savings') : undefined,
    data: values,
    borderColor: type === 'line' ? '#a64913' : colors,
    backgroundColor: type === 'line' ? 'rgba(198, 93, 22, .13)' : colors,
    borderWidth: type === 'line' ? 2.5 : 0,
    borderRadius: type === 'bar' ? (opts.trendline ? 8 : 5) : 0,
    borderSkipped: false,
    fill: type === 'line',
    tension: .35,
    pointRadius: type === 'line' ? 3 : 0,
    pointHoverRadius: 5,
    pointBackgroundColor: '#ffffff',
    pointBorderColor: '#a64913',
    pointBorderWidth: 2,
    maxBarThickness: opts.trendline ? 46 : horiz ? 22 : 34
  }];
  if (opts.trendline && values.length > 1) {
    const meanX = (values.length - 1) / 2;
    const meanY = values.reduce((total, value) => total + value, 0) / values.length;
    const variance = values.reduce((total, _, i) => total + Math.pow(i - meanX, 2), 0);
    const slope = variance ? values.reduce((total, value, i) => total + (i - meanX) * (value - meanY), 0) / variance : 0;
    const trend = values.map((_, i) => meanY + slope * (i - meanX));
    datasets.push({
      type: 'line',
      label: 'Linear trend',
      data: trend,
      borderColor: '#7f3b13',
      backgroundColor: '#7f3b13',
      borderWidth: 2.5,
      borderDash: [7, 5],
      pointStyle: 'circle',
      pointRadius: 0,
      pointHoverRadius: 4,
      pointBackgroundColor: '#7f3b13',
      pointBorderColor: '#ffffff',
      pointBorderWidth: 1,
      fill: false,
      tension: 0,
      order: 0
    });
  }
  charts[id] = new Chart($(id), {
    type,
    data: {labels, datasets},
    options: {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: horiz ? 'y' : 'x',
      layout: {padding: {top: 2, right: 8, bottom: 0, left: 2}},
      plugins: {
        legend: {
          display: !!opts.trendline && values.length > 1,
          position: 'top',
          align: 'end',
          labels: {color:'#79685f', usePointStyle:true, pointStyle:'circle', boxWidth:8, boxHeight:8, padding:12, font:{size:10}}
        },
        tooltip: {
          backgroundColor: '#492713',
          titleColor: '#ffffff',
          bodyColor: '#ffead7',
          padding: 11,
          cornerRadius: 8,
          displayColors: false,
          callbacks: {
            label: c => {
              const value = c.parsed[horiz ? 'x' : 'y'];
              if (opts.count) return Math.round(value).toLocaleString() + (value === 1 ? ' flight' : ' flights');
              return (c.dataset.label === 'Linear trend' ? 'Linear trend: ' : 'Fuel saved: ') + value.toFixed(1) + '%';
            }
          }
        }
      },
      scales: {
        x: {
          reverse: false,
          grid: {display: horiz, color: '#f2e7dc', drawBorder: false},
          border: {display: false},
          ticks: {
            color: '#79685f',
            precision: opts.count ? 0 : undefined,
            font: {size: 10},
            callback: function(value) {
              if (!horiz) return this.getLabelForValue(value);
              return opts.count ? value : value + '%';
            }
          }
        },
        y: {
          reverse: horiz,
          grid: {display: !horiz, color: '#f2e7dc', drawBorder: false},
          border: {display: false},
          ticks: {
            color: '#79685f',
            precision: opts.count && !horiz ? 0 : undefined,
            font: {size: 10},
            callback: function(value) {
              if (horiz) return this.getLabelForValue(value);
              return opts.count ? value : value + '%';
            }
          }
        }
      }
    }
  });
}

function rankTable(map, nameFn, min) {
  const rows = [...map.entries()].map(([id, l]) => ({id, name:nameFn(l[0]) || id, p:pct(l), n:l.length, s:sum(l, r => r.saves), avg:sum(l, r => r.saves) / l.length})).filter(r => r.n >= min).sort((a, b) => b.p - a.p);
  return rows;
}

function drawYearBreakdown(year, flights) {
  const saved = sum(flights, r => r.saves), planned = sum(flights, r => r.ofp);
  const actual = sum(flights, r => r.act);
  const hasSavings = saved >= 0;
  const values = hasSavings ? [actual, saved] : [planned, -saved];
  const labels = hasSavings ? ['Actual fuel burn', 'Fuel saved'] : ['Planned fuel burn', 'Fuel over plan'];
  const colors = hasSavings ? ['#c65d16', '#f2a541'] : ['#c65d16', '#ad481d'];
  const total = values.reduce((a, b) => a + b, 0);
  if (charts.chYear) charts.chYear.destroy();
  $('yearChartCaption').textContent = year + (saved >= 0 ? ' · ' + f1(pct(flights)) + ' saved' : ' · ' + f1(Math.abs(pct(flights))) + ' over plan');
  charts.chYear = new Chart($('chYear'), {
    type: 'doughnut',
    data: {labels, datasets: [{data:values, backgroundColor:colors, borderColor:'#ffffff', borderWidth:4, hoverOffset:8}]},
    options: {
      responsive:true,
      maintainAspectRatio:false,
      cutout:'66%',
      layout:{padding:4},
      plugins:{
        legend:{position:'bottom', labels:{color:'#79685f', usePointStyle:true, pointStyle:'circle', boxWidth:9, boxHeight:9, padding:16, font:{size:10}}},
        tooltip:{
          backgroundColor:'#492713', titleColor:'#ffffff', bodyColor:'#ffead7', padding:11, cornerRadius:8,
          callbacks:{label:c => c.label + ': ' + kg(c.parsed) + ' kg (' + (total ? (c.parsed / total * 100).toFixed(1) : '0.0') + '%)'}
        }
      }
    },
    plugins:[{
      id:'year-center-label',
      afterDraw(chart) {
        const area = chart.chartArea;
        if (!area) return;
        const ctx = chart.ctx, x = (area.left + area.right) / 2, y = (area.top + area.bottom) / 2;
        ctx.save();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#2b211b';
        ctx.font = '700 17px Segoe UI, Arial, sans-serif';
        ctx.fillText(year, x, y);
        ctx.fillStyle = '#79685f';
        ctx.font = '9px Segoe UI, Arial, sans-serif';
        ctx.fillText('REPORTING YEAR', x, y + 15);
        ctx.restore();
      }
    }]
  });
}

function drawQuarterBurn(quarters) {
  if (charts.chQuarter) charts.chQuarter.destroy();
  charts.chQuarter = new Chart($('chQuarter'), {
    type:'bar',
    data:{
      labels:quarters.map(([period]) => period.replace(/^(\d{4})-Q(\d)$/, 'Q$2 $1')),
      datasets:[
        {label:'Planned burn (OFP)', data:quarters.map(([, flights]) => sum(flights, r => r.ofp)), backgroundColor:'#c65d16', borderRadius:5, maxBarThickness:30},
        {label:'Actual burn', data:quarters.map(([, flights]) => sum(flights, r => r.act)), backgroundColor:'#f2a541', borderRadius:5, maxBarThickness:30}
      ]
    },
    options:{
      responsive:true,
      maintainAspectRatio:false,
      layout:{padding:{top:2, right:8, bottom:0, left:2}},
      plugins:{
        legend:{position:'top', align:'end', labels:{color:'#79685f', usePointStyle:true, pointStyle:'rectRounded', boxWidth:9, boxHeight:9, padding:12, font:{size:10}}},
        tooltip:{
          backgroundColor:'#492713', titleColor:'#ffffff', bodyColor:'#ffead7', padding:11, cornerRadius:8,
          callbacks:{label:c => c.dataset.label + ': ' + kg(c.parsed.y) + ' kg'}
        }
      },
      scales:{
        x:{grid:{display:false}, border:{display:false}, ticks:{color:'#79685f', font:{size:10}}},
        y:{
          beginAtZero:true,
          title:{display:true, text:'Fuel burn (kg)', color:'#79685f', font:{size:10}},
          grid:{color:'#f2e7dc', drawBorder:false},
          border:{display:false},
          ticks:{color:'#79685f', font:{size:10}, callback:value => Number(value).toLocaleString()}
        }
      }
    }
  });
}

function rankHtml(rows) {
  if (!rows.length) return '<p class="hint">No crew with enough flights. Lower "Min. flights per crew".</p>';
  return '<table><tr><th>#</th><th>Name</th><th class="n">Avg fuel saved (kg)</th><th class="n">% saved</th></tr>' +
    rows.map((r, i) => `<tr class="${i === 0 ? 'best' : ''}"><td>${i + 1}</td><td>${esc(r.name)}</td><td class="n">${kg(r.avg)}</td><td class="n">${f1(r.p)}</td></tr>`).join('') + '</table>';
}

function fitWeeklyTable() {
  const container = $('tblWeek'), table = container.querySelector('.weekly-table');
  if (!table) return;
  const visibleRows = [...table.rows].slice(0, 13);
  const rowsHeight = visibleRows.reduce((height, row) => height + row.getBoundingClientRect().height, 0);
  container.style.maxHeight = Math.ceil(rowsHeight + parseFloat(getComputedStyle(container).borderTopWidth || 0)) + 'px';
}

function render(wantMonth) {
  const acSel = $('ac').value, startDow = 1, min = Math.max(1, +$('minFlights').value || 1);
  const data = all.filter(r => acSel === '*' || r.ac === acSel);
  const months = [...new Set(data.map(r => r.date.slice(0, 7)))].sort();
  $('month').innerHTML = months.map(m => `<option value="${m}">${fmtMonth(m)}</option>`).join('');
  const month = months.includes(wantMonth) ? wantMonth : months[months.length - 1];
  $('month').value = month;
  $('printContext').textContent = (acSel === '*' ? 'All aircraft' : acSel || 'All aircraft') + ' · ' + fmtMonth(month) + ' · Generated ' + new Date().toLocaleDateString('en-GB');
  const mData = data.filter(r => r.date.slice(0, 7) === month);

  // KPIs
  const capts = rankTable(group(mData, r => r.capt), r => r.captName, min), fos = rankTable(group(mData, r => r.fo), r => r.foName, min);
  const over = mData.filter(r => r.saves < 0).length;
  const totalSaves = sum(mData, r => r.saves);
  $('kpis').innerHTML = [
    ['Planned fuel', kg(sum(mData, r => r.ofp)) + ' kg', 'Total OFP burn for selected flights'],
    ['Actual fuel burn', kg(sum(mData, r => r.act)) + ' kg', 'Fuel recorded as used'],
    ['Net fuel saved', kg(totalSaves) + ' kg', 'Planned minus actual burn', totalSaves >= 0 ? 'primary' : 'alert'],
    ['Fuel saved', f1(pct(mData)), 'Weighted by planned fuel burn', pct(mData) >= 0 ? 'primary' : 'alert'],
    ['Flights analyzed', mData.length.toLocaleString(), 'Flights in selected month'],
    ['Over flight plan', over + ' (' + (mData.length ? (over / mData.length * 100).toFixed(0) : 0) + '%)', 'Flights with negative fuel savings', over ? 'alert' : ''],
    ...(mData.some(r => r.dep) || mData.some(r => r.arr) ? [
      ['Delayed departures', mData.filter(r => r.dep).length + ' (' + (mData.length ? (mData.filter(r => r.dep).length / mData.length * 100).toFixed(0) : 0) + '%)', 'Flights with a departure delay code'],
      ['Delayed arrivals', mData.filter(r => r.arr).length + ' (' + (mData.length ? (mData.filter(r => r.arr).length / mData.length * 100).toFixed(0) : 0) + '%)', 'Flights with an arrival delay code']] : [])
  ].map(([a, b, detail, emphasis]) => `<article class="kpi ${emphasis ? 'kpi-' + emphasis : ''}"><small>${a}</small><b>${esc(b)}</b><em>${detail}</em></article>`).join('');

  // Best Captain / Best Co-pilot (separate cards)
  const bestCard = (title, r) => `<div class="bc"><small>${title} - ${fmtMonth(month)}</small>` + (r
    ? `<b>${esc(r.name)}</b><div>Avg fuel saved: <strong>${kg(r.avg)} kg</strong> per flight &nbsp;|&nbsp; <strong>${f1(r.p)}</strong> saved</div>`
    : '<b>-</b><div class="hint">No crew with enough flights</div>') + '</div>';
  $('bestCards').innerHTML = bestCard('BEST CAPTAIN', capts[0]) + bestCard('BEST CO-PILOT', fos[0]);

  // Delay summary
  const dsum = (list, field) => {
    const withD = list.filter(r => r[field]);
    const rows = [...group(withD, r => delayLabel(r[field])).entries()].map(([k, l]) => {
      const c = {}; l.forEach(r => c[r[field]] = (c[r[field]] || 0) + 1);
      return {k, n:l.length, avg:sum(l, r => r.saves) / l.length, ex:Object.entries(c).sort((a, b) => b[1] - a[1])[0][0]};
    }).sort((a, b) => b.n - a.n);
    return {total:withD.length, rows};
  };
  [['Dep', 'dep', 'Departure'], ['Arr', 'arr', 'Arrival']].forEach(([id, f, label]) => {
    const s = dsum(mData, f);
    if (!all.some(r => r.dep || r.arr)) {
      $('sum' + id).textContent = 'No delay data yet. Upload a report that has the columns "Delay Reason (Dep)" and "Delay Reason (Arr)".';
      $('tbl' + id).innerHTML = ''; if (charts['ch' + id]) { charts['ch' + id].destroy(); delete charts['ch' + id]; } return;
    }
    $('sum' + id).textContent = label + ' delays: ' + s.total + ' of ' + mData.length + ' flights (' + (mData.length ? (s.total / mData.length * 100).toFixed(1) : 0) + '%).';
    $('tbl' + id).innerHTML = s.rows.length ? '<table><tr><th>Code / reason</th><th>Detail (most common)</th><th class="n">Flights</th><th class="n">% of delays</th><th class="n">Avg fuel saved (kg)</th></tr>' +
      s.rows.map(r => `<tr><td>${esc(r.k)}</td><td>${r.ex !== r.k ? esc(r.ex) : ''}</td><td class="n">${r.n}</td><td class="n">${(r.n / s.total * 100).toFixed(0)}%</td><td class="n">${sgn(r.avg)}</td></tr>`).join('') + '</table>'
      : '<p class="hint">No ' + label.toLowerCase() + ' delays recorded this month.</p>';
    const t10 = s.rows.slice(0, 10);
    draw('ch' + id, 'bar', t10.map(r => r.k), t10.map(r => r.n), {count:true, horizontal:true});
  });

  // Weekly
  const allWk = [...group(data, r => weekStart(r.date, startDow)).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const weekOffset = Math.max(0, allWk.length - 10);
  const chartWk = allWk.slice(weekOffset);
  const chartWp = chartWk.map(([, l]) => pct(l));
  const allWp = allWk.map(([, l]) => pct(l));
  const best = Math.max(...allWp), worst = Math.min(...allWp);
  $('tblWeek').innerHTML = '<table class="weekly-table"><tr><th>Week</th><th>Date range</th><th class="n">% saved</th><th class="n">vs prev.</th><th class="n">Total OFP (kg)</th><th class="n">Actual burn (kg)</th><th class="n">Fuel saved (kg)</th><th class="n">Flights</th></tr>' +
    allWk.map(([k, l], i) => {
      const previousStart = utc(k);
      previousStart.setUTCDate(previousStart.getUTCDate() - 7);
      const previousWeek = allWk[i - 1];
      const d = previousWeek && previousWeek[0] === previousStart.toISOString().slice(0, 10) ? allWp[i] - allWp[i - 1] : null;
      const dh = d == null ? '-' : `<span class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '▲ +' : '▼ '}${d.toFixed(1)}%</span>`;
      return `<tr class="${allWp.length > 1 && allWp[i] === best ? 'best' : ''}"><td>Week ${isoWeek(k)}</td><td>${fmtWeekRange(k)}</td><td class="n">${f1(allWp[i])}${allWp.length > 1 && allWp[i] === worst ? ' ⚠' : ''}</td><td class="n">${dh}</td><td class="n">${kg(sum(l, r => r.ofp))}</td><td class="n">${kg(sum(l, r => r.act))}</td><td class="n">${kg(sum(l, r => r.saves))}</td><td class="n">${l.length}</td></tr>`;
    }).join('') + '</table>';
  fitWeeklyTable();
  draw('chWeek', 'line', chartWk.map(([k]) => 'Week ' + isoWeek(k)), chartWp);

  // Monthly
  const mo = [...group(data, r => r.date.slice(0, 7)).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  $('tblMonth').innerHTML = '<table><tr><th>Month</th><th class="n">% saved</th><th class="n">Total OFP (kg)</th><th class="n">Actual burn (kg)</th><th class="n">Fuel saved (kg)</th><th class="n">Flights</th></tr>' +
    mo.map(([k, l]) => `<tr><td>${fmtMonth(k)}</td><td class="n">${f1(pct(l))}</td><td class="n">${kg(sum(l, r => r.ofp))}</td><td class="n">${kg(sum(l, r => r.act))}</td><td class="n">${kg(sum(l, r => r.saves))}</td><td class="n">${l.length}</td></tr>`).join('') + '</table>';
  draw('chMonth', 'bar', mo.map(m => fmtMonth(m[0])), mo.map(m => pct(m[1])), {trendline:true, seriesLabel:'Monthly savings'});

  const quarters = [...group(data, r => {
    const monthNumber = Number(r.date.slice(5, 7));
    return r.date.slice(0, 4) + '-Q' + Math.ceil(monthNumber / 3);
  }).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const years = [...group(data, r => r.date.slice(0, 4)).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const renderFuelPeriod = (tableId, entries, periodLabel) => {
    $(tableId).innerHTML = '<table><tr><th>' + periodLabel + '</th><th class="n">% saved</th><th class="n">Total OFP (kg)</th><th class="n">Actual burn (kg)</th><th class="n">Fuel saved (kg)</th><th class="n">Flights</th></tr>' +
      entries.map(([period, flights]) => {
        const label = periodLabel === 'Quarter' ? period.replace(/^(\d{4})-Q(\d)$/, 'Q$2 $1') : period;
        return `<tr><td>${label}</td><td class="n">${f1(pct(flights))}</td><td class="n">${kg(sum(flights, r => r.ofp))}</td><td class="n">${kg(sum(flights, r => r.act))}</td><td class="n">${kg(sum(flights, r => r.saves))}</td><td class="n">${flights.length}</td></tr>`;
      }).join('') + '</table>';
  };
  renderFuelPeriod('tblQuarter', quarters, 'Quarter');
  renderFuelPeriod('tblYear', years, 'Year');
  drawQuarterBurn(quarters);
  const latestYear = years[years.length - 1];
  drawYearBreakdown(latestYear[0], latestYear[1]);

  // Rankings
  $('tblCapt').innerHTML = rankHtml(capts); $('tblFo').innerHTML = rankHtml(fos);
  const top = rows => rows.slice(0, 10);
  draw('chCapt', 'bar', top(capts).map(r => r.name), top(capts).map(r => r.p), {horizontal:true});
  draw('chFo', 'bar', top(fos).map(r => r.name), top(fos).map(r => r.p), {horizontal:true});

  // Best per month
  $('tblBest').innerHTML = '<table><tr><th>Month</th><th>Best Captain</th><th class="n">Avg fuel saved (kg)</th><th class="n">% saved</th><th>Best Co-pilot</th><th class="n">Avg fuel saved (kg)</th><th class="n">% saved</th></tr>' +
    months.map(m => {
      const l = data.filter(r => r.date.slice(0, 7) === m);
      const c = rankTable(group(l, r => r.capt), r => r.captName, min)[0], p = rankTable(group(l, r => r.fo), r => r.foName, min)[0];
      return `<tr><td>${fmtMonth(m)}</td><td>${c ? esc(c.name) : '-'}</td><td class="n">${c ? kg(c.avg) : '-'}</td><td class="n">${c ? f1(c.p) : '-'}</td><td>${p ? esc(p.name) : '-'}</td><td class="n">${p ? kg(p.avg) : '-'}</td><td class="n">${p ? f1(p.p) : '-'}</td></tr>`;
    }).join('') + '</table>';

  // Worst flights
  const worstFl = mData.filter(r => r.saves < 0).sort((a, b) => a.saves - b.saves).slice(0, 15);
  $('tblOver').innerHTML = worstFl.length ? '<table><tr><th>Date</th><th>Flight</th><th>Route</th><th>Captain</th><th>FO</th><th class="n">OFP</th><th class="n">Actual</th><th class="n">Over (kg)</th><th>Delay reason (Dep)</th><th>Delay reason (Arr)</th></tr>' +
    worstFl.map(r => `<tr><td>${fmtDay(r.date)}</td><td>${esc(r.flt)}</td><td>${esc(r.from)}-${esc(r.to)}</td><td>${esc(r.captName)}</td><td>${esc(r.foName)}</td><td class="n">${r.ofp}</td><td class="n">${r.act}</td><td class="n down">${sgn(r.saves)}</td><td>${esc(r.dep) || '-'}</td><td>${esc(r.arr) || '-'}</td></tr>`).join('') + '</table>'
    : '<p class="hint">No flights burned more than the flight plan this month.</p>';
}

loadStore();
if (storeMigrated) saveStore();
refresh('');
