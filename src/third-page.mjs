import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { digest, parseStrict } from './canonical.mjs'
import { checkReport, checkManifest } from './manifest.mjs'
import { preserve } from './partial.mjs'
import { validateCoverage } from './catalog.mjs'

// The manifest that was reviewed and signed on Hub. The page draws no other one.
const reviewed = '3a54701cae41e09700293252086cd22b3b248e789ab3550eebda4d30c7c77e37'
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export function chart(controls) {
  const colors = { pending: '#45566c', partial: '#99500b', failed: '#aa2534', passed: '#13664e' }
  const cells = controls.map(({ id, state }, i) => {
    assert.ok(Object.hasOwn(colors, state))
    return `<g transform="translate(${i%4*170} ${Math.floor(i/4)*54})"><rect width="164" height="48" rx="4" fill="${colors[state]}"/><text x="82" y="30">${escape(id)} · ${state}</text></g>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 324" role="img" aria-label="Control outcomes" font-family="sans-serif" font-size="15" fill="white" text-anchor="middle">${cells.join('')}</svg>`
}

// What a reader misses while a case has no evidence. The page stops if this list and the report differ.
const gaps = {
  'HUB-SEC-01-HUB': 'No price on Hub was compared with independent sources.',
  'HUB-SEC-02-OPS': 'No verified record shows a price interruption, its recovery and that repayment stayed available, neither live nor in an isolated run.',
  'HUB-SEC-03-HUB': 'No finalized loan on Hub was checked.',
  'HUB-SEC-06-HUB': 'No finalized repayment on Hub was checked.',
  'HUB-SEC-13-HUB': 'No finalized transaction was compared with what the user confirmed in the wallet.',
  'HUB-SEC-13-TEST': 'No local test compares a wallet request with what the user confirmed.',
  'HUB-SEC-14-TEST': 'Signed authorizations were not tested.',
  'HUB-SEC-15-HUB': 'Rewards on Hub were not checked.',
  'HUB-SEC-15-TEST': 'The reward rules were not tested.',
  'HUB-SEC-16-HUB': 'Staking on Hub was not checked.',
  'HUB-SEC-16-TEST': 'The staking rules were not tested.',
  'HUB-SEC-17-HUB': 'No interest on a finalized Hub loan was checked.',
  'HUB-SEC-18-HUB': 'Governance receipts, votes and execution on Hub were not checked.',
  'HUB-SEC-18-TEST': 'The rules for governance receipts, votes and execution were not tested.',
  'HUB-SEC-19-SERVICES': 'Recovery of the services beyond the browser was not measured.',
  'HUB-SEC-21-DOT-OUT': 'No DOT withdrawal on Hub was checked, only a local one.',
  'HUB-SEC-21-USDT-OUT': 'No USDt withdrawal on Hub was checked, only a local one.'
}
const noSettings = 'The settings of the services it depends on were not confirmed.'
const groups = [
  ['passed', 'Passed in the examples tested', 'Every kind of evidence that these checks need is present. A pass covers only the examples in this report.'],
  ['partial', 'Partially checked', 'Some evidence is present, but something is missing. These checks do not count as passed.'],
  ['pending', 'Awaiting evidence', 'There is no evidence of the kind that these checks need.']
]

// Reads the signed files and works out the state of every check in the same way as the verifier.
export function thirdFacts(dir) {
  const bytes = name => readFileSync(join(dir, 'data', name))
  const file = bytes('manifest.json')
  assert.equal(digest(file), reviewed, 'No matching independently reviewed third manifest')
  const manifest = checkManifest(parseStrict(file), 30)
  assert.equal(manifest.reportId, 'HUB-R0003')
  for (const f of manifest.files) assert.equal(digest(bytes(f.path)), f.sha256, f.path + ' differs from the manifest')
  const { scope, report } = checkReport(manifest, bytes('catalog.json'), bytes('results.json'))
  preserve(scope)
  assert.equal(scope.expiry.approval, 'approved')
  const [label, ...limits] = manifest.limitations
  assert.ok(label.startsWith('PARTIAL REPORT. '), 'The report has no label')
  // The verifier repeats the evidence and refuses a report that differs. This page draws only the reviewed copy.
  const coverage = validateCoverage(scope, report, {
    catalogDigest: manifest.catalogDigest, attempts: manifest.attempts.count, attemptsDigest: manifest.attempts.digest,
    verified: report.attempts.filter(a => a.evidenceKind !== 'model' && a.result === 'passed').map(a => a.attemptId)
  })
  const open = coverage.cases.filter(c => c.state !== 'passed').map(c => c.id)
  assert.deepEqual([...open].sort(), Object.keys(gaps).sort(), 'Review the text about missing evidence')
  assert.equal(manifest.release.filter(r => r.category === 'service-configuration' && r.component.startsWith('service-')).length, 0)
  const controls = scope.controls.map((c, i) => {
    const settings = c.dependencies.includes('service-configuration')
    const state = settings && coverage.controls[i].state === 'passed' ? 'partial' : coverage.controls[i].state
    const cases = scope.cases.filter(k => k.controls.includes(c.id)).map(k => k.id)
    const missing = [...cases.filter(id => open.includes(id)).map(id => gaps[id]), ...(settings ? [noSettings] : [])]
    assert.equal(state === 'passed', missing.length === 0)
    return { id: c.id, state, question: c.question, text: c.expectation, missing, cases: cases.filter(id => !open.includes(id)) }
  })
  const summary = groups.map(([key]) => ({ key, n: controls.filter(c => c.state === key).length }))
  assert.deepEqual(summary.map(s => s.n), [11, 8, 5])
  return { manifest, controls, summary, label, limits, cases: { total: coverage.cases.length, passed: coverage.cases.length - open.length }, review: readFileSync(join(dir, 'review.txt'), 'utf8').trim() }
}

const time = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) + ', ' + t.slice(11, 19) + ' UTC'
const release = 'https://github.com/Kylix-Finance/kylix-security-checks/releases/tag/HUB-R0003'
const css = `:root{color-scheme:light dark;--bg:#fff;--ink:#10223a;--soft:#4d5d70;--edge:#d9e0e7;--warn:#fff1d6}
@media(prefers-color-scheme:dark){:root{--bg:#0f1b2b;--ink:#eaf1f8;--soft:#a9b8c9;--edge:#2b3c50;--warn:#40300f}}
*{box-sizing:border-box}body{margin:0 auto;max-width:56rem;padding:1.5rem 1rem 4rem;background:var(--bg);color:var(--ink);font:1rem/1.6 system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,h3{line-height:1.2}h2{margin-top:2.5rem}h3{margin:0;font-size:1.05rem}svg{width:100%;height:auto}.label{background:var(--warn);border-left:6px solid #99500b;padding:.75rem 1rem;margin:1rem 0}
article{border-top:1px solid var(--edge);padding:1rem 0}article p,article ul{margin:.3rem 0}.soft{color:var(--soft)}a{color:inherit}summary{cursor:pointer}`

export function thirdPage(dir) {
  const d = thirdFacts(dir), m = d.manifest
  const title = 'Kylix security report HUB-R0003 · Partial report'
  const [passed, partial, pending] = d.summary.map(s => s.n)
  const lead = `This is a partial report. ${passed} of ${d.controls.length} checks passed in the examples tested, ${partial} are partial and ${pending} have no evidence yet. Of ${d.cases.total} cases, ${d.cases.passed} have evidence. None failed.`
  const warning = 'Kylix chose, wrote and ran these checks. No human audited the code. You could lose some or all of your deposit.'
  const about = `The report describes Polkadot Hub on ${time(m.observedAt)}. It expires on ${time(m.validUntil)}, or earlier if Kylix changes.`
  const notes = [
    'The report covers the lending code that has been active since Hub block 25,073,686 on 30 December 2026. The local contract tests run that code.',
    'The USDC deposit and withdrawal and the DOT and USDt deposits on Hub took place before that change.',
    'Of the eight recorded approval plans, four ask for an approval. The other four deposit directly, because the existing allowance was enough.'
  ]
  const official = 'This page is only for reading. The signed report is in the JSON files of'
  const svg = chart(d.controls)
  const alt = `${passed} passed, ${partial} partial, ${pending} pending`
  const html = groups.map(([key, name, what]) => `<h2>${name}: ${d.controls.filter(c => c.state === key).length}</h2><p class="soft">${what}</p>` + d.controls.filter(c => c.state === key).map(c =>
    `<article><h3>${c.id} · ${escape(c.question)}</h3><p>${escape(c.text)}</p>${c.missing.length ? `<p><b>Missing:</b></p><ul>${c.missing.map(x => `<li>${escape(x)}</li>`).join('')}</ul>` : ''}${c.cases.length ? `<details class="soft"><summary>Cases with evidence: ${c.cases.length}</summary>${c.cases.map(escape).join(', ')}</details>` : ''}</article>`).join('')).join('\n')
  const markdown = groups.map(([key, name, what]) => `## ${name}: ${d.controls.filter(c => c.state === key).length}\n\n${what}\n\n| Check | What it must show | ${key === 'passed' ? 'Cases with evidence' : 'Missing'} |\n| --- | --- | --- |\n` +
    d.controls.filter(c => c.state === key).map(c => `| **${c.id}** ${c.question} | ${c.text} | ${key === 'passed' ? c.cases.join(', ') : c.missing.join(' ')} |`).join('\n')).join('\n\n')
  return {
    'checks.svg': svg + '\n',
    'README.md': `# ${title}

> **${lead}**

**${warning}**

${about}

![${alt}](checks.svg)

${markdown}

## What to keep in mind

${notes.map(n => `- ${n}`).join('\n')}

## What the report says about its own limits

> ${d.label}

${d.limits.map(l => `- ${l}`).join('\n')}

## Who reviewed it

${d.review} This note is from Kylix and is not part of the signed report.

## Check the official report

${official} [HUB-R0003](${release}), and [data](data) holds a copy. [Verify it yourself](../../docs/verify.md). The SHA-256 digest of the official \`manifest.json\` is \`${reviewed}\`.
`,
    'HUB-R0003.html': `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>${css}</style></head><body>
<h1>${title}</h1><p class="label"><b>${lead}</b></p><p><b>${warning}</b></p><p>${about}</p>
${svg.replace('aria-label="Control outcomes"', `aria-label="${alt}"`)}
${html}
<h2>What to keep in mind</h2><ul>${notes.map(n => `<li>${escape(n)}</li>`).join('')}</ul>
<h2>What the report says about its own limits</h2><p class="label">${escape(d.label)}</p><ul>${d.limits.map(l => `<li>${escape(l)}</li>`).join('')}</ul>
<h2>Who reviewed it</h2><p>${escape(d.review)} This note is from Kylix and is not part of the signed report.</p>
<h2>Check the official report</h2><p>${official} <a href="${release}">HUB-R0003</a>.</p><p>Report digest: <code>${reviewed}</code></p>
</body></html>
`
  }
}
