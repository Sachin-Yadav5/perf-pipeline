// Sends the Slack notification (same layout as the job summary). Without SLACK_WEBHOOK_URL it only prints the message (dry run).
const { SUMMARY_FILE, readJson } = require('./common');

const e = process.env;
const s = readJson(SUMMARY_FILE) || { status: 'run_error', message: 'The pipeline did not produce a summary; check the workflow logs.', apis: [] };

const icon = { passed: '✅', failed: '❌', config_error: '⚠️', run_error: '⚠️' }[s.status] || '⚠️';
const label = { passed: 'PASSED', failed: 'FAILED', config_error: 'CONFIG ERROR', run_error: 'RUN ERROR' }[s.status] || s.status;
const clean = (t) => String(t || '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));

const L = [`🚀 *API Performance Test Results* ${icon} *${label}*`, `<${e.PR_URL}|${e.REPO}#${e.PR_NUMBER}> ${clean(e.PR_TITLE)} (@${e.PR_AUTHOR})`, ''];
const testsLabel = { jmeter: 'JMeter', clinic: 'Clinic.js', both: 'JMeter + Clinic.js' }[s.tests];
if (testsLabel) L.push(`Tests run: ${testsLabel}`, '');
if (s.message) L.push(clean(s.message), '');

if (s.totals) {
  L.push(
    '*JMeter*',
    `• Total Requests: ${s.totals.requests}`,
    `• Avg Response Time: ${s.totals.avg} ms`,
    `• Failed Requests: ${s.totals.failed}`,
    `• Error Rate: ${s.totals.errorRate}%`,
    ''
  );
}
if (s.apis && s.apis.length) {
  const MAX_LINES = 10; // keep the Slack message short for many APIs: failed first, the rest as "+N more"
  const sorted = [...s.apis].sort((x, y) => Number(x.passed) - Number(y.passed));
  for (const a of sorted.slice(0, MAX_LINES)) {
    L.push(
      a.samples
        ? `${a.passed ? '✅' : '❌'} \`${a.name}\` avg ${a.avg}ms (≤${a.limits.avg}) · p95 ${a.p95}ms · err ${a.errorRate}% (≤${a.limits.errorRate}%)`
        : `❌ \`${a.name}\` no requests were sent`
    );
  }
  if (sorted.length > MAX_LINES) L.push(`_+${sorted.length - MAX_LINES} more APIs (details in the job summary)_`);
  L.push('');
}
if (s.clinic) {
  L.push(
    '*CPU Profiling*',
    `• Average CPU Usage: ${s.clinic.cpu.avg}%`,
    `• Peak CPU Usage: ${s.clinic.cpu.peak}%`,
    '',
    '*Memory Profiling*',
    `• Average Memory: ${s.clinic.memory.avg} MB`,
    `• Peak Memory: ${s.clinic.memory.peak} MB`,
    ''
  );
}

const links = [];
if (e.JMETER_ARTIFACT_URL) links.push(`<${e.JMETER_ARTIFACT_URL}|JMeter HTML Report>`);
if (e.CLINIC_ARTIFACT_URL) links.push(`<${e.CLINIC_ARTIFACT_URL}|Clinic.js Profiling Report>`);
links.push(`<${e.RUN_URL}|Workflow run>`);
L.push('📊 ' + links.join('  |  '));
const text = L.join('\n');

(async () => {
  if (!e.SLACK_WEBHOOK_URL) {
    console.log('SLACK_WEBHOOK_URL is not set, dry run:\n' + text);
    return;
  }
  const res = await fetch(e.SLACK_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) console.error(`Slack failed: ${res.status} ${await res.text()}`);
  else console.log('Slack notified');
})().catch((err) => console.error('Slack error:', err.message)); // a failed notification does not fail the job
