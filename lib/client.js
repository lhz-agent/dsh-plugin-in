if (typeof window !== 'undefined') window.__ModuleLoader__?.load({
  id: 'dsh-plugin-in',
  factory: () => ({
    name: 'dsh-plugin-in',
    inject: ['uiWorkspace', 'commandUi'],
    apply(ctx) {
      ctx.effect(() => ctx.on('command/executed', (_session, command, result) => {
        if (command !== 'plugin-in' || result?.kind !== 'success') return
        const id = /^研读请求：([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/u.exec(result.text)?.[1]
        if (!id) return
        void fetch('/api/dsh-plugin-in/start', { method: 'POST', mode: 'same-origin', credentials: 'same-origin',
          redirect: 'error', headers: { 'X-DSH-Plugin-In': id } }).then(async response => {
          const data = await response.json()
          if (!response.ok) throw new Error(data.error)
          if (/^session-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(data.sessionId)) {
            ctx.uiWorkspace.openSession(data.sessionId)
          }
        }).catch(error => window.alert(error.message || '未能打开研读对话。'))
      }), 'plugin-in.navigation')
    },
  }),
})
