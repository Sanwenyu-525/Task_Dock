// 在途请求登记表：把「注册 → 取消 → 完成清理」从 HTTP 逻辑里拆出来，
// 使并发/取消语义可以在 JVM 单测里直接验证，不依赖 Android 运行时。
//
// 关键约束（对应 docs/mobile/12-transport-security.md 的请求生命周期）：
// - 先 register 再提交任务：取消只可能发生在注册之后，不存在「找不到 ID 就静默放过」；
// - 同一个 requestId 不允许登记两次：JS 侧回绕/热重载撞号时拒绝新请求，绝不覆盖或
//   取消另一个在途请求；
// - complete 必须在 finally 里调用：快速完成、失败、取消都走同一条清理路径；
// - cancel 只标记所属 slot，不删除登记：任务线程清理前该 ID 仍被占用，
//   避免旧任务未结束时新请求复用同一 ID。
package expo.modules.securehttp

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.FutureTask
import java.util.concurrent.ThreadPoolExecutor
import javax.net.ssl.HttpsURLConnection

internal class InFlightSlot {
  @Volatile
  var cancelled: Boolean = false

  @Volatile
  var future: FutureTask<*>? = null

  @Volatile
  var started: Boolean = false

  @Volatile
  var connection: HttpsURLConnection? = null

  /** Cancellation must never prevent the task body/finally from running. */
  fun cancelWork(executor: ThreadPoolExecutor) {
    val work = future ?: return
    if (executor.remove(work)) {
      // 已从队列取出，没有工作线程能执行此任务；运行已取消分支，仅拒绝 Promise 并清理。
      work.run()
    } else if (started) {
      // Only interrupt a task already inside its body. FutureTask.cancel on a queued/pre-submit
      // task would skip the body entirely and leak the registry slot and unresolved Promise.
      work.cancel(true)
    }
    // If submission has not happened yet, cancelled remains true; the first body check rejects.
  }
}

internal class InFlightRegistry(private val capacity: Int = DEFAULT_CAPACITY) {
  private val slots = ConcurrentHashMap<Int, InFlightSlot>()

  /** 登记一个新请求；ID 已存在或登记表已满时返回 null（调用方必须拒绝该请求）。 */
  fun register(requestId: Int): InFlightSlot? {
    if (slots.size >= capacity) return null
    val slot = InFlightSlot()
    return if (slots.putIfAbsent(requestId, slot) == null) slot else null
  }

  fun get(requestId: Int): InFlightSlot? = slots[requestId]

  /** 标记取消并返回所属 slot；未登记的 ID（已清理/从未登记）返回 null。 */
  fun cancel(requestId: Int): InFlightSlot? {
    val slot = slots[requestId] ?: return null
    slot.cancelled = true
    return slot
  }

  /** 任务结束时清理；只有仍指向同一 slot 时才移除，避免误删同 ID 的新登记。 */
  fun complete(requestId: Int, slot: InFlightSlot) {
    slots.remove(requestId, slot)
  }

  fun size(): Int = slots.size

  fun contains(requestId: Int): Boolean = slots.containsKey(requestId)

  companion object {
    /** 同时在途的请求上限（防御异常客户端无限占用内存）。 */
    const val DEFAULT_CAPACITY = 64
  }
}
