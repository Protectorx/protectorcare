const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  await page.route('**fonts.googleapis.com**', r => r.fulfill({ body: '', contentType: 'text/css' }));
  await page.route('**fonts.gstatic.com**', r => r.fulfill({ body: '' }));
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto('file://'+__dirname+'/ops-inbox.html');
  const results = [];
  const ok = (name, cond) => results.push((cond ? 'PASS' : 'FAIL') + '  ' + name);

  /* independent recompute of the policy preview:
     dist: 140@0, 8@5, 4@10, 8@15, 8@20, 4@30 (+4 geofence fails) of 176 */
  const dist = [[0,140],[5,8],[10,4],[15,8],[20,8],[30,4]], TOTAL = 176;
  const stp = tol => dist.filter(([d]) => d <= tol).reduce((a,[,n]) => a+n, 0);

  // initial state
  ok('8 items render', (await page.$$eval('.item', i => i.length)) === 8);
  ok('statutory pinned first (incident clock)', (await page.textContent('.item:nth-child(1)')).includes('Reportable incident'));
  ok('countdown clock visible', await page.isVisible('.clock'));
  ok('grouped card shows 12', (await page.textContent('[data-id="grp1"]')).includes('12'));
  ok('provenance rule lines shown', (await page.$$eval('.rule', r => r.length)) === 8);
  ok('KPI open = 8', (await page.textContent('#kpiOpen')) === '8');
  // $ at risk recompute: 1912.44+7.89+104.13+73.58+286.20 = 2384.24 → "$2,384"
  const risk = (1912.44 + 7.89 + 104.13 + 73.58 + 286.20);
  ok('$ at risk matches recompute $' + Math.round(risk).toLocaleString('en-AU'), (await page.textContent('#kpiRisk')).replace(/\s/g,'') === '$' + Math.round(risk).toLocaleString('en-AU'));

  // policy preview default 15 min
  ok('preview @15 = ' + (100*stp(15)/TOTAL).toFixed(1) + '%', (await page.textContent('#stpPreview')) === (100*stp(15)/TOTAL).toFixed(1) + '%');
  ok('remaining @15 = ' + (TOTAL - stp(15)), (await page.textContent('#stpRemain')).startsWith(String(TOTAL - stp(15))));
  for (const tol of [5, 10, 20]) {
    await page.selectOption('#tolSel', String(tol));
    ok(`preview @${tol} = ` + (100*stp(tol)/TOTAL).toFixed(1) + '%', (await page.textContent('#stpPreview')) === (100*stp(tol)/TOTAL).toFixed(1) + '%');
  }
  ok('tolerance change toast: prospective only', (await page.textContent('#toast')).includes('prospectively'));
  await page.selectOption('#tolSel', '15');
  ok('human-commit locked ON', (await page.textContent('.col-side')).includes('Locked ON'));

  // same-cause group resolves 12 in one action
  await page.click('[data-id="grp1"] .btn-primary');
  ok('group fix resolves 12 at once', (await page.textContent('[data-id="grp1"]')).includes('twelve records') && (await page.textContent('[data-id="grp1"]')).includes('Resolved'));
  ok('KPI open decrements to 7', (await page.textContent('#kpiOpen')) === '7');
  // risk drops by 1912.44
  ok('$ at risk drops after group fix', (await page.textContent('#kpiRisk')).replace(/\s/g,'') === '$' + Math.round(risk - 1912.44).toLocaleString('en-AU'));

  // timesheet delta: approve shows both sides then resolves
  const tsCard = await page.textContent('[data-id="ts1"]');
  ok('timesheet card shows both sides + net', tsCard.includes('+$19.09 cost') && tsCard.includes('+$26.98 claim') && tsCard.includes('net +$7.89'));
  await page.click('[data-id="ts1"] .btn-primary');
  ok('approve carries to payslip AND claim', (await page.textContent('[data-id="ts1"]')).includes('payslip and claim line both carry 15:22'));

  // cancellation payable → fill supersedes
  await page.click('[data-id="cx1"] .btn-primary');
  ok('fill supersedes pay item', (await page.textContent('[data-id="cx1"]')).includes('pay item superseded'));

  // incident draft resolve
  await page.click('[data-id="inc1"] .btn-primary');
  ok('s20 submitted before deadline + 60BD clock armed', (await page.textContent('[data-id="inc1"]')).includes('60 business days'));
  ok('KPI open now 4', (await page.textContent('#kpiOpen')) === '4');

  // severity filter
  await page.click('#filterSeg .seg-opt:has(input[value="money"])');
  ok('money filter shows only money items', (await page.$$eval('.item', i => i.length)) === 5); // 5 money items incl. resolved ones
  await page.click('#filterSeg .seg-opt:has(input[value="statutory"])');
  const statTxt = await page.textContent('#queue');
  ok('statutory filter shows screening + incident', statTxt.includes('Screening expiry') && statTxt.includes('Reportable incident'));
  await page.click('#filterSeg .seg-opt:has(input[value="all"])');

  // remaining actions resolve
  await page.click('[data-id="rm1"] .btn-primary');
  await page.click('[data-id="fp1"] .btn-primary');
  await page.click('[data-id="sc1"] .btn-primary');
  await page.click('[data-id="ho1"] .btn-primary');
  ok('queue clears to 0 open', (await page.textContent('#kpiOpen')) === '0');
  ok('$ at risk zero when clear', (await page.textContent('#kpiRisk')).replace(/\s/g,'') === '$0');

  // dead-control audit
  const dead = await page.evaluate(async () => {
    const out = [];
    const controls = [...document.querySelectorAll('button, a, select')].filter(el => el.offsetParent !== null && !el.disabled);
    for (const el of controls) {
      let fired = false;
      const mo = new MutationObserver(() => { fired = true; });
      mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      if (el.tagName === 'SELECT') { el.dispatchEvent(new Event('change', { bubbles: true })); } else { el.click(); }
      await new Promise(r => setTimeout(r, 60));
      mo.disconnect();
      if (!fired) out.push(el.textContent.trim().slice(0, 40) || el.outerHTML.slice(0, 60));
    }
    return out;
  });
  ok('zero dead controls', dead.length === 0);
  if (dead.length) results.push('  dead: ' + JSON.stringify(dead));

  // responsive probes
  for (const w of [1360, 768, 375]) {
    await page.setViewportSize({ width: w, height: 900 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok(`no h-overflow @${w}`, overflow <= 0);
  }

  ok('zero JS errors', errors.length === 0);
  if (errors.length) results.push('  errors: ' + errors.join(' | '));
  console.log(results.join('\n'));

  // screenshot of fresh state
  await page.reload();
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.screenshot({ path: 'ops-inbox.png', fullPage: true });
  await browser.close();
  process.exit(results.some(r => r.startsWith('FAIL')) ? 1 : 0);
})();
