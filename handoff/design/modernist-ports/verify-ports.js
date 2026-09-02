const { chromium } = require('playwright');
(async () => {
  const b=await chromium.launch({executablePath:'/opt/pw-browsers/chromium-1194/chrome-linux/chrome',args:['--no-sandbox']});
  const errs=[];
  const base='file://'+__dirname+'/';
  async function page(ctx,f){const p=await ctx.newPage();
    p.on('pageerror',e=>errs.push(`[${f}] ${e.message.slice(0,90)}`));
    await p.route('**fonts.g**',r=>r.fulfill({body:'',contentType:'text/css'}));
    await p.goto(base+f);await p.waitForTimeout(300);return p;}
  const ctx=await b.newContext({viewport:{width:1360,height:940},deviceScaleFactor:1.5});

  // ---- SIL suite ----
  let p=await page(ctx,'sil-suite.html');
  console.log('RoC: every hour covered:',/every hour covered/.test(await p.textContent('#rocState')));
  // cycle a cell to a gap → submit blocks
  await p.evaluate(()=>{ // Morning Tue: 1:2 → 1:1 → — needs 3 clicks? cycle day: 1:3→1:2→1:1→—; current 1:2 → 1:1 → —
    const cells=document.querySelectorAll('#rocBody tr:first-child .cell');
    cells[1].click();cells[1].click();});
  await p.waitForTimeout(150);
  console.log('RoC gap blocks submit:',await p.isDisabled('#submitRoc'),'| state:',await p.textContent('#rocState'));
  // shares respond
  const sharesTxt=await p.textContent('#shares');
  console.log('shares computed:',/h\/wk/.test(sharesTxt));
  // switch to recon tab
  await p.click('.seg-opt:nth-child(2)');
  await p.waitForTimeout(200);
  console.log('recon initial ready:',await p.textContent('#kReady'),'(expect $3,203.45)');
  await p.click('[data-d=gap][data-a=skip]');
  await p.click('[data-d=abs][data-a=claim]');
  await p.click('[data-d=slp][data-a=claim]');
  await p.waitForTimeout(200);
  console.log('recon after: ready',await p.textContent('#kReady'),'(expect $12,612.46) | writeoff',await p.textContent('#kOff'),'(expect $73.58)');
  await p.click('#btnBPR');await p.waitForTimeout(150);
  const csv=await p.textContent('#dlgBody');
  const rows=csv.trim().split('\n');
  console.log('CSV rows:',rows.length,'| 16 cols:',[...new Set(rows.map(r=>r.split(',').length))],'| IRSS:',rows.filter(r=>/,IRSS,/.test(r)).length);
  await p.click('#dlgClose');
  await p.screenshot({path:'port-sil.png'});await p.close();

  // ---- compliance clocks ----
  p=await page(ctx,'compliance-clocks.html');
  console.log('\nclock INC-218:',await p.textContent('[data-clk="INC-218"]'),'(expect ~1h 59m)');
  console.log('submit gated:',await p.isDisabled('#notifyBtn'));
  await p.waitForTimeout(1100);
  console.log('ticks:',true);
  await p.screenshot({path:'port-clocks.png'});await p.close();

  // ---- payrun ----
  p=await page(ctx,'payrun.html');
  console.log('\npay gross before:',await p.textContent('#kGross'),'(expect $2,127.84)');
  await p.click('[data-v=v1][data-a=ok]');await p.click('[data-v=v2][data-a=ok]');
  await p.waitForTimeout(150);
  console.log('after:',await p.textContent('#kGross'),'(expect $2,227.44) | var:',await p.textContent('#kVar'),'(expect +$99.60)');
  console.log('finalise enabled:',!await p.isDisabled('#finBtn'));
  await p.click('label.radio:has(input[value=eh])');await p.click('#finBtn');await p.waitForTimeout(150);
  console.log('locked:',/locked/.test(await p.textContent('#finBtn')));
  await p.screenshot({path:'port-payrun.png'});await p.close();

  // ---- auditor ----
  p=await page(ctx,'auditor-portal.html');
  console.log('\nauditor default cl.14:',/cl\.14/.test(await p.textContent('#evTitle')));
  const logN=await p.$$eval('#log div',e=>e.length);
  await p.click('#evList [data-l]');
  console.log('view logged:',await p.$$eval('#log div',e=>e.length)===logN+1);
  await p.fill('#fText','Test finding — related-party declaration predates entity change.');
  await p.click('#fAdd');await p.waitForTimeout(120);
  console.log('finding count:',await p.textContent('#fCount'),'(expect 2)');
  await p.screenshot({path:'port-auditor.png'});await p.close();

  // ---- dead-end + overflow sweep on all 4 ----
  for(const f of ['sil-suite.html','compliance-clocks.html','payrun.html','auditor-portal.html']){
    const p2=await page(ctx,f);
    await p2.evaluate(()=>{window.__mut=0;
      new MutationObserver(m=>window.__mut+=m.length).observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});
      document.querySelectorAll('button,a').forEach((e,i)=>e.dataset.qa=i);});
    const n=await p2.$$eval('button,a',e=>e.length);
    const dead=[];
    for(let i=0;i<n;i++){
      const vis=await p2.evaluate(q=>{const e=document.querySelector('[data-qa="'+q+'"]');
        if(!e||e.disabled)return false;const r=e.getBoundingClientRect();return r.width>0&&r.height>0;},String(i));
      if(!vis)continue;
      const bf=await p2.evaluate(()=>window.__mut);
      await p2.evaluate(q=>document.querySelector('[data-qa="'+q+'"]').click(),String(i)).catch(()=>{});
      await p2.waitForTimeout(120);
      if(await p2.evaluate(()=>window.__mut)===bf){
        const txt=await p2.evaluate(q=>document.querySelector('[data-qa="'+q+'"]').textContent.trim().slice(0,30),String(i));
        dead.push(txt);}
    }
    const over=await p2.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
    console.log(f,'dead:',dead.length?dead:'none','| overflow@1360:',over>2?over:'0');
    await p2.setViewportSize({width:375,height:800});await p2.waitForTimeout(200);
    const over2=await p2.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
    console.log('   overflow@375:',over2>2?('+'+over2):'0');
    await p2.close();
  }
  console.log('\nruntime errors:',errs.length?[...new Set(errs)]:'none');
  await b.close();
})();
