/* Proves the canonical engine reproduces every number the prototypes verified. */
const E = require('./rates.js');
const close = (a,b,eps=0.01)=>Math.abs(a-b)<eps;
let pass=0, fail=[];
function t(name,cond){cond?pass++:fail.push(name);}

// --- roster prototype margins ---
// s1: Alex casual L2.1, 4h wd + 0.5h paid travel(wd) vs revenue 4h + 0.3h claimable
const s1c = E.shiftCost({level:'L2.1',employment:'casual',hoursByWindow:{wd:4.5}}).total;
const s1r = E.shiftRevenue({hoursByWindow:{wd:4.3}});
t('roster s1 margin 25.9%', close(E.marginPct(s1r,s1c),25.9,0.15));
// s6: Sam casual L3.1, 4h Sunday
const s6c = E.shiftCost({level:'L3.1',employment:'casual',hoursByWindow:{sun:4}}).total;
const s6r = E.shiftRevenue({hoursByWindow:{sun:4}});
t('roster s6 margin 21.5%', close(E.marginPct(s6r,s6c),21.5,0.15));
// sleepover candidate Alex: allowance + 1h sat active vs sleepover item + 1h sat revenue
const s9c = E.shiftCost({level:'L2.1',employment:'casual',sleepovers:1,sleepActiveHours:1,sleepActiveWindow:'sat'}).total;
const s9r = E.shiftRevenue({sleepovers:1,sleepActiveHours:1,sleepActiveWindow:'sat'});
t('roster s9 margin 65%', close(E.marginPct(s9r,s9c),65.0,0.2));

// --- payrun prototype ---
const sam = E.shiftCost({level:'L3.1',employment:'casual',hoursByWindow:{wd:4,eve:3,sun:4}}).wage;
t('pay Sam wage 733.88', close(sam,733.88));
const alexBase = E.shiftCost({level:'L2.1',employment:'casual',hoursByWindow:{wd:7,sat:8},sleepovers:1}).wage;
t('pay Alex base 886.88', close(alexBase,886.88));
const dana = E.shiftCost({level:'L2.1',employment:'perm',hoursByWindow:{wd:14}}).wage;
t('pay Dana 507.08', close(dana,507.08));
const v1 = E.workerHourly('L2.1','casual','wd')*0.25;
t('variance v1 +11.32', close(v1,11.32,0.005));
const v2 = E.workerHourly('L2.1','casual','sun')*(65/60);
t('variance v2 +88.28', close(v2,88.28,0.01));
t('gross after 2227.44', close(sam+alexBase+dana+v1+v2,2227.44,0.02));

// --- reconciliation prototype (house week, RoC v3) ---
const slpShare = E.RATES.ndis.sleepoverEach/3;
const mt = E.shiftRevenue({hoursByWindow:{wd:5*(2+11/3)-1/3, eve:5*(2/3), sat:2+13/3, sun:2+13/3+22/60}}) + 7*slpShare;
t('recon Maria 4608.19', close(mt,4608.19,0.02));
const dh = E.shiftRevenue({hoursByWindow:{wd:5*(1+11/3)-1/3-(9+1/3), eve:5*(2/3)-4/3, sat:1+13/3, sun:1+13/3+22/60}}) + 5*slpShare
         + E.shiftRevenue({hoursByWindow:{wd:9+1/3, eve:4/3}}) + 2*slpShare; // IRSS lines
const lb = E.shiftRevenue({hoursByWindow:{wd:5*(1+11/3)-1/3, eve:5*(2/3), sat:1+13/3, sun:1+13/3+21/60}}) + 7*slpShare;
t('recon total 12612.46', close(mt+dh+lb,12612.46,0.03));
t('recon active-hour claim 144.63', close(E.shiftRevenue({sleepActiveHours:65/60,sleepActiveWindow:'sun'}),144.63,0.01));

// --- helpers ---
t('HHMM 28:00', E.decimalToHHMM(5*(2+11/3)-1/3)==='28:00');
t('HHMM 9:20', E.decimalToHHMM(9+1/3)==='9:20');
t('split 65min/3 = 22/22/21', JSON.stringify(E.splitMinutes(65,3))==='[22,22,21]');
t('BPR 16 columns', E.RATES.ndis.bpr.columns.length===16);
t('BPR ends ABN', E.RATES.ndis.bpr.columns[15]==='ABN of Support Provider');
t('sleepover allowance = 4.9% of 1283.10', close(E.RATES.schads.sleepoverAllowance, 1283.10*0.049, 0.005));

console.log(`PASS ${pass}/${pass+fail.length}`);
if(fail.length){console.log('FAILURES:',fail);process.exit(1);}
