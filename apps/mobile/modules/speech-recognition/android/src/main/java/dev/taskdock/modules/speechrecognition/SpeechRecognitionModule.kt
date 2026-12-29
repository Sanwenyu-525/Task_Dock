// 系统语音识别（Android SpeechRecognizer）的本地 Expo 模块。
//
// 为什么用系统能力而不是自带模型：仓库里没有任何 ASR 依赖，引入 whisper.cpp/onnxruntime
// 会让 APK 体积增加几十 MB 且要处理模型下载；而 Android 13+ 提供了
// `createOnDeviceSpeechRecognizer`，识别在本机完成、不联网。因此这里只做「桥梁」：
// 把系统识别的回调整理成一次一 Promise 的调用，并如实报告「是否真的离线」。
//
// 设计边界：
// - 一次只允许一个识别会话；重复调用直接拒绝，不排队（排队会出现两路抢麦克风）；
// - 与 MediaRecorder 互斥：SpeechRecognizer 自己占用麦克风，录音期间调用会失败，
//   互斥由 JS 侧保证（进入识别前先停止录音），原生侧只报错不静默；
// - 不写日志、不落盘：识别文本只回传给 JS；需要留存请走 voice-recorder 录音；
// - 失败必须分原因：网络、无匹配、识别包未安装、权限缺失给不同 code，
//   JS 侧据此决定「提示换录音」还是「让用户再说一次」。
package dev.taskdock.modules.speechrecognition

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.speech.RecognitionListener
import android.util.Log
import android.speech.RecognitionService
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SpeechRecognitionModule : Module() {
  /** SpeechRecognizer 只能在创建它的主线程上调用；JS 线程一律 post 回主线程。 */
  private val main = Handler(Looper.getMainLooper())

  private val tag = "TaskDockSpeech"

  private var recognizer: SpeechRecognizer? = null
  private var pending: Promise? = null
  private var finished = true
  private var onDevice = false

  // 真机诊断：仅写 logcat（不写文件、不上传），用于定位“无音频/无 partial/错误码”。
  private var sessionId = 0
  private var partialCount = 0
  private var lastRmsLogAt = 0L

  private val timeout = Runnable {
    Log.w(tag, "session=$sessionId native timeout")
    finishWithError("timeout", "识别超时，请缩短一次说话的长度后重试")
  }

  private val listener = object : RecognitionListener {
    override fun onReadyForSpeech(params: Bundle?) {
      Log.i(tag, "session=$sessionId onReadyForSpeech")
      emitState("ready")
    }

    override fun onBeginningOfSpeech() {
      Log.i(tag, "session=$sessionId onBeginningOfSpeech")
      emitState("speech")
    }

    @Deprecated("接口保留，音量条在 JS 侧用动画替代")
    override fun onRmsChanged(rmsdB: Float) {
      // 不回传音量；仅做节流诊断，用于确认麦克风是否真的采到声音。
      val now = System.currentTimeMillis()
      if (now - lastRmsLogAt >= 500) {
        lastRmsLogAt = now
        Log.d(tag, "session=$sessionId rms=$rmsdB")
      }
    }

    override fun onBufferReceived(buffer: ByteArray?) {
      // 系统分段音频，不使用。
    }

    override fun onEndOfSpeech() {
      Log.i(tag, "session=$sessionId onEndOfSpeech partialCount=$partialCount")
      emitState("processing")
    }

    override fun onError(error: Int) {
      Log.w(
        tag,
        "session=$sessionId onError code=$error mapped=${codeOf(error)} " +
          "partialCount=$partialCount",
      )
      finishWithError(codeOf(error), messageOf(error))
    }

    override fun onResults(results: Bundle?) {
      val text = bestText(results)
      Log.i(
        tag,
        "session=$sessionId onResults len=${text.length} partialCount=$partialCount " +
          "text=${text.take(80)}",
      )
      if (text.isEmpty()) {
        finishWithError("no-match", "没有识别出内容，请靠近麦克风再说一次")
      } else {
        finishWithText(text)
      }
    }

    override fun onPartialResults(partialResults: Bundle?) {
      val text = bestText(partialResults)
      partialCount += 1
      Log.d(
        tag,
        "session=$sessionId onPartialResults #$partialCount len=${text.length} " +
          "text=${text.take(80)}",
      )
      if (text.isNotEmpty()) {
        sendEvent("onSpeechPartial", Bundle().apply { putString("text", text) })
      }
    }

    override fun onEvent(eventType: Int, params: Bundle?) {
      // 保留扩展事件，不消费。
    }
  }

  override fun definition() = ModuleDefinition {
    Name("SpeechRecognition")

    Events("onSpeechPartial", "onSpeechState")

    // 能力探测：available 为 false 时 JS 侧不显示「语音转文字」，而不是让用户点了才失败。
    AsyncFunction("getCapabilitiesAsync") {
      capabilities()
    }

    // 一次识别 = 一次调用：Promise 在拿到最终文本或错误时结束。
    AsyncFunction("listenAsync") { options: Map<String, Any?>, promise: Promise ->
      main.post { startListening(options, promise) }
    }

    // 用户点「说完了」：stopListening 之后系统仍会回调 onResults，
    // 已识别的部分不会丢；超时/无匹配才走 reject。
    Function("stopListening") {
      main.post {
        Log.i(tag, "session=$sessionId stopListening requested")
        recognizer?.stopListening()
      }
    }

    // 用户点「取消」：立即结束并销毁，丢弃未完成的结果。
    Function("cancelListening") {
      main.post {
        Log.i(tag, "session=$sessionId cancelListening requested")
        finishWithError("cancelled", "已取消语音识别")
      }
    }

    // 打开「系统语音识别服务」所属应用的详情/权限页（不是 TaskDock 自己的设置页）。
    // 包名缺失或无法拉起时 resolve(false)，由 JS 侧降级为手动路径提示。
    AsyncFunction("openAppSettingsAsync") { packageName: String, promise: Promise ->
      main.post {
        val context = appContext.reactContext
        if (context == null || packageName.isBlank()) {
          promise.resolve(false)
          return@post
        }
        val intent = Intent(
          Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
          Uri.parse("package:$packageName"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val launched = runCatching { context.startActivity(intent) }.isSuccess
        promise.resolve(launched)
      }
    }
  }

  private fun capabilities(): Map<String, Any?> {
    val context = appContext.reactContext
      ?: return mapOf(
        "available" to false,
        "onDevice" to false,
        "permission" to false,
        "sdkInt" to Build.VERSION.SDK_INT,
        "servicePackage" to null,
        "reason" to "应用上下文不可用，请重启应用",
      )
    val available = runCatching { SpeechRecognizer.isRecognitionAvailable(context) }.getOrDefault(false)
    val onDeviceAvailable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }.getOrDefault(false)
    } else {
      false
    }
    val permission = hasAudioPermission(context)
    // 联网标准识别是默认路径，因此“不支持离线”不再作为不可用原因；
    // 只有完全没有识别服务或缺少麦克风权限时才阻断。
    val reason = when {
      !available -> "这台设备没有可用的语音识别服务（部分机型需先在系统里安装语音服务）"
      !permission -> "缺少麦克风权限，无法语音识别"
      else -> null
    }
    return mapOf(
      "available" to available,
      "onDevice" to onDeviceAvailable,
      "permission" to permission,
      "sdkInt" to Build.VERSION.SDK_INT,
      "servicePackage" to resolveServicePackage(context),
      "reason" to reason,
    )
  }

  /**
   * 当前系统语音识别服务的应用包名。
   * 优先读默认语音服务组件（如 com.vivo.ai.copilot/.framework.wakeup.CopilotRecognitionService），
   * 读不到时回退到查询 RecognitionService 的第一个服务；都没有则 null。
   */
  private fun resolveServicePackage(context: Context): String? {
    runCatching {
      val flattened = Settings.Secure.getString(
        context.contentResolver,
        "voice_recognition_service",
      )
      ComponentName.unflattenFromString(flattened)?.packageName
    }.getOrNull()?.takeIf { it.isNotBlank() }?.let { return it }

    return runCatching {
      val intent = Intent(RecognitionService.SERVICE_INTERFACE)
      context.packageManager.queryIntentServices(intent, 0)
        .firstOrNull()
        ?.serviceInfo
        ?.packageName
    }.getOrNull()?.takeIf { it.isNotBlank() }
  }

  private fun startListening(options: Map<String, Any?>, promise: Promise) {
    val context = appContext.reactContext
    if (context == null) {
      promise.reject("E_CONTEXT", "应用上下文不可用，请重启应用", null)
      return
    }
    if (!finished) {
      promise.reject("E_BUSY", "已有一次语音识别正在进行，请先说完或取消", null)
      return
    }
    if (!hasAudioPermission(context)) {
      promise.reject("E_PERMISSION", "没有麦克风权限，请在系统设置中允许 TaskDock 使用麦克风", null)
      return
    }
    if (!runCatching { SpeechRecognizer.isRecognitionAvailable(context) }.getOrDefault(false)) {
      promise.reject("E_UNAVAILABLE", "这台设备没有可用的语音识别服务，可以改用录音保存", null)
      return
    }

    val language = (options["language"] as? String)?.trim().takeUnless { it.isNullOrEmpty() } ?: "zh-CN"
    // 默认不强制离线：部分厂商（如 vivo）的离线识别服务在 EXTRA_PREFER_OFFLINE /
    // createOnDeviceSpeechRecognizer 下不回调 partial 或直接无结果。
    // 只有调用方显式要求且设备确实支持时才走本机识别。
    val preferOnDevice = options["preferOnDevice"] as? Boolean ?: false
    val maxDurationMs = ((options["maxDurationMs"] as? Number)?.toLong() ?: 60_000L)
      .coerceIn(5_000L, 180_000L)
    val wantOnDevice = preferOnDevice &&
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }.getOrDefault(false)

    sessionId += 1
    partialCount = 0
    lastRmsLogAt = 0L
    Log.i(
      tag,
      "session=$sessionId start language=$language preferOnDevice=$preferOnDevice " +
        "wantOnDevice=$wantOnDevice sdk=${Build.VERSION.SDK_INT} " +
        "service=${resolveServicePackage(context)}",
    )

    val instance = try {
      if (wantOnDevice) {
        SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
      } else {
        SpeechRecognizer.createSpeechRecognizer(context)
      }
    } catch (error: Exception) {
      Log.e(tag, "session=$sessionId create failed", error)
      promise.reject("E_CREATE", "无法初始化语音识别：${error.message ?: "系统服务不可用"}", error)
      return
    }

    recognizer = instance
    pending = promise
    finished = false
    onDevice = wantOnDevice
    instance.setRecognitionListener(listener)

    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
      putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
      putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, language)
      putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
      // 仅在显式选择本机识别时携带离线 hint；标准联网识别不要强制 EXTRA_PREFER_OFFLINE。
      if (wantOnDevice) {
        putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
      }
      putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
    }

    try {
      instance.startListening(intent)
    } catch (error: Exception) {
      destroyRecognizer()
      pending = null
      finished = true
      promise.reject("E_START", "启动语音识别失败：${error.message ?: "请检查麦克风是否被其他应用占用"}", error)
      return
    }

    main.postDelayed(timeout, maxDurationMs)
    sendEvent(
      "onSpeechState",
      Bundle().apply {
        putString("state", "starting")
        putBoolean("onDevice", wantOnDevice)
        putString("language", language)
      },
    )
  }

  private fun emitState(state: String) {
    sendEvent("onSpeechState", Bundle().apply { putString("state", state) })
  }

  private fun finishWithText(text: String) {
    if (finished) return
    Log.i(tag, "session=$sessionId finishText len=${text.length} onDevice=$onDevice")
    val promise = pending
    pending = null
    finished = true
    main.removeCallbacks(timeout)
    destroyRecognizer()
    sendEvent(
      "onSpeechState",
      Bundle().apply {
        putString("state", "done")
        putBoolean("onDevice", onDevice)
      },
    )
    promise?.resolve(mapOf("text" to text, "onDevice" to onDevice))
  }

  private fun finishWithError(code: String, message: String) {
    if (finished) return
    Log.w(tag, "session=$sessionId finishError code=$code message=$message")
    val promise = pending
    pending = null
    finished = true
    main.removeCallbacks(timeout)
    destroyRecognizer()
    sendEvent("onSpeechState", Bundle().apply { putString("state", "error") })
    promise?.reject(code, message, null)
  }

  private fun destroyRecognizer() {
    val active = recognizer
    recognizer = null
    if (active != null) {
      try {
        active.destroy()
      } catch (_: Exception) {
        // 销毁失败不影响已回传的结果
      }
    }
  }

  private fun hasAudioPermission(context: Context): Boolean {
    return context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
      PackageManager.PERMISSION_GRANTED
  }

  private fun bestText(results: Bundle?): String {
    val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) ?: return ""
    return list.firstOrNull()?.trim().orEmpty()
  }

  private fun codeOf(error: Int): String = when (error) {
    SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "network-timeout"
    SpeechRecognizer.ERROR_NETWORK -> "network"
    SpeechRecognizer.ERROR_AUDIO -> "audio"
    SpeechRecognizer.ERROR_SERVER -> "server"
    SpeechRecognizer.ERROR_CLIENT -> "client"
    SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "speech-timeout"
    SpeechRecognizer.ERROR_NO_MATCH -> "no-match"
    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "busy"
    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission"
    SpeechRecognizer.ERROR_TOO_MANY_REQUESTS -> "too-many-requests"
    SpeechRecognizer.ERROR_SERVER_DISCONNECTED -> "server-disconnected"
    SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED -> "language-unsupported"
    SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "language-unavailable"
    else -> "unknown"
  }

  private fun messageOf(error: Int): String = when (error) {
    SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "语音识别网络超时，请检查网络后重试"
    SpeechRecognizer.ERROR_NETWORK -> "语音识别需要网络，当前网络不可用；可以改用录音保存"
    SpeechRecognizer.ERROR_AUDIO -> "麦克风读取失败，请检查是否被其他应用占用"
    SpeechRecognizer.ERROR_SERVER -> "系统语音服务返回错误，请稍后再试"
    SpeechRecognizer.ERROR_CLIENT -> "语音识别中断了，请再试一次"
    SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "没有听到声音，请靠近麦克风再说一次"
    SpeechRecognizer.ERROR_NO_MATCH -> "没有识别出内容，请再说一次"
    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "语音识别正忙，请稍后再试"
    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "缺少麦克风权限，请在系统设置中允许"
    SpeechRecognizer.ERROR_TOO_MANY_REQUESTS -> "请求过于频繁，请稍后再试"
    SpeechRecognizer.ERROR_SERVER_DISCONNECTED -> "与系统语音服务的连接断了，请再试一次"
    SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED -> "系统语音服务不支持中文识别，可以改用录音"
    SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "这台设备还没下载中文离线识别包，请先安装或改用录音"
    else -> "语音识别失败，请再试一次"
  }
}