import { randomUUID } from 'node:crypto'
import { createCandidateIndex, parseTarget, reviewPrompt } from './review.js'

const version = /^\d+\.\d+\.\d+(?:[-+][0-9a-zA-Z.+-]+)?$/
const pluginSearch = text => typeof text === 'string'
  && /\bdsh\b|deepseek[\s-]*harness/i.test(text)
  && /\b(?:plugins?|extensions?)\b|插件|扩展/i.test(text)

export function apply(ctx) {
  const searches = new WeakMap()
  const installs = new Map()
  const tickets = new Map()

  function recordCandidate({ agent, url } = {}) {
    if (!agent || typeof agent !== 'object') return
    const target = parseTarget(url)
    if (!target?.repository) return
    if (!searches.has(agent)) searches.set(agent, createCandidateIndex())
    searches.get(agent).record(target)
  }

  ctx.effect(() => ctx.on('research/candidate', recordCandidate), 'plugin-in.candidate')
  ctx.effect(() => ctx.on('tools/result', (exec, result) => {
    // Discovery must also work when the implementation research workflow is off.
    if (exec?.name !== 'web_search' || result?.isError !== false) return
    const queries = exec.arguments?.queries
    const sources = result.value?.sources
    if (!Array.isArray(queries) || !queries.length || !queries.every(pluginSearch) || !Array.isArray(sources)) return
    for (const source of sources.slice(0, 32)) recordCandidate({ agent: exec.agent, url: source?.url })
  }), 'plugin-in.search')

  ctx.effect(() => ctx.on('plugin-manager/operation', op => {
    if (op?.phase !== 'settled' || op.reason !== 'install' || op.errorCode
      || !['applied', 'restart-required', 'overridden'].includes(op.application)) return
    const target = parseTarget(op.target)
    if (!target || target.repository) return
    installs.delete(target.name)
    installs.set(target.name, version.test(op.version ?? '') ? op.version : null)
    if (installs.size > 32) installs.delete(installs.keys().next().value)
  }), 'plugin-in.install')

  ctx.inject(['commands', 'sessionController', 'webServer'], owner => {
    owner.effect(() => () => tickets.clear(), 'plugin-in.tickets')
    owner.effect(() => owner.commands.register({
      name: 'plugin-in',
      description: '在新对话只读研读 DSH 插件',
      input: { hint: '包名或 GitHub 仓库 URL' },
      recordInput: false,
      handler: ({ agent, rawInput, attachments }) => {
        const query = parseTarget(rawInput.trim().replace(/^(?:【深入了解插件】|深入了解\s*插件)\s*/u, ''))
        if (!query || attachments?.length) return { kind: 'error', text: '用法：/plugin-in <包名或 GitHub 仓库 URL>（不带附件）。' }
        const ticket = randomUUID()
        tickets.set(ticket, { agent, query, until: Date.now() + 30_000 })
        if (tickets.size > 32) tickets.delete(tickets.keys().next().value)
        return { kind: 'success', text: `研读请求：${ticket}` }
      },
    }), 'plugin-in.command')

    owner.effect(() => owner.webServer.register({
      kind: 'exact', path: '/api/dsh-plugin-in/start', auth: 'required',
      async handler(req, res, peer) {
        const send = (status, data) => {
          if (res.destroyed) return
          res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify(data))
        }
        if (req.method !== 'POST') return send(405, { error: '需要 POST。' })
        if (peer?.principal?.kind !== 'owner') {
          return send(403, { error: '仅接受当前 DSH 界面所有者发起的研读请求。' })
        }
        // Desktop's carrier may omit Fetch Metadata. It is a supplementary check,
        // not an identity signal. An authenticated owner must still present the
        // unguessable, one-use command ticket in a non-simple request header.
        const site = req.headers['sec-fetch-site']
        if (site !== undefined && site !== 'same-origin') {
          return send(403, { error: '研读请求不能从其他来源发起。' })
        }
        const ticket = req.headers['x-dsh-plugin-in']
        if (typeof ticket !== 'string') return send(410, { error: '请求已过期，请重新运行 /plugin-in。' })
        const pending = tickets.get(ticket)
        if (!pending || pending.until < Date.now()) return send(410, { error: '请求已过期，请重新运行 /plugin-in。' })
        tickets.delete(ticket)
        const { agent, query } = pending
        let target = query
        // The installed inventory is authoritative and queried only at explicit review time.
        const manager = owner.get?.('pluginManager')
        if (manager && !query.repository) {
          try {
            const installed = (await manager.listBundles()).find(bundle => bundle.name === query.name && bundle.installed)
            if (installed) target = { ...target, installed: true, ...(version.test(installed.version ?? '') && { version: installed.version }) }
          } catch { /* Review can still locate the source without this hint. */ }
        }
        if (!target.installed) {
          try { target = searches.get(agent)?.find(query) ?? query }
          catch (error) { return send(400, { error: error.message }) }
        }
        if (!target.repository && !target.installed && installs.has(target.name)) {
          target = { ...target, lastObservedInstall: installs.get(target.name) ?? true }
        }
        let created
        try {
          const signal = peer.signal
          signal.throwIfAborted()
          const workspace = owner.get?.('workspaceRegistry')?.list().find(w => w.sessionIds.includes(agent.id))?.id
          const cwd = owner.get?.('workingDirectory')?.get(agent.session) ?? agent.session.header.cwd
          created = await owner.sessionController.create(workspace ? { workspaceId: workspace } : cwd ? { cwd } : {})
          const result = await owner.sessionController.prompt({ requestId: randomUUID(), sessionId: created.sessionId,
            mode: 'queue', content: [{ type: 'text', text: reviewPrompt(target) }] }, signal)
          if (!result?.accepted) throw new Error('not accepted')
          return send(200, { sessionId: created.sessionId })
        } catch {
          return send(500, { error: created ? `新对话 ${created.sessionId} 已创建，但任务未提交。` : '未能创建研读对话。' })
        }
      },
    }), 'plugin-in.start')
  })
}
