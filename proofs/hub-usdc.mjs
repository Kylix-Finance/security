// Historical observation only. No transaction submission or wallet access.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { noAnswer } from '../src/rpc.mjs'

const usdc = '0x0000053900000000000000000000000001200000'
const core = '0xa6baaabb945fd417928c408f0572e02ef5089131'
const slot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
const amount = 100000n
const approval = {
  height: 24730186,
  hash: '0x9d8b7780ca28a7c36a169725b0d80d29ea6d923b7b337428e89ae980ae25390d',
  tx: '0x5a35cb7b5df08a111aab6550ae301cd4a3ce1936cb8a96b0f260142a42778ba8',
  event: '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925',
}
const supply = {
  height: 24730225,
  hash: '0xf29c67ca77726287d4992996683d4bc3c4800ad120fc764a13964a9fd7312ef6',
  tx: '0x1a7ab3225860a79ddc0305ca6fb4ff5b4065d1117938c58cabd539a3b559a08b',
  event: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
}
const hex = n => '0x' + n.toString(16)
const word = n => BigInt(n).toString(16).padStart(64, '0')
const sha = b => createHash('sha256').update(b).digest('hex')
const reported = (id, digest) => {
  const manifest = readFileSync(new URL('../reports/' + id + '/data/manifest.json', import.meta.url))
  assert.equal(sha(manifest), digest)
  return Object.fromEntries(JSON.parse(manifest).release.map(c => [c.component, c.value]))
}

// A public server can fail for a moment. Only a lost connection, a timeout or an HTTP 429 or 5xx without an answer is repeated.
// Every answer counts, also an error or an empty one.
function reader(url) {
  const once = async (method, params) => {
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    if (await noAnswer(response)) throw Object.assign(new Error(method), { transient: true })
    assert.equal(response.status, 200, method)
    const reply = await response.json()
    assert.ok(reply.id === 1 && reply.jsonrpc === '2.0' && !reply.error, method)
    assert.ok('result' in reply, method)
    if (reply.result === null) throw Object.assign(new Error('Empty answer: ' + method), { empty: true })
    return reply.result
  }
  return async (method, ...params) => {
    for (let attempt = 1; ; attempt++) {
      try { return await once(method, params) } catch (error) {
        const lost = error.transient || error.name === 'TimeoutError' || (error instanceof TypeError && error.message === 'fetch failed')
        if (!lost || attempt === 4) throw error
        await new Promise(done => setTimeout(done, attempt * 2000))
      }
    }
  }
}

// A public address can have several servers behind it. One names its newest finalized block and the next one may not have it yet.
// Only this question is asked again, each time for the newest block. Every other empty answer fails.
async function finalizedHeader(read) {
  for (let attempt = 1; ; attempt++) {
    const head = await read('chain_getFinalizedHead')
    try { return await read('chain_getHeader', head) } catch (error) {
      if (!error.empty || attempt === 5) throw error
      await new Promise(done => setTimeout(done, 3000))
    }
  }
}

const { code: pinned } = JSON.parse(readFileSync(new URL('core.json', import.meta.url)))
// The reviewed lending code of each period, by its first block. The older two come from signed reports.
const first = reported('HUB-R0001', '63968178b5ed9826a34f9e50eb3bbe2ff573d9c90cf51360ee76fc7482685c26')
const december = reported('HUB-R0003', '3a54701cae41e09700293252086cd22b3b248e789ab3550eebda4d30c7c77e37')
const periods = [
  { from: 0, implementation: '0xb043d2a2e20ea447e86d78203e5f3181b5f1264b', code: name => first['code-' + name] },
  { from: 25073686, implementation: '0x6c6a091b7a4937c39399b312ec7ef09cf0c8f216', code: name => december['code-' + name] },
  { from: 25193713, implementation: pinned['lending-core-implementation'].address, code: name => pinned[name].sha256 },
]

async function checkCode(read, block) {
  const { implementation, code: wanted } = periods.findLast(p => BigInt(block) >= BigInt(p.from))
  for (const [address, component] of [[core, 'lending-core'], [implementation, 'lending-core-implementation']]) {
    const code = await read('eth_getCode', address, block)
    assert.match(code, /^0x([a-f0-9]{2})+$/)
    assert.equal(sha(Buffer.from(code.slice(2), 'hex')), wanted(component), component)
  }
  assert.equal(await read('eth_getStorageAt', core, slot, block), '0x' + word(implementation), 'Core implementation')
}

// For claims about the code that is active now. A server that is behind the upgrade cannot support them.
async function checkCurrent(read, tip) {
  assert.ok(BigInt(tip.number) >= BigInt(periods.at(-1).from), 'finalized height after the upgrade')
  await checkCode(read, tip.number)
}

const urls = ['https://eth-rpc.polkadot.io']
if (process.env.HUB_SECOND_RPC) {
  const second = new URL(process.env.HUB_SECOND_RPC)
  assert.ok(second.protocol === 'https:' && second.hostname !== new URL(urls[0]).hostname, 'use another HTTPS provider')
  urls.push(second.href)
}

export { usdc, core, periods, slot, sha, amount, approval, supply, hex, word, reader, finalizedHeader, checkCode, checkCurrent, urls }
