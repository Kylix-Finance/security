import { readFileSync } from 'node:fs'
import { isStrict } from './campaigns.mjs'
import { byId, canonical, digest, safePath, unique } from './canonical.mjs'
import { checkPublicText } from './public-text.mjs'
import { checkSchema } from './schema.mjs'

export const CONTROL_IDS = Array.from({ length: 24 }, (_, i) => `SEC-${String(i + 1).padStart(2, '0')}`)
// Everything that decides a replay result. The pinned digest changes when any of it does.
const RUNNER = ['src/canonical.mjs', 'src/outcomes.mjs', 'src/replay.mjs']

const fileIn = root => path => {
  const bytes = readFileSync(new URL(safePath(path), root))
  return { path, size: bytes.length, sha256: digest(bytes) }
}
export const runnerDigest = root => digest(canonical(RUNNER.map(fileIn(root))))

export function buildCatalog(source, root) {
  const file = fileIn(root)
  const catalog = {
    ...source,
    revisions: { ...source.revisions, runner: runnerDigest(root) },
    controls: source.controls.map(c => ({ ...c, requiredEvidence: [...c.requiredEvidence].sort(), dependencies: [...c.dependencies].sort() })).sort(byId),
    cases: source.cases.map(({ fixture, ...c }) => ({ ...c, controls: [...c.controls].sort(), dependsOn: [...c.dependsOn].sort(), fixture: file(fixture) })).sort(byId)
  }
  checkCatalog(catalog)
  return catalog
}

export function checkCatalog(catalog) {
  checkSchema('catalog', catalog)
  const ids = unique(catalog.controls.map(c => c.id), 'control')
  const missing = CONTROL_IDS.filter(id => !ids.has(id))
  if (missing.length) throw new Error(`The catalog must register all 24 controls. Missing: ${missing.join(', ')}`)
  for (const c of catalog.controls) {
    if (c.requiredEvidence.every(k => k === 'model')) throw new Error(`${c.id} cannot rest on models alone`)
  }
  checkPublicText(catalog)
  const cases = new Map(catalog.cases.map(c => [c.id, c]))
  unique(catalog.cases.map(c => c.id), 'case')
  const done = new Set()
  const visit = (id, path) => {
    if (path.includes(id)) throw new Error(`Circular case dependency: ${[...path, id].join(' > ')}`)
    if (done.has(id)) return
    if (!cases.has(id)) throw new Error(`Unknown case dependency: ${id}`)
    for (const next of cases.get(id).dependsOn) visit(next, [...path, id])
    done.add(id)
  }
  for (const c of catalog.cases) {
    safePath(c.fixture.path)
    // A scenario run by replay.mjs is a model, whatever else it is called.
    if (c.fixture.path.startsWith('cases/') !== (c.evidenceKind === 'model')) throw new Error(`${c.id} has the wrong evidence kind`)
    visit(c.id, [])
  }
}

export const attemptsDigest = report => digest(canonical(report.attempts))

const list = values => [...values].sort().join()

