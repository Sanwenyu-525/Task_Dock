package dev.taskdock.modules.caststream

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionManager
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import java.io.Serializable

/** 拉起系统屏幕录制授权对话框的输入（本契约无参数）。 */
class ProjectionConsentInput : Serializable

/**
 * 授权结果：必须同时留下 `resultCode` 与 `Intent`，
 * 二者要原样回传给 `MediaProjectionManager.getMediaProjection()` 才拿得到采集通道。
 */
class ProjectionConsentResult(
  val granted: Boolean,
  val resultCode: Int,
  val data: Intent?
)

/**
 * `MediaProjectionManager.createScreenCaptureIntent()` 的 Expo 契约封装。
 *
 * 用契约而不是裸 `startActivityForResult`，好处是系统销毁 Activity 后回调仍能回到注册方
 * （`AppContextActivityResultRegistry` 负责保存 requestCode 与 input）。
 */
class ProjectionConsentContract :
  AppContextActivityResultContract<ProjectionConsentInput, ProjectionConsentResult> {

  override fun createIntent(context: Context, input: ProjectionConsentInput): Intent {
    val manager = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
    return manager.createScreenCaptureIntent()
  }

  override fun parseResult(
    input: ProjectionConsentInput,
    resultCode: Int,
    intent: Intent?
  ): ProjectionConsentResult {
    // 用户点了「取消」或系统拒绝：resultCode 不是 RESULT_OK，intent 也可能是 null。
    if (resultCode != Activity.RESULT_OK || intent == null) {
      return ProjectionConsentResult(granted = false, resultCode = resultCode, data = null)
    }
    return ProjectionConsentResult(granted = true, resultCode = resultCode, data = intent)
  }
}