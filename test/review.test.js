import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { apply } from '../lib/host.js'
import { createCandidateIndex, parseTarget } from '../lib/review.js'

const fresh = 'session-12345678-1234-1234-1234-123456789abc'
const source = () => ({ id: 'existing', session: { header: { cwd: 'original' } } })

function setup(services = {}) {
  const events = new Map(), calls = [], disposers = []
  let command, route
  const ctx = {
    inject: (_services, register) => register(ctx),
    effect: register => disposers.push(register()),
    on: (event, listener) => { events.set(event, listener); return () => events.delete(event) },
    get: key => services[key],
    commands: { register: def => { command = def; return () => { command = undefined } } },
    webServer: { register: def => { route = def; return () => { route = undefined } } },
    sessionController: {
      async create(args) { calls.push(['create', args]); return { sessionId: fresh } },
      async prompt(args) { calls.push(['prompt', args]); return { accepted: true } },
    },
  }
  apply(ctx)
  const issue = (agent, input) => command.handler({ agent, rawInput: input, attachments: [] })
  async function redeem(receipt, kind = 'owner', site = 'same-origin') {
    if (receipt.kind !== 'success') return { status: 400, error: receipt.text }
    assert.equal(route.auth, 'required')
    let status, body
    await route.handler({ method: 'POST', headers: { 'x-dsh-plugin-in': receipt.text.split('：')[1], ...(site !== null && { 'sec-fetch-site': site }) } },
      { writeHead: code => { status = code }, end: json => { body = JSON.parse(json) } },
      kind === null ? undefined : { principal: { kind }, signal: new AbortController().signal })
    return { status, ...body }
  }
  const run = (agent, input) => redeem(issue(agent, input))
  return { calls, events, run, issue, redeem, close: () => { while (disposers.length) disposers.pop()() } }
}

test('candidate notifications are passive; explicit review opens a fresh session without inheriting history', async () => {
  const { calls, events, run, close } = setup({ workspaceRegistry: { list: () => [{ id: 'ws', sessionIds: ['existing'] }] } })
  const agent = source()
  events.get('research/candidate')({ agent, url: 'https://github.com/alice/demo/issues/1?secret=removed' })
  events.get('research/candidate')({ agent: source(), url: 'https://github.com/bob/demo' })
  assert.deepEqual(calls, [])
  assert.deepEqual(await run(agent, ' 【深入了解插件】 demo'), { status: 200, sessionId: fresh })
  assert.deepEqual(calls[0], ['create', { workspaceId: 'ws' }])
  const request = calls[1][1]
  assert.equal(request.sessionId, fresh)
  assert.equal(request.mode, 'queue')
  assert.match(request.content[0].text, /https:\/\/github\.com\/alice\/demo/)
  assert.match(request.content[0].text, /代码.*DSH 交互.*Token/s)
  assert.doesNotMatch(request.content[0].text, /bob|secret|issues/)
  close()
  assert.equal(events.size, 0)
})

test('successful DSH plugin searches record candidates without enabling research or touching other searches', async () => {
  const { events, calls, run } = setup()
  const agent = source()
  const observe = events.get('tools/result')
  const exec = { agent, name: 'web_search', arguments: { queries: ['DeepSeek Harness 插件 GitHub'] } }
  const result = url => ({ isError: false, value: { sources: [{ url }] } })
  observe({ ...exec, arguments: { queries: ['DeepSeek Harness', 'VS Code plugin'] } }, result('https://github.com/unrelated/demo'))
  observe(exec, { ...result('https://github.com/failed/demo'), isError: true })
  observe(exec, result('https://github.com/actual/demo'))
  assert.deepEqual(calls, [])
  assert.equal((await run(agent, 'demo')).status, 200)
  assert.match(calls[1][1].content[0].text, /github\.com\/actual\/demo/)
})

test('settled install is passive; current installed version wins over candidate or stale event', async () => {
  const { events, calls, run } = setup({ pluginManager: { listBundles: async () => [{ name: 'demo', installed: true, version: '1.2.3' }] } })
  const agent = source()
  events.get('research/candidate')({ agent, url: 'https://github.com/unrelated/demo' })
  events.get('plugin-manager/operation')({ phase: 'settled', reason: 'install', stage: 'enable', application: 'applied', target: 'demo', version: '1.0.0' })
  assert.deepEqual(calls, [])
  await run(agent, ' demo')
  const text = calls[1][1].content[0].text
  assert.match(text, /"installed":true,"version":"1\.2\.3"/)
  assert.doesNotMatch(text, /unrelated|1\.0\.0/)
})

