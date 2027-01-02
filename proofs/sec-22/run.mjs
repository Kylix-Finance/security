import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const digest = data => createHash('sha256').update(data).digest('hex')
const record = JSON.parse(readFileSync(new URL('638ea240.json', import.meta.url)))
const fields = [
  ['source', 'browserRevision'],
  ['committedLock', 'lock'],
  ['reviewArchive', 'archive'],
  ['packageSet', 'operatorSet'],
  ['builtServer', 'server', 'running'],
  ['builtBrowser', 'browser', 'staticRootBrowser'],
]

function check(r, downloaded) {
  assert.equal(r.files, 48, 'package size')
  for (const [first, ...copies] of fields) {
    assert.match(r[first], first === 'source' ? /^[a-f0-9]{40}$/ : /^[a-f0-9]{64}$/)
    for (const name of copies) assert.equal(r[name], r[first], name)
  }
  assert.equal(downloaded, r.builtBrowser, 'public browser file')
}

async function run() {
  if (process.argv.length !== 3) throw Error('Pass the public Hub app URL after npm run sec-22 --')
  const app = new URL(process.argv[2])
  if (app.username || app.password || digest(app.origin) !== record.originDigest) {
    throw Error('Use the public Hub app URL without credentials')
  }
  const response = await fetch(new URL('/kylix_client_bg.wasm', app.origin), {
    redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(30000),
  })
  if (response.status !== 200) throw Error('The app returned HTTP ' + response.status)
  const bytes = Buffer.from(await response.arrayBuffer())
  const downloaded = digest(bytes)
  check(record, downloaded)
  const changed = value => (value.startsWith('0') ? '1' : '0') + value.slice(1)
  const expected = label => error => error.code === 'ERR_ASSERTION' && error.message.split('\n')[0] === label
  for (const [, ...copies] of fields) {
    for (const name of copies) {
      assert.throws(() => check({ ...record, [name]: changed(record[name]) }, downloaded), expected(name))
    }
  }
  bytes[0] ^= 1
  assert.throws(() => check(record, digest(bytes)), expected('public browser file'))
  console.log('Operator observation:', record.observed)
  console.log('Browser SHA-256:', downloaded)
  console.log('PASSED: public browser file and recorded release comparisons, nine altered copies rejected')
}

run().catch(error => {
  console.error('FAILED:', error.message.split('\n')[0])
  process.exitCode = 1
})
