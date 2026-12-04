// 入口页：只负责把同一个框带到工作台。
// 后台还没起来就自己重试，不提示用户运行 Open.cmd 或点按钮 —— 打开插件页这一步
// 本身就会让 magpie 调 ZcodeEgressPlugin（ensureService），后台起来后自动进去。
(() => {
  const status = document.getElementById("entry-status")
  let target = "", action = null, navigating = false
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  window.magpie?.onAction?.((event) => {
    if (event?.id === "open-egress") action = { id: event.id, provider: { id: String(event.provider?.id || "").slice(0, 160) } }
  })
  const open = () => {
    if (!target || navigating) return
    navigating = true
    location.replace(target + (action ? "#action=" + encodeURIComponent(JSON.stringify(action)) : ""))
  }
  // no-cors：只要知道「这个端口有人应答」，不需要读响应体，也就不受跨域限制。
  const reachable = async (url) => {
    try { await fetch(url, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(2500) }); return true } catch { return false }
  }
  ;(async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        if (!window.magpie) throw new Error("请从 magpie 中打开出口管家")
        await Promise.race([window.magpie.ready, pause(10_000).then(() => { throw new Error("页面桥接还没有响应") })])
        const options = await window.magpie.options.get()
        const port = Number(options?.port || 3468)
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("插件 port 选项无效")
        target = window.magpie.service || `http://127.0.0.1:${port}/`
        if (!target.endsWith("/")) target += "/"
        status.textContent = "正在启动工作台…"
        if (!await reachable(target)) throw new Error("后台服务正在启动")
        // 宿主的供应商菜单动作在 hello 之后补发，等它到了再跳走
        await pause(120)
        open()
        return
      } catch (error) {
        status.textContent = `${error.message}，正在自动重试（第 ${attempt} 次）…`
        await pause(Math.min(800 * attempt, 5000))
      }
    }
  })()
})()