// `trusted` comes from outside the report: the catalog digest fixed before the run, and the
// number and digest of all attempts recorded by the runner. Without it, completeness is unknown.
// `trusted.verified` names the attempts whose evidence was checked in the way its kind needs.
// A model proves itself by replay. Any other kind earns nothing until it is on that list.
export function validateCoverage(catalog, report, trusted = null) {
  checkCatalog(catalog)
  checkSchema('report', report)
  if (report.campaignId !== catalog.campaignId) throw new Error('The report belongs to another campaign')
  if (report.catalogDigest !== digest(canonical(catalog))) throw new Error('Catalog digest differs from the committed scope')
  checkPublicText(report)
  if (trusted) {
    if (trusted.catalogDigest !== report.catalogDigest) throw new Error('Catalog digest differs from the scope fixed before the run')
    if (trusted.attempts !== report.attempts.length || trusted.attemptsDigest !== attemptsDigest(report)) throw new Error('The attempt log differs from the one recorded by the runner')
  }
  const known = new Map(catalog.cases.map(c => [c.id, c]))
  const byCase = new Map(catalog.cases.map(c => [c.id, []]))
  report.attempts.forEach((a, i) => {
    // Consecutive numbers make a removed attempt visible.
    if (a.attemptId !== `A-${String(i + 1).padStart(4, '0')}`) throw new Error(`Attempt numbers must be consecutive, found ${a.attemptId}`)
    const c = known.get(a.caseId)
    if (!c) throw new Error(`Case is not in the committed scope: ${a.caseId}`)
    if (a.expected !== c.expected) throw new Error(`Expected result was changed for ${a.caseId}`)
    if (list(a.controls) !== list(c.controls) || a.evidenceKind !== c.evidenceKind) throw new Error(`Controls or evidence kind were changed for ${a.caseId}`)
    if (a.inputDigest !== c.fixture.sha256) throw new Error(`Input digest differs for ${a.caseId}`)
    if (a.result !== 'passed' && !a.reason) throw new Error(`${a.attemptId} needs a reason`)
    if (['passed', 'failed'].includes(a.result) && !a.observed) throw new Error(`${a.attemptId} needs an observed result`)
    if (a.result === 'passed' && !a.files.length) throw new Error(`${a.attemptId} needs evidence files`)
    const previous = byCase.get(a.caseId)
    if (a.retryOf !== (previous.at(-1)?.attemptId ?? null)) throw new Error(`${a.attemptId} must name the attempt it retries`)
    a.files.forEach(f => safePath(f.path))
    previous.push(a)
  })
  const cases = catalog.cases.map(c => {
    const attempts = byCase.get(c.id)
    if (!attempts.length) throw new Error(`Required case has no attempt: ${c.id}`)
    // A failure stands for the whole campaign. A correction needs a new revision and a new scope.
    const state = attempts.some(a => a.result === 'failed') ? 'failed' : attempts.at(-1).result
    return { id: c.id, state, attempts: attempts.length, disclosure: attempts.some(a => a.disclosure === 'withheld') ? 'withheld' : 'public' }
  })
  const stateOf = new Map(cases.map(c => [c.id, c]))
  // A pass counts only when its evidence does. Neither a control nor a later case may rest on less.
  const counts = c => stateOf.get(c.id).state === 'passed' && (c.evidenceKind === 'model' || !!trusted?.verified?.includes(byCase.get(c.id).at(-1).attemptId))
  const settled = new Set()
  const settle = id => {
    if (settled.has(id)) return stateOf.get(id).state
    settled.add(id)
    const entry = stateOf.get(id)
    const blocked = known.get(id).dependsOn.map(d => settle(d) === 'passed' && counts(known.get(d))).some(ok => !ok)
    if (entry.state === 'passed' && blocked) entry.state = 'inconclusive'
    return entry.state
  }
  catalog.cases.forEach(c => settle(c.id))
  const controls = catalog.controls.map(control => {
    const own = catalog.cases.filter(c => c.controls.includes(control.id))
    const states = own.map(c => stateOf.get(c.id).state)
    const kinds = new Set(own.filter(counts).map(c => c.evidenceKind))
    const missingEvidence = control.requiredEvidence.filter(k => !kinds.has(k))
    // Preserve the signed first campaign. Later campaigns only credit evidence of a required kind.
    const pending = catalog.campaignId === 'HUB-CHECK-1'
      ? states.every(s => s === 'pending')
      : missingEvidence.length === control.requiredEvidence.length
    const state = states.includes('failed') ? 'failed'
      : pending ? 'pending'
        : states.every(s => s === 'passed') && !missingEvidence.length && (!isStrict(catalog.campaignId) || own.every(counts)) ? 'passed' : 'partial'
    return { id: control.id, state, cases: own.map(c => c.id), missingEvidence, withheld: own.some(c => stateOf.get(c.id).disclosure === 'withheld' || c.reproducibility !== 'public') }
  })
  const tally = (names, items) => Object.fromEntries(names.map(n => [n, items.filter(i => i.state === n).length]))
  return {
    controls, cases,
    completeness: trusted ? 'match' : 'unknown',
    publicCoverage: trusted && controls.every(c => c.state === 'passed' && !c.withheld) ? 'full' : 'partial',
    counts: {
      controls: controls.length,
      attempts: report.attempts.length,
      controlStates: tally(['passed', 'partial', 'failed', 'pending'], controls),
      cases: tally(['passed', 'failed', 'skipped', 'pending', 'inconclusive'], cases)
    }
  }
}
