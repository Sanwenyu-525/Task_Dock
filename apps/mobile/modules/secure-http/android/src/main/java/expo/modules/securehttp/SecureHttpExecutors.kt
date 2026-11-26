// 安全通道的 HTTP 工作线程池。
//
// 为什么不是 CachedThreadPool：它会为每个并发请求新建线程且不设上限，
// 异常客户端（或分块传输并发失控）可以无限创建线程，直接把进程拖垮。
//
// 取值依据：
// - 同步协议是串行的（pull → push → 再 pull），最多 1 个在途请求；
// - 文件互传按分块串行，单文件同一时刻只有 1 个分块请求；用户手动操作最多叠加
//   2～3 个客户端（同步 / 文件页 / 配对）；
// - 6 个工作线程足以覆盖「同步 + 文件上传 + 文件列表」的并发，再多的请求进入
//   有界队列（32）；队列也满时明确拒绝（E_BUSY），由调用方提示稍后重试。
package expo.modules.securehttp

import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

internal object SecureHttpExecutors {
  const val MAX_WORKERS = 6
  const val QUEUE_CAPACITY = 32
  private const val KEEP_ALIVE_SECONDS = 30L

  fun create(): ThreadPoolExecutor {
    val seq = AtomicInteger(1)
    val factory = ThreadFactory { runnable ->
      Thread(runnable, "secure-http-worker-${seq.getAndIncrement()}").apply {
        isDaemon = true
        priority = Thread.NORM_PRIORITY
      }
    }
    return ThreadPoolExecutor(
      // 核心线程数 = 上限：常见场景（同步 + 文件页 + 配对）最多 3 个并发，
      // 6 个核心线程让突发并发立即有工作线程可用，而不是先排队等扩容。
      MAX_WORKERS,
      MAX_WORKERS,
      KEEP_ALIVE_SECONDS,
      TimeUnit.SECONDS,
      LinkedBlockingQueue(QUEUE_CAPACITY),
      factory,
    ).apply {
      // 空闲 30s 回收，避免常驻线程；下次请求再按需创建。
      allowCoreThreadTimeOut(true)
    }
  }
}
