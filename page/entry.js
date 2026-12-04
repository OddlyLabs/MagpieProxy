// 入口页：只负责把同一个框带到工作台。
//
// 不做 fetch 探活：插件页可能以 file:// 加载（安全上下文），从它请求
// http://127.0.0.1 属于混合内容，浏览器会直接拦掉 —— 探活必然失败，页面会永远
// 停在「正在自动重试」上。打开插件页这一步本身已经让 magpie 调
// ZcodeEgressPlugin（ensureService），后台起来之后才会有这一页，所以拿到地址就
// 直接跳。只有「桥接 / 端口选项暂时拿不到」这类宿主侧问题才自己重试。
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
        status.textContent = "正在进入工作台…"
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
