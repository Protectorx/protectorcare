const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  await page.route('**fonts.googleapis.com**', r => r.fulfill({ body: '', contentType: 'text/css' }));
  await page.route('**fonts.gstatic.com**', r => r.fulfill({ body: '' }));
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto('file://'+__dirname+'/api-adapters.html');
  const results = [];
  const ok = (name, cond) => results.push((cond ? 'PASS' : 'FAIL') + '  ' + name);

  /* independent recomputation of escort math (mirrors spec, not the page code path) */
  const NDIS = 73.58, KM = 0.99, TRIP = 8, ON = 1.15, MINH = 2, BROKEN = 21.81;
  const dana = 36.22 * 1.25, sam = 40.49;
  const calc = (durH, rate, broken) => {
    const pay = Math.max(durH, MINH);
    return { cost: (pay * rate + broken) * ON, rev: durH * NDIS + TRIP * KM };
  };

  // registry basics
  await page.click('[data-act="test"][data-name="Cliniko"]');
  ok('adapter healthcheck toast', (await page.textContent('#toast')).includes('healthcheck OK'));
  await page.click('[data-act="partner"][data-name="HotDoc"]');
  ok('partner diag: gated API note', (await page.textContent('#diagBox')).includes('partnership-gated'));
  await page.click('[data-act="fix"]');
  ok('Xero reconnect', (await page.textContent('#adapterTable tbody tr:nth-child(5)')).includes('Connected'));

  // API panel
  await page.click('.seg-opt:has(input[value="api"])');
  await page.click('#newKeyBtn');
  ok('key secret shown once', (await page.textContent('#keySecret')).startsWith('pc_live_'));
  await page.click('#keyDone');
  ok('key row appended', (await page.$$eval('#keyRows tr', r => r.length)) === 4);
  await page.click('#keyRows tr:nth-child(1) [data-act="revoke"]');
  ok('revoke works', (await page.textContent('#keyRows tr:nth-child(1)')).includes('Revoked'));
  await page.click('[data-act="redeliver"]');
  await page.waitForTimeout(900);
  ok('webhook redelivery toast', (await page.textContent('#toast')).includes('redelivered'));

  // booking: care team + treating practitioner
  await page.click('.seg-opt:has(input[value="booking"])');
  ok('care team line for Maria', (await page.textContent('#careTeam')).includes('Physio: B. Okafor'));
  await page.click('#svcSeg .seg-opt:has(input[value="Physio"])');
  ok('treating clinic badge', await page.isVisible('text=treating practitioner here'));
  const starSlots = await page.$$eval('.slot.treat', s => s.map(x => x.textContent));
  ok('treating slots starred (B. Okafor ×2)', starSlots.length === 2 && starSlots.every(t => t.includes('B. Okafor')));

  // open booking dialog on treating slot Tue 10:00
  await page.click('.slot[data-slot="Tue 10:00"]');
  ok('dialog notes treating practitioner', (await page.textContent('#bkDetail')).includes('(treating practitioner)'));
  ok('escort assign defaults ON', await page.isChecked('#escortChk'));
  ok('travel lead defaults 30', (await page.inputValue('#leadSel')) === '30');
  ok('screening-blocked worker disabled', await page.isDisabled('#wSel option[value="riley"]'));

  // shift window: 10:00 − 30 = 9:30 start; 10:00 + 45 + 30 = 11:15 end; 1:45
  const win = await page.textContent('#shiftWin');
  ok('shift window 9:30–11:15 (1:45)', win.includes('Tue 9:30') && win.includes('Tue 11:15') && win.includes('1:45'));

  // recompute Dana @30min lead: 1.75h, pays 2h
  const d = calc(1.75, dana, 0);
  const costTxt = await page.textContent('#shiftCost'), revTxt = await page.textContent('#shiftRev'), mTxt = await page.textContent('#shiftMargin');
  ok('Dana cost matches recompute ' + d.cost.toFixed(2), costTxt.includes('$' + d.cost.toFixed(2)) && costTxt.includes('pays 2:00'));
  ok('claim matches recompute ' + d.rev.toFixed(2), revTxt.includes('$' + d.rev.toFixed(2)));
  ok('margin matches recompute', mTxt.includes((100 * (d.rev - d.cost) / d.rev).toFixed(1) + '%'));
  ok('min-engagement warning shown at 1:45', await page.isVisible('#minEngWarn') && (await page.textContent('#minEngWarn')).includes('minimum engagement'));

  // lead 60 → 2:15 shift → no min-engagement warning
  await page.selectOption('#leadSel', '60');
  ok('lead 60 → window 9:00–11:15 (2:15)', (await page.textContent('#shiftWin')).includes('Tue 9:00') && (await page.textContent('#shiftWin')).includes('2:15'));
  ok('warning hidden when ≥ 2h', await page.isHidden('#minEngWarn'));

  // Sam adds broken-shift allowance
  await page.selectOption('#wSel', 'sam');
  const s60 = calc(2.25, sam, BROKEN);
  ok('Sam cost incl. broken shift ' + s60.cost.toFixed(2), (await page.textContent('#shiftCost')).includes('$' + s60.cost.toFixed(2)) && (await page.textContent('#shiftCost')).includes('21.81'));

  // toggle escort off hides config
  await page.uncheck('#escortChk');
  ok('escort off hides config', await page.isHidden('#escortCfg'));
  await page.check('#escortChk');
  await page.selectOption('#leadSel', '30'); await page.selectOption('#wSel', 'dana');

  // consent gates, then confirm creates appointment + shift
  ok('confirm disabled pre-consent', await page.isDisabled('#bkConfirm'));
  await page.check('#consentChk');
  await page.click('#bkConfirm');
  const shiftCard = await page.textContent('#apptList .appt:nth-child(1)');
  const apptCard = await page.textContent('#apptList .appt:nth-child(2)');
  ok('shift card created for Dana with margin', shiftCard.includes('Escort shift — Dana Whitfield') && shiftCard.includes('30 min travel lead') && shiftCard.includes('Shift offered'));
  ok('appointment card confirmed w/ consent', apptCard.includes('Motion Health') && apptCard.includes('consent recorded'));
  ok('booking toast mentions worker app', (await page.textContent('#toast')).includes('worker app'));

  // clinic cancellation cascade: shift removed from worker roster, payable item -> payroll
  await page.click('[data-cancelappt]');
  ok('appt marked cancelled by clinic', (await page.textContent('#apptList .appt:nth-child(2)')).includes('Cancelled by clinic'));
  const cancelledShift = await page.textContent('#apptList [data-shift]');
  ok('shift removed from worker roster', cancelledShift.includes('removed from Dana’s roster'));
  // payable amount recompute: 2h min engagement × casual L2.1 wd (45.275) = 90.55 wage; ×1.15 = 104.13 loaded
  const wage = (2 * dana).toFixed(2), loaded = (2 * dana * ON).toFixed(2);
  ok('payable pay item matches recompute ' + wage + '/' + loaded, cancelledShift.includes('$' + wage) && cancelledShift.includes('$' + loaded) && cancelledShift.includes('payroll'));
  ok('cascade toast: payable flows to payroll', (await page.textContent('#toast')).includes('payable'));
  // fill shift supersedes the pay item
  await page.click('[data-fill]');
  const filled = await page.textContent('#apptList [data-shift]');
  ok('fill shift offsets pay item', filled.includes('pay item offset') && filled.includes('Filled'));
  ok('fill toast keeps audit chain', (await page.textContent('#toast')).includes('cancelled shift → pay item → fill shift'));

  // handoff flow still works
  await page.click('#svcSeg .seg-opt:has(input[value="GP"])');
  await page.click('[data-hand]');
  ok('handoff provisional + escort prompt on confirm', (await page.textContent('#apptList .appt:nth-child(1)')).includes('Provisional'));
  await page.click('[data-markbooked]');
  ok('mark-booked queues escort prompt', (await page.textContent('#toast')).includes('Escort-shift prompt'));

  // invoice routing follows plan-management type
  await page.click('#svcSeg .seg-opt:has(input[value="Physio"])');
  await page.selectOption('#pSel', { index: 2 });
  await page.click('.slot[data-slot="Thu 9:15"]');
  ok('self-managed invoice routing', (await page.textContent('#invRoute')).includes('invoices participant'));
  // lead was left at 30 by reset; bump it to prove reset-on-open
  await page.selectOption('#leadSel', '60');
  await page.click('#bkCancel');

  // Saturday slot uses Saturday rates on BOTH sides + lead resets to 30
  await page.selectOption('#pSel', { index: 0 }); // Maria
  await page.click('#svcSeg .seg-opt:has(input[value="Hydrotherapy"])');
  await page.click('.slot[data-slot="Sat 10:00"]');
  ok('lead resets to 30 on open', (await page.inputValue('#leadSel')) === '30');
  const satRev = 1.75 * 103.54 + TRIP * KM;
  const satCost = 2 * (36.22 * 1.75) * ON; // casual Sat mult 1.75, 2h min engagement
  const satWin = await page.textContent('#shiftWin'), satCostTxt = await page.textContent('#shiftCost'), satRevTxt = await page.textContent('#shiftRev');
  ok('Sat window labelled Saturday rates', satWin.includes('Sat 9:30') && satWin.includes('Saturday rates'));
  ok('Sat claim recompute ' + satRev.toFixed(2), satRevTxt.includes('$' + satRev.toFixed(2)) && satRevTxt.includes('$103.54'));
  ok('Sat cost recompute ' + satCost.toFixed(2), satCostTxt.includes('$' + satCost.toFixed(2)));
  await page.click('#bkCancel');

  // Psychology defaults funding line 15_054
  await page.click('#svcSeg .seg-opt:has(input[value="Psychology"])');
  await page.click('.slot[data-slot="Mon 13:00"]');
  ok('psych funding defaults 15_054_0128_1_3', (await page.inputValue('#fundSel')) === '15_054_0128_1_3');
  await page.click('#bkCancel');

  // dead-control audit
  const deadReport = await page.evaluate(async () => {
    const dead = [];
    const controls = [...document.querySelectorAll('button, a')].filter(el => el.offsetParent !== null && !el.disabled);
    for (const el of controls) {
      let fired = false;
      const mo = new MutationObserver(() => { fired = true; });
      mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      el.click();
      await new Promise(r => setTimeout(r, 60));
      mo.disconnect();
      if (!fired) dead.push(el.textContent.trim().slice(0, 40) || el.outerHTML.slice(0, 60));
    }
    return dead;
  });
  ok('zero dead controls', deadReport.length === 0);
  if (deadReport.length) results.push('  dead: ' + JSON.stringify(deadReport));
  // close any dialog the audit opened
  await page.evaluate(() => { document.querySelectorAll('.dialog-backdrop').forEach(d => d.hidden = true); });

  // responsive probes
  for (const w of [1360, 768, 375]) {
    await page.setViewportSize({ width: w, height: 900 });
    for (const v of ['registry', 'api', 'booking']) {
      await page.click(`.seg-opt:has(input[value="${v}"])`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      ok(`no h-overflow @${w} ${v}`, overflow <= 0);
    }
  }

  ok('zero JS errors', errors.length === 0);
  if (errors.length) results.push('  errors: ' + errors.join(' | '));
  console.log(results.join('\n'));

  await page.setViewportSize({ width: 1360, height: 900 });
  await page.click('.seg-opt:has(input[value="booking"])');
  await page.selectOption('#pSel', { index: 0 });
  await page.click('#svcSeg .seg-opt:has(input[value="Physio"])');
  await page.click('.slot[data-slot="Tue 10:00"]');
  await page.screenshot({ path: 'api-adapters.png', fullPage: true });
  await browser.close();
  process.exit(results.some(r => r.startsWith('FAIL')) ? 1 : 0);
})();
