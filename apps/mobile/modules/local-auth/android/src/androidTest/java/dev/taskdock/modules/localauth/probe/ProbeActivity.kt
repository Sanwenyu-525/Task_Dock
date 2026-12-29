package dev.taskdock.modules.localauth.probe

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import dev.taskdock.modules.localauth.DeviceCredentialPrompt

/**
 * M1 门禁真机 / AVD 验证用的最小宿主 Activity：只负责把系统确认凭据页的 resultCode 交回探针。
 * 不参与正式功能，不读取返回 Intent 内容。
 */
class ProbeActivity : Activity() {
  companion object {
    @Volatile
    var onCredentialResult: ((Int) -> Unit)? = null
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
  }

  fun launchCredential(intent: Intent, requestCode: Int) {
    startActivityForResult(intent, requestCode)
  }

  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode == DeviceCredentialPrompt.REQUEST_CODE) {
      onCredentialResult?.invoke(resultCode)
    }
  }
}