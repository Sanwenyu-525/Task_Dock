// 系统文本转语音（Android TextToSpeech）的本地 Expo 模块。
//
// 设计边界：
// - 一次只朗读一个段落；开始新段落或用户停止时，旧 Promise 必须以 cancel 拒绝，
//   不能让 JS 状态机误以为旧段落正常读完。
// - 能力探测区分「无 TTS 服务 / 初始化失败 / 不支持中文」，JS 侧据此显示说明弹层，
//   不伪造朗读进度。
// - 不申请网络权限：是否离线取决于设备自带引擎；系统引擎不可用时只报告不可用。
package dev.taskdock.modules.texttospeech

import android.content.Context
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Locale

class TextToSpeechModule : Module() {
  private val main = android.os.Handler(android.os.Looper.getMainLooper())

  private var tts: TextToSpeech? = null
  private var initialized = false
  private var initAvailable = false
  private var initReason: String? = null
  private val initWaiters = mutableListOf<() -> Unit>()

  private var currentPromise: Promise? = null
  private var currentUtteranceId: String? = null

  override fun definition() = ModuleDefinition {
    Name("TextToSpeech")

    AsyncFunction("getCapabilitiesAsync") { promise: Promise ->
      main.post { capabilities(promise) }
    }

    AsyncFunction("speakAsync") { options: Map<String, Any?>, promise: Promise ->
      main.post { speak(options, promise) }
    }

    Function("stopSpeaking") {
      main.post { cancelCurrent("已停止朗读 (cancel)") }
    }
  }

  private fun capabilities(promise: Promise) {
    val context = appContext.reactContext
    if (context == null) {
      promise.resolve(unavailable("应用上下文不可用，请重启应用"))
      return
    }

    ensureInitialized(context) {
      promise.resolve(
        mapOf(
          "available" to initAvailable,
          "reason" to initReason,
          "language" to if (initAvailable) "zh-CN" else null,
          "sdkInt" to android.os.Build.VERSION.SDK_INT,
        ),
      )
    }
  }

  private fun speak(options: Map<String, Any?>, promise: Promise) {
    val context = appContext.reactContext
    if (context == null) {
      promise.reject("E_CONTEXT", "应用上下文不可用，请重启应用", null)
      return
    }

    val text = (options["text"] as? String)?.trim().orEmpty()
    if (text.isEmpty()) {
      promise.reject("E_EMPTY_TEXT", "当前段落没有可朗读的文字", null)
      return
    }

    val rate = (options["rate"] as? Number)?.toFloat()?.coerceIn(0.8f, 1.5f) ?: 1.0f

    ensureInitialized(context) {
      if (!initAvailable) {
        promise.reject("E_UNAVAILABLE", initReason ?: "系统 TTS 不可用", null)
        return@ensureInitialized
      }

      val engine = tts
      if (engine == null) {
        promise.reject("E_UNAVAILABLE", "系统 TTS 引擎初始化失败", null)
        return@ensureInitialized
      }

      // 新段落接管旧段落：旧调用按取消收敛，避免两个 onDone 竞争推进。
      cancelCurrent("已切换到新的朗读段落 (cancel)")

      val utteranceId = "taskdock-read-aloud-${System.nanoTime()}"
      currentPromise = promise
      currentUtteranceId = utteranceId

      engine.setSpeechRate(rate)
      engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {
          // 段内进度由 JS 按段推进；Android TTS 不提供稳定的逐字回调。
        }

        override fun onDone(utteranceId: String?) {
          main.post {
            if (utteranceId != currentUtteranceId) return@post
            resolveCurrent()
          }
        }

        @Deprecated("旧版回调；新版设备会走带 errorCode 的重载。")
        override fun onError(utteranceId: String?) {
          main.post {
            if (utteranceId != currentUtteranceId) return@post
            rejectCurrent("E_TTS_ERROR", "系统朗读失败，请稍后重试")
          }
        }

        override fun onError(utteranceId: String?, errorCode: Int) {
          main.post {
            if (utteranceId != currentUtteranceId) return@post
            rejectCurrent("E_TTS_ERROR", "系统朗读失败（$errorCode）")
          }
        }
      })

      val result = engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, utteranceId)
      if (result == TextToSpeech.ERROR) {
        rejectCurrent("E_SPEAK_FAILED", "无法启动系统朗读")
      }
    }
  }

  private fun ensureInitialized(context: Context, onReady: () -> Unit) {
    if (initialized) {
      onReady()
      return
    }
    initWaiters.add(onReady)
    if (tts != null) return

    val instance = try {
      TextToSpeech(context) { status ->
        initialized = true
        val engine = tts
        if (status == TextToSpeech.SUCCESS && engine != null) {
          val languageResult = engine.isLanguageAvailable(Locale.SIMPLIFIED_CHINESE)
          initAvailable = languageResult >= TextToSpeech.LANG_AVAILABLE
          initReason = if (initAvailable) {
            null
          } else {
            "系统 TTS 不支持中文语言，请在系统语音设置中安装中文语音包"
          }
          if (initAvailable) {
            engine.language = Locale.SIMPLIFIED_CHINESE
          }
        } else {
          initAvailable = false
          initReason = "这台设备没有可用的系统语音合成引擎，请在系统设置中安装语音引擎"
        }

        val waiters = initWaiters.toList()
        initWaiters.clear()
        waiters.forEach { it.invoke() }
      }
    } catch (error: Exception) {
      initialized = true
      initAvailable = false
      initReason = "无法初始化系统语音合成：${error.message ?: "未知错误"}"
      val waiters = initWaiters.toList()
      initWaiters.clear()
      waiters.forEach { it.invoke() }
      null
    }

    tts = instance
  }

  private fun resolveCurrent() {
    val promise = currentPromise
    currentPromise = null
    currentUtteranceId = null
    promise?.resolve(null)
  }

  private fun rejectCurrent(code: String, message: String) {
    val promise = currentPromise
    currentPromise = null
    currentUtteranceId = null
    promise?.reject(code, message, null)
  }

  private fun cancelCurrent(message: String) {
    val promise = currentPromise
    currentPromise = null
    currentUtteranceId = null
    try {
      tts?.stop()
    } catch (_: Exception) {
      // stop 失败不影响 Promise 收敛。
    }
    promise?.reject("E_CANCEL", message, null)
  }

  private fun unavailable(reason: String): Map<String, Any?> = mapOf(
    "available" to false,
    "reason" to reason,
    "language" to null,
    "sdkInt" to android.os.Build.VERSION.SDK_INT,
  )
}