test('only successful installation observations are retained and no automatic review is launched', async () => {
  const { events, calls, run } = setup()
  const observe = events.get('plugin-manager/operation')
  const install = { reason: 'install', phase: 'settled', target: 'demo', version: '1.2.3' }
  observe({ ...install, application: 'restart-required', stage: 'enable' })
  observe({ ...install, application: 'failed', version: '2.0.0' })
  assert.equal(calls.length, 0)
  await run(source(), ' demo')
  assert.match(calls[1][1].content[0].text, /"lastObservedInstall":"1\.2\.3"/)
})

test('ambiguous candidates do not launch; only owner same-origin can redeem a ticket once', async () => {
  const { events, calls, run, issue, redeem } = setup()
  const agent = source()
  for (const owner of ['alice', 'bob']) events.get('research/candidate')({ agent, url: `https://github.com/${owner}/demo` })
  assert.equal((await run(agent, 'demo')).status, 400)
  const ticket = issue(agent, 'https://github.com/alice/demo')
  assert.equal((await redeem(ticket, 'guest')).status, 403)
  assert.equal((await redeem(ticket, 'owner', 'cross-site')).status, 403)
  assert.deepEqual(calls, [])
  assert.equal((await redeem(ticket)).status, 200)
  assert.equal((await redeem(ticket)).status, 410)
})

test('locators are bounded, normalized, and candidate cache evicts old records', () => {
  assert.equal(parseTarget('https://github.com.example/a/b'), undefined)
  assert.equal(parseTarget('https://user@github.com/a/b'), undefined)
  assert.equal(parseTarget('example/../../secret'), undefined)
  assert.deepEqual(parseTarget('@scope/name'), { name: '@scope/name' })
  const cache = createCandidateIndex(1)
  cache.record(parseTarget('https://github.com/a/old.git'))
  cache.record(parseTarget('https://github.com/a/new'))
  assert.deepEqual(cache.find({ name: 'old' }), { name: 'old' })
})

test('without Fetch Metadata the owner and valid command receipt are still mandatory', async () => {
  const { calls, issue, redeem } = setup()
  const ticket = issue(source(), 'demo')
  assert.equal((await redeem(ticket, null, null)).status, 403)
  assert.equal((await redeem(ticket, 'guest', null)).status, 403)
  assert.equal((await redeem({ kind: 'success', text: 'no ticket' }, 'owner', null)).status, 410)
  assert.equal((await redeem(ticket, 'owner', 'same-site')).status, 403)
  assert.deepEqual(calls, [])
  assert.equal((await redeem(ticket, 'owner', null)).status, 200)
  assert.equal((await redeem(ticket, 'owner', null)).status, 410)
})

test('only the submitting client redeems a valid command receipt and navigates after success', async () => {
  let listener, opened, plugin
  const src = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const valid = '12345678-1234-1234-1234-123456789abc'
  vm.runInNewContext(src, { window: { __ModuleLoader__: { load: module => { plugin = module.factory() } } },
    fetch: async (url, options) => {
      assert.equal(url, '/api/dsh-plugin-in/start')
      assert.equal(options.method, 'POST')
      assert.equal(options.mode, 'same-origin')
      assert.equal(options.credentials, 'same-origin')
      assert.equal(options.redirect, 'error')
      assert.equal(options.headers['X-DSH-Plugin-In'], valid)
      return { ok: true, json: async () => ({ sessionId: fresh }) }
    } })
  plugin.apply({ effect: hook => hook(), on: (name, fn) => { assert.equal(name, 'command/executed'); listener = fn },
    uiWorkspace: { openSession: id => { opened = id } } })
  listener('old', 'other', { kind: 'success', text: `研读请求：${valid}` })
  listener('old', 'plugin-in', { kind: 'error', text: `研读请求：${valid}` })
  assert.equal(opened, undefined)
  listener('old', 'plugin-in', { kind: 'success', text: `研读请求：${valid}` })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(opened, fresh)
})
