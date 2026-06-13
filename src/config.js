/**
 * config.js — 全局配置文件
 *
 * 所有可调参数集中管理，禁止在业务代码中硬编码。
 * 修改配置只需改这个文件，无需搜索散落各处的魔法数字。
 *
 * @module config
 */

/**
 * 画布相关配置
 */
export const canvas = {
  /** 画布初始宽度 (px) */
  width: 1200,
  /** 画布初始高度 (px) */
  height: 700,
  /** 画布背景色 */
  backgroundColor: "#ffffff",
  /** 网格模式默认值 */
  gridModeEnabled: false,
};

/**
 * 语音识别配置
 */
export const speech = {
  /** 识别语言 */
  lang: "zh-CN",
  /** 是否持续监听（true = 不停，false = 说完一句自动停） */
  continuous: true,
  /** 单次识别静默超时 (ms) — 给用户足够的思考和缓冲时间 */
  silenceTimeout: 30000,
  /** 最大连续识别失败次数，超过后自动降级到文本输入 */
  maxRetries: 3,
  /** 浏览器不支持时的提示文本 */
  unsupportedMessage:
    "您的浏览器不支持语音识别，请使用 Chrome 浏览器或切换到文本输入模式。",
  /** 麦克风权限被拒时的提示 */
  permissionDeniedMessage:
    "麦克风权限被拒绝，请在浏览器设置中允许麦克风访问，或切换到文本输入模式。",
};

/**
 * 绘图默认样式配置
 */
export const drawing = {
  /** 默认描边颜色 */
  defaultStrokeColor: "#1e1e1e",
  /** 默认背景/填充颜色 */
  defaultBackgroundColor: "transparent",
  /** 默认字体大小 */
  defaultFontSize: 20,
  /** 默认字体族 */
  defaultFontFamily: 1, // Virgil
  /** 默认描边宽度 */
  defaultStrokeWidth: 2,
  /** 默认填充样式 */
  defaultFillStyle: "hachure",
  /** 默认粗糙度 */
  defaultRoughness: 1,
  /** 默认透明度 */
  defaultOpacity: 100,
  /** 元素间距 (用于复合指令中自动排列) */
  elementSpacing: 50,
};

/**
 * NLU / 指令解析配置
 */
export const nlp = {
  /** 解析器类型: "local" = 本地规则, "llm" = 大模型（需 /v1/chat/completions 权限） */
  provider: "llm",
  /** 简单指令先用本地解析，成功(>=2条命令)则跳过 LLM */
  localFirst: true,
  /** LLM API 地址 — 七牛云 AI 代理，OpenAI 兼容 */
  llmEndpoint: "https://api.qnaigc.com/v1/chat/completions",
  /** 模型名 — 用你可用的模型 (见 /api/image/models 返回的列表) */
  llmModel: "deepseek/deepseek-v4-pro",
  /** 请求超时 (ms) */
  llmTimeout: 30000,
  /** LLM 不可用时自动降级到本地解析 */
  fallbackToLocal: true,
};

/**
 * UI 配置
 */
export const ui = {
  /** 命令历史最大显示条数 */
  maxHistoryItems: 10,
  /** 状态消息自动消失时间 (ms), 0 表示不自动消失 */
  toastDuration: 3000,
  /** 波形动画颜色 */
  waveformColor: "#5b5ef7",
  /** 语音按钮大小 (px) */
  micButtonSize: 56,
};

/**
 * 文生图配置
 */
export const imageGen = {
  /** 是否启用 AI 绘画 */
  enabled: true,
  /** 后端代理地址 */
  backendUrl: "/api/image/generate",
  /** 默认模型 — Agnes Image 2.1 Flash，同步接口 */
  defaultModel: "agnes-image-2.1-flash",
  /** 默认图片尺寸 */
  defaultSize: "1024x768",
  /** 请求超时 (ms) — 同步接口，120s 足够 */
  timeout: 120000,
  /** 插入画布时的默认宽度 */
  displayWidth: 400,
  /** 插入画布时的默认高度 */
  displayHeight: 300,
};

/**
 * TTS 语音反馈配置
 */
export const tts = {
  /** 是否启用语音反馈 */
  enabled: true,
  /** 语速 0.1-10 */
  rate: 1.0,
  /** 音调 0-2 */
  pitch: 1.0,
  /** 音量 0-1 */
  volume: 0.8,
  /** 中文语音名称（空=自动选择） */
  voiceName: "",
  /** 最大播报长度（超过截断） */
  maxLength: 200,
};

/** 唤醒词（检测到后启用语音控制） */
export const WAKE_WORDS = ["开始语音", "开始画图", "开始绘图", "启动语音", "打开语音"];
/** 休眠词 */
export const SLEEP_WORDS = ["停止语音", "暂停语音", "关闭语音", "停止画图"];

/** 帮助关键词 */
export const HELP_KEYWORDS = ["你能做什么", "帮助", "怎么用", "支持哪些", "有什么功能", "指令列表"];

export default { canvas, speech, drawing, nlp, ui, imageGen, tts };
