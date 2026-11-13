// Fix round 3 mutation check: each mutant must make at least one test fail.
const fs = require('fs');
const { spawnSync } = require('child_process');
const S = 'src/lib/help/search.ts';
const H = 'src/components/help/HelpAssistant.tsx';
const LEAD = ['src/test/help-error-lead.test.ts'];
const PANEL = ['src/test/help-assistant.test.tsx', 'src/test/help-assistant-provider-lookup.test.tsx'];
const M = [
  ['M1 open start counts', S, 'let outside = startsOpen ? Math.max(0, first - FILL_MAX) : first;', 'let outside = first;', LEAD],
  ['M2 fill always counts', S, 'const fill = (n: number) => { outside += Math.max(0, n - FILL_MAX); };', 'const fill = (n: number) => { outside += n; };', LEAD],
  ['M3 fill never capped', S, 'const fill = (n: number) => { outside += Math.max(0, n - FILL_MAX); };', 'const fill = (n: number) => { outside += 0 * n; };', LEAD],
  ['M4 trailing text free', S, 'if (endsOpen) fill(after); else outside += after;', 'fill(after);', LEAD],
  ['M5 no cut-off start', S, 'return !!m && !m.complete && m.crossed && m.fixed >= 3 && m.meaningful && mostlyMessage(m);', 'return false;', LEAD],
  ['M6 cut-off needs nothing', S, 'return !!m && !m.complete && m.crossed && m.fixed >= 3 && m.meaningful && mostlyMessage(m);', 'return !!m && !m.complete;', LEAD],
  ['M7 piece bar lowered', S, '(meaningful >= 2 || n >= 3 || typed === f)', '(meaningful >= 1)', LEAD],
  ['M8 has→ha', S, '"been", "has", "any"', '"been", "ha", "any"', LEAD],
  ['M9 incomplete counts as complete', S, '    return result(false, tail.length > 0);', '    return result(true, tail.length > 0);', LEAD],
  ['M10 lookupFailed always', H, 'lookupFailed: hiddenByLookup > 0,', 'lookupFailed: !!lookup,', PANEL],
  ['M11 never told opened', H, 'useEffect(() => { if (initiallyOpen) onInitiallyOpened?.(); }, []);', 'useEffect(() => {}, []);', PANEL],
  ['M12 dismiss keeps flag', H, 'onDismiss={() => setOpenAfterRetry(false)} />', '/>', PANEL],
  ['M13 live no-answer copy', H, '                          <p>{t.title ?? (t.noAnswers ? t.noAnswers.title', '                          <p>{t.title ?? (t.noAnswers ? helpNoAnswer(offer).title', PANEL],
  ['M14 retry while checking', H, 'onClick={() => { if (!lookup.checking) lookup.onRetry(); }}>Try again</Button>', 'onClick={lookup.onRetry}>Try again</Button>', PANEL],
  ['M15 no retry count', H, '{(lookup.retries ?? 0) > 0 && !lookup.checking ?', '{false ?', PANEL],
  ['M16 no hidden-guide answer', H, 'if (hiddenGuides.length > 0 && searchGuides(question, hiddenGuides, 1).length > 0) {', 'if (false) {', PANEL],
  ['M17 session-wide attempts', H, 'checking={entityChecking} attempts={entityRetries}', 'checking={entityChecking} attempts={entityAttempt}', PANEL],
  ['M18 button swapped while checking', H, 'aria-disabled={lookup.checking}\n', 'aria-disabled={lookup.checking} hidden={lookup.checking}\n', PANEL],
];
const only = process.argv[2];
const out = [];
for (const [name, file, from, to, tests] of M) {
  if (only && !name.startsWith(only)) continue;
  const orig = fs.readFileSync(file, 'utf8');
  if (orig.split(from).length !== 2) { out.push(`${name}: ANCHOR NOT UNIQUE`); continue; }
  fs.writeFileSync(file, orig.replace(from, () => to));
  const r = spawnSync('npx', ['vitest', 'run', ...tests], { shell: true, encoding: 'utf8', env: { ...process.env, CI: '1' } });
  fs.writeFileSync(file, orig);
  const txt = (r.stdout || '') + (r.stderr || '');
  const m = txt.match(/Tests\s+(\d+) failed/);
  out.push(`${name}: ${m ? `KILLED (${m[1]} failed)` : r.status === 0 ? 'SURVIVED' : 'KILLED (error)'}`);
  console.log(out[out.length - 1]);
}
console.log('---'); console.log(out.join('\n'));
