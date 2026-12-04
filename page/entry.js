// 入口页：只负责把同一个框带到工作台。
//
// 两条底线：
// 1. 不做 fetch 探活。插件页可能以 file:// 加载（安全上下文），从它请求
//    http://127.0.0.1 属于混合内容，浏览器直接拦掉，探了一律失败。
// 2. 永远不停在入口页。最多试 3 次，拿不到桥接或 port 选项就直接跳默认端口 ——
//    工作台自己会重连，入口页卡在「重试」上则是死路。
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
    // 最多试 3 次，之后无论如何都跳一次：入口页永远不停在「正在重试」上。
    // 拿不到宿主桥接时也直接跳默认端口 —— 在普通浏览器里打开同样是能用的。
    for (let attempt = 1; ; attempt++) {
      try {
        if (!window.magpie) {
          // 不是从 magpie 打开的（普通浏览器 / 双击 html）：直接去默认端口，能用就用
          target = "http://127.0.0.1:3468/"
          status.textContent = "正在进入工作台…"
          open()
          return
        }
        await Promise.race([window.magpie.ready, pause(4000).then(() => { throw new Error("页面桥接还没有响应") })])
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
        if (attempt >= 3) {
          // 最后一次尝试：跳过宿主，直接去默认端口。宁可让工作台自己报连接问题，
          // 也不能把用户永远留在入口页的重试循环里。
          target = target || "http://127.0.0.1:3468/"
          status.textContent = "正在进入工作台…"
          open()
          return
        }
        status.textContent = `${error.message}，正在重试（第 ${attempt} 次）…`
        await pause(800 * attempt)
      }
    }
  })()
})()
