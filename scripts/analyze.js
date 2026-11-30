// Reads the JMeter results.jtl (CSV) as a stream, computes avg / p95 / error rate per API and compares them with the thresholds.
// Memory use does not depend on the number of requests: a stress-style test can produce millions of rows,
// so rows are never kept; every API keeps only counters and a histogram of response times (1 ms buckets).
const fs = require('fs');
const path = require('path');
const { OUT, CONFIG_FILE, SUMMARY_FILE, readJson, writeJson } = require('./common');
const { readClinicMetrics } = require('./clinic-metrics');

const HIST_MAX = 120000; // ms; slower responses go to the last bucket for p95 (the real maximum is tracked separately)

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

// Streaming CSV reader: calls onRow(columns) for every row, handles quoted fields, "" escapes and line breaks inside quotes.
async function readRows(file, onRow) {
  let row = [];
  let cur = '';
  let q = false;
  let pendingQuote = false; // a quote seen inside a quoted field: "" (escaped quote) or the end of the field
  for await (const chunk of fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 1 << 20 })) {
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i];
      if (pendingQuote) {
        pendingQuote = false;
        if (c === '"') { cur += '"'; continue; }
        q = false; // the quote closed the field; handle c as a normal character
      }
      if (q) {
        if (c === '"') pendingQuote = true;
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n') { row.push(cur); onRow(row); row = []; cur = ''; }
      else if (c !== '\r') cur += c;
    }
  }
  if (cur !== '' || row.length) { row.push(cur); onRow(row); }
}

function newStat() {
  return { n: 0, sum: 0, errors: 0, max: 0, tMin: Infinity, tMax: -Infinity, hist: new Uint32Array(HIST_MAX + 1) };
}

function percentile(stat, p) {
  const rank = Math.max(1, Math.ceil(p * stat.n));
  let seen = 0;
  for (let ms = 0; ms <= HIST_MAX; ms++) {
    seen += stat.hist[ms];
    if (seen >= rank) return ms === HIST_MAX ? stat.max : ms;
  }
  return stat.max;
}

function limits(a) {
  return { avg: a.max_avg_response_time, errorRate: a.max_error_rate };
}

async function main() {
  const cfg = readJson(CONFIG_FILE);
  const jtl = path.join(OUT, 'results.jtl');

  if (!fs.existsSync(jtl) || fs.statSync(jtl).size === 0) {
    writeJson(SUMMARY_FILE, {
      status: 'run_error',
      message: 'No load test results were produced. The app did not start or JMeter failed; check the workflow logs.',
      apis: [],
    });
    console.error('No JTL results');
    return;
  }

  const stats = new Map(cfg.apis.map((a) => [a.name, newStat()])); // only the configured APIs are counted
  let col = null;
  await readRows(jtl, (r) => {
    if (r.length < 2) return;
    if (!col) {
      col = Object.fromEntries(r.map((h, i) => [h, i]));
      return;
    }
    const s = stats.get(r[col.label]);
    if (!s) return;
    const ts = Number(r[col.timeStamp]);
    const elapsed = Number(r[col.elapsed]);
    if (!Number.isFinite(elapsed)) return;
    s.n++;
    s.sum += elapsed;
    if (r[col.success] !== 'true') s.errors++;
    if (elapsed > s.max) s.max = elapsed;
    if (ts < s.tMin) s.tMin = ts;
    if (ts + elapsed > s.tMax) s.tMax = ts + elapsed;
    s.hist[elapsed > HIST_MAX ? HIST_MAX : Math.max(0, Math.round(elapsed))]++;
  });

  const apis = cfg.apis.map((a) => {
    const s = stats.get(a.name);
    if (!s.n) {
      return { name: a.name, users: a.users, samples: 0, passed: false, reasons: ['No requests were sent'], limits: limits(a) };
    }
    const avg = s.sum / s.n;
    const errorRate = (s.errors / s.n) * 100;
    const span = (s.tMax - s.tMin) / 1000;
    const reasons = [];
    if (avg > a.max_avg_response_time) reasons.push(`avg ${round(avg, 0)}ms > ${a.max_avg_response_time}ms`);
    if (errorRate > a.max_error_rate) reasons.push(`errors ${round(errorRate, 2)}% > ${a.max_error_rate}%`);
    return {
      name: a.name,
      users: a.users,
      samples: s.n,
      avg: round(avg, 0),
      p95: percentile(s, 0.95),
      max: s.max,
      errorRate: round(errorRate, 2),
      rps: span > 0 ? round(s.n / span, 1) : null,
      limits: limits(a),
      passed: reasons.length === 0,
      reasons,
    };
  });

  // Overall JMeter totals (samples of the configured APIs only)
  let requests = 0;
  let sum = 0;
  let failed = 0;
  for (const s of stats.values()) {
    requests += s.n;
    sum += s.sum;
    failed += s.errors;
  }
  const totals = {
    requests,
    avg: requests ? round(sum / requests, 2) : 0,
    failed,
    errorRate: requests ? round((failed / requests) * 100, 2) : 0,
  };

  const tests = cfg.tests || 'both';
  const useJmeter = tests !== 'clinic'; // clinic only: the load only exercises the app, JMeter results are not judged
  const useClinic = tests !== 'jmeter';

  let status = apis.every((a) => a.passed) ? 'passed' : 'failed';
  let message;
  if (!useJmeter) {
    status = 'passed';
    message = 'Clinic.js only: response time and error limits were not checked.';
  }

  const clinic = useClinic ? await readClinicMetrics(path.join(OUT, 'clinic')) : null;
  if (useClinic && !clinic && !useJmeter) {
    status = 'run_error';
    message = 'Clinic.js produced no profile. The app may have stopped during the test; check the workflow logs.';
  }

  writeJson(SUMMARY_FILE, {
    status,
    tests,
    message,
    totals: useJmeter ? totals : undefined,
    clinic,
    apis: useJmeter ? apis : [],
  });
  console.log(`Analysis: ${status}`);
  if (useJmeter) console.log(` Totals: ${totals.requests} req, avg ${totals.avg}ms, failed ${totals.failed}`);
  if (clinic) console.log(` CPU avg/peak ${clinic.cpu.avg}/${clinic.cpu.peak}% | RSS avg/peak ${clinic.memory.avg}/${clinic.memory.peak} MB`);
  else if (useClinic) console.log(' Clinic metrics not found');
  (useJmeter ? apis : []).forEach((a) => console.log(` ${a.passed ? 'PASS' : 'FAIL'} ${a.name} avg=${a.avg}ms p95=${a.p95}ms err=${a.errorRate}% ${a.reasons.join('; ')}`));
}

main().catch((e) => {
  console.error('Analysis failed:', e.stack || e.message);
  writeJson(SUMMARY_FILE, { status: 'run_error', message: `Could not analyze the results: ${e.message}`, apis: [] });
});
