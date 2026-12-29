// SecureHttp 请求登记与线程池的 JVM 单测。
//
// 覆盖任务 C 的并发/取消边界：
// - 同一 requestId 不能登记两次（JS 回绕/热重载撞号时拒绝，而不是覆盖）；
// - 取消 A 不影响 B；取消只标记、不删除登记，任务线程负责清理；
// - 快速完成 / 失败后再次登记同一 ID 都能成功（不残留 inFlight）；
// - 登记表有容量上限；
// - 线程池有界：并发不超过 6、队列 32，超限抛 RejectedExecutionException。
package expo.modules.securehttp

import java.util.concurrent.CountDownLatch
import java.util.concurrent.FutureTask
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class InFlightRegistryTest {
  private val registry = InFlightRegistry(capacity = 4)

  @Test
  fun `register assigns distinct slots`() {
    val first = registry.register(1)
    val second = registry.register(2)
    assertNotNull(first)
    assertNotNull(second)
    assertFalse(first === second)
    assertEquals(2, registry.size())
  }

  @Test
  fun `duplicate request id is rejected without touching existing slot`() {
    val first = registry.register(7)
    assertNotNull(first)
    assertNull(registry.register(7))
    assertSame(first, registry.get(7))
    assertEquals(1, registry.size())
  }

  @Test
  fun `cancel marks only the target request`() {
    val a = registry.register(11)!!
    val b = registry.register(12)!!

    val cancelled = registry.cancel(11)
    assertSame(a, cancelled)
    assertTrue(a.cancelled)
    assertFalse(b.cancelled)
    // 取消后 B 仍在登记表内，可以继续完成
    assertNotNull(registry.get(12))
  }

  @Test
  fun `cancel unknown id is a no-op`() {
    registry.register(21)
    assertNull(registry.cancel(999))
    assertEquals(1, registry.size())
  }

  @Test
  fun `completion removes the slot even after cancel`() {
    val slot = registry.register(31)!!
    registry.cancel(31)
    assertTrue(registry.contains(31))
    registry.complete(31, slot)
    assertFalse(registry.contains(31))
    assertEquals(0, registry.size())
  }

  @Test
  fun `queued cancel runs cleanup without waiting for workers`() {
    val executor = SecureHttpExecutors.create()
    val started = CountDownLatch(SecureHttpExecutors.MAX_WORKERS)
    val release = CountDownLatch(1)
    try {
      repeat(SecureHttpExecutors.MAX_WORKERS) {
        executor.execute { started.countDown(); release.await() }
      }
      assertTrue(started.await(5, TimeUnit.SECONDS))
      val slot = registry.register(71)!!
      val work = FutureTask({
        try { assertTrue(slot.cancelled); assertFalse(slot.started) }
        finally { registry.complete(71, slot) }
      }, Unit)
      slot.future = work
      executor.execute(work)
      assertTrue(executor.queue.contains(work))
      registry.cancel(71)!!.cancelWork(executor)
      work.get(1, TimeUnit.SECONDS)
      assertFalse(executor.queue.contains(work))
      assertFalse(registry.contains(71))
      assertNotNull(registry.register(71))
    } finally {
      release.countDown()
      executor.shutdownNow()
    }
  }

  @Test
  fun `cancel before submit preserves callable cleanup`() {
    val executor = SecureHttpExecutors.create()
    try {
      val slot = registry.register(72)!!
      val work = FutureTask({
        try { assertTrue(slot.cancelled); assertFalse(slot.started) }
        finally { registry.complete(72, slot) }
      }, Unit)
      slot.future = work
      registry.cancel(72)!!.cancelWork(executor)
      assertFalse(work.isCancelled)
      executor.execute(work)
      work.get(1, TimeUnit.SECONDS)
      assertFalse(registry.contains(72))
    } finally {
      executor.shutdownNow()
    }
  }

  @Test
  fun `same id can be reused after completion`() {
    val first = registry.register(41)!!
    registry.complete(41, first)
    val second = registry.register(41)
    assertNotNull(second)
    assertFalse(first === second)
  }

  @Test
  fun `stale completion does not remove a newer registration`() {
    val old = registry.register(51)!!
    registry.complete(51, old)
    val fresh = registry.register(51)!!
    // 旧任务迟到的 finally 不能把新登记删掉
    registry.complete(51, old)
    assertSame(fresh, registry.get(51))
  }

  @Test
  fun `capacity is enforced`() {
    repeat(4) { index -> assertNotNull(registry.register(100 + index)) }
    assertNull(registry.register(200))
    assertEquals(4, registry.size())
  }
}

class SecureHttpExecutorsTest {
  private var executor = SecureHttpExecutors.create()

  @After
  fun tearDown() {
    executor.shutdownNow()
  }

  @Test
  fun `pool is bounded`() {
    assertEquals(SecureHttpExecutors.MAX_WORKERS, executor.maximumPoolSize)
    assertEquals(SecureHttpExecutors.MAX_WORKERS, executor.corePoolSize)
    assertEquals(SecureHttpExecutors.QUEUE_CAPACITY, executor.queue.remainingCapacity())
    assertTrue(executor.allowsCoreThreadTimeOut())
  }

  @Test
  fun `burst above capacity is rejected instead of spawning threads`() {
    val started = CountDownLatch(SecureHttpExecutors.MAX_WORKERS)
    val release = CountDownLatch(1)

    repeat(SecureHttpExecutors.MAX_WORKERS) {
      executor.execute {
        started.countDown()
        release.await()
      }
    }
    assertTrue(started.await(5, TimeUnit.SECONDS))

    var rejected = 0
    val extra = SecureHttpExecutors.QUEUE_CAPACITY + 10
    repeat(extra) {
      try {
        executor.execute { release.await() }
      } catch (_: RejectedExecutionException) {
        rejected += 1
      }
    }
    assertEquals(10, rejected)
    assertTrue(executor.poolSize <= SecureHttpExecutors.MAX_WORKERS)

    release.countDown()
  }
}
