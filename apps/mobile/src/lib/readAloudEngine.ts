// 阅读页使用的 TTS JS 封装。实现位于本地 Expo 模块，保持与 speech-recognition 相同的目录边界。
export {
  getReadAloudCapabilities,
  readAloudEnginePresent,
  speakParagraph,
  stopReadAloud,
  type TtsCapabilities,
} from "../../modules/text-to-speech";
