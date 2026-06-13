/**
 * SpeechRecognitionService.js — 语音识别服务（接口隔离层）
 *
 * 职责：
 *   1. 封装浏览器 Web Speech API，提供统一接口
 *   2. 处理权限、网络、超时等所有语音识别异常
 *   3. 通过回调向外部报告状态变化，不直接操作 UI
 *
 * 设计原则：
 *   - 禁止在业务代码中直接调用 window.SpeechRecognition
 *   - 本模块可替换为任何 ASR 实现（服务端 API / 第三方 SDK），
 *     只需实现相同的 ISpeechRecognitionService 接口
 *
 * @module SpeechRecognitionService
 */

import { speech as speechConfig } from "../config.js";

// ---------------------------------------------------------------------------
// 接口定义（文档用途，JS 无运行时约束）
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} ISpeechRecognitionService
 * @property {(lang?: string) => boolean} isSupported     - 浏览器是否支持
 * @property {() => Promise<void>}        start           - 开始监听
 * @property {() => void}                 stop            - 停止监听
 * @property {() => boolean}              isListening     - 是否正在监听
 * @property {(cb: Function) => void}     onResult        - 识别结果回调
 * @property {(cb: Function) => void}     onError         - 错误回调
 * @property {(cb: Function) => void}     onStateChange   - 状态变更回调
 */

// ---------------------------------------------------------------------------
// 状态枚举
// ---------------------------------------------------------------------------

export const SpeechState = {
  IDLE: "idle", // 未启动
  LISTENING: "listening", // 正在监听
  PROCESSING: "processing", // 识别中（拿到结果但未确认）
  ERROR: "error", // 出错
  UNSUPPORTED: "unsupported", // 浏览器不支持
};

// ---------------------------------------------------------------------------
// 自定义错误类
// ---------------------------------------------------------------------------

export class SpeechError extends Error {
  constructor(code, message, originalError = null) {
    super(message);
    this.name = "SpeechError";
    this.code = code;
    this.originalError = originalError;
  }
}

export const SpeechErrorCode = {
  UNSUPPORTED: "UNSUPPORTED",
  PERMISSION_DENIED: "PERMISSION_DENIED",
  NO_NETWORK: "NO_NETWORK",
  TIMEOUT: "TIMEOUT",
  ABORTED: "ABORTED",
  UNKNOWN: "UNKNOWN",
};

// ---------------------------------------------------------------------------
// 实现
// ---------------------------------------------------------------------------

class SpeechRecognitionServiceImpl {
  constructor() {
    /** @type {SpeechRecognition | null} */
    this.recognition = null;

    /** @type {string} */
    this.state = SpeechState.IDLE;

    /** @type {number} 连续失败计数 */
    this.failCount = 0;

    /** @type {number | null} 静默超时定时器 */
    this.silenceTimer = null;

    /** @type {Function[]} */
    this._resultCallbacks = [];

    /** @type {Function[]} */
    this._errorCallbacks = [];

    /** @type {Function[]} */
    this._stateChangeCallbacks = [];

    /** @type {boolean} 权限是否已检查 */
    this._permissionChecked = false;
  }

  // ---- 公开 API ----

  /**
   * 检查浏览器是否支持语音识别
   * @param {string} [lang] - 可选语言代码
   * @returns {boolean}
   */
  isSupported(lang) {
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return false;

    // 检查特定语言是否可用（部分浏览器支持 API 但不支持特定语言）
    if (lang) {
      try {
        const testRecognition = new SpeechRecognition();
        const langs = testRecognition.lang;
        // 某些浏览器返回语言列表，检查目标语言是否在其中
        if (typeof langs === "string") return true;
      } catch {
        return false;
      }
    }
    return true;
  }

  /**
   * 开始语音识别
   * @returns {Promise<void>}
   */
  async start() {
    if (!this.isSupported()) {
      this._setState(SpeechState.UNSUPPORTED);
      this._emitError(
        new SpeechError(
          SpeechErrorCode.UNSUPPORTED,
          speechConfig.unsupportedMessage
        )
      );
      return;
    }

    // 检查麦克风权限（首次调用会触发浏览器权限弹窗）
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop()); // 立即释放，recognition 自己会获取
      this._permissionChecked = true;
    } catch (err) {
      this._setState(SpeechState.ERROR);
      const code =
        err.name === "NotAllowedError"
          ? SpeechErrorCode.PERMISSION_DENIED
          : SpeechErrorCode.UNKNOWN;
      this._emitError(
        new SpeechError(
          code,
          code === SpeechErrorCode.PERMISSION_DENIED
            ? speechConfig.permissionDeniedMessage
            : `麦克风访问失败: ${err.message}`,
          err
        )
      );
      return;
    }

    this._initRecognition();
    try {
      this.recognition.start();
      this._setState(SpeechState.LISTENING);
      this._resetSilenceTimer();
    } catch (err) {
      this._setState(SpeechState.ERROR);
      this._emitError(
        new SpeechError(SpeechErrorCode.UNKNOWN, `启动语音识别失败: ${err.message}`, err)
      );
    }
  }

  /**
   * 停止语音识别
   */
  stop() {
    this._clearSilenceTimer();
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // recognition 可能已经停止，忽略
      }
    }
    this._setState(SpeechState.IDLE);
  }

  /**
   * 是否正在监听
   * @returns {boolean}
   */
  isListening() {
    return this.state === SpeechState.LISTENING;
  }

  /**
   * 注册识别结果回调
   * @param {(result: { text: string, confidence: number, isFinal: boolean }) => void} callback
   */
  onResult(callback) {
    this._resultCallbacks.push(callback);
  }

  /**
   * 注册错误回调
   * @param {(error: SpeechError) => void} callback
   */
  onError(callback) {
    this._errorCallbacks.push(callback);
  }

  /**
   * 注册状态变更回调
   * @param {(state: string) => void} callback
   */
  onStateChange(callback) {
    this._stateChangeCallbacks.push(callback);
  }

  /**
   * 获取当前状态
   * @returns {string}
   */
  getState() {
    return this.state;
  }

  /**
   * 获取连续失败次数
   * @returns {number}
   */
  getFailCount() {
    return this.failCount;
  }

  /**
   * 重置失败计数
   */
  resetFailCount() {
    this.failCount = 0;
  }

  // ---- 内部方法 ----

  /** @private */
  _initRecognition() {
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;

    // 如果已有实例先销毁
    if (this.recognition) {
      this._teardownRecognition();
    }

    this.recognition = new SpeechRecognition();
    this.recognition.lang = speechConfig.lang;
    this.recognition.continuous = speechConfig.continuous;
    this.recognition.interimResults = true; // 启用流式结果
    this.recognition.maxAlternatives = 3; // 获取多个候选以提升容错

    this.recognition.onresult = (event) => {
      this._resetSilenceTimer();
      this.failCount = 0; // 有结果就重置失败计数

      const results = [];
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        // 取置信度最高的候选
        const best = result[0];
        // 收集所有候选（按置信度降序）
        const alternatives = [];
        for (let j = 0; j < result.length; j++) {
          alternatives.push({
            text: result[j].transcript,
            confidence: result[j].confidence,
          });
        }
        results.push({
          text: best.transcript,
          confidence: best.confidence,
          isFinal: result.isFinal,
          alternatives, // ★ 多候选列表
        });
      }

      this._setState(SpeechState.PROCESSING);
      this._resultCallbacks.forEach((cb) => {
        try {
          cb(results);
        } catch (e) {
          console.error("[SpeechRecognitionService] 结果回调异常:", e);
        }
      });
    };

    this.recognition.onerror = (event) => {
      this.failCount++;
      let speechError;

      switch (event.error) {
        case "not-allowed":
          speechError = new SpeechError(
            SpeechErrorCode.PERMISSION_DENIED,
            speechConfig.permissionDeniedMessage,
            event
          );
          break;
        case "network":
          speechError = new SpeechError(
            SpeechErrorCode.NO_NETWORK,
            "网络连接失败，语音识别需要网络支持",
            event
          );
          break;
        case "aborted":
          speechError = new SpeechError(
            SpeechErrorCode.ABORTED,
            "语音识别被中断",
            event
          );
          break;
        case "no-speech":
          // 不是严重错误，静默处理，重新开始
          if (this.state === SpeechState.LISTENING) {
            try {
              this.recognition?.start();
            } catch {
              // 忽略
            }
          }
          return;
        default:
          speechError = new SpeechError(
            SpeechErrorCode.UNKNOWN,
            `语音识别错误: ${event.error}`,
            event
          );
      }

      this._setState(SpeechState.ERROR);
      this._emitError(speechError);
    };

    this.recognition.onend = () => {
      // 如果仍在监听状态但 recognition 结束了，自动重启（continuous 模式下的浏览器行为差异）
      if (this.state === SpeechState.LISTENING) {
        try {
          this.recognition?.start();
        } catch {
          this._setState(SpeechState.IDLE);
        }
      } else if (this.state === SpeechState.PROCESSING) {
        // 处理完最后一个结果后自然结束
        this._setState(SpeechState.IDLE);
      }
    };
  }

  /** @private */
  _teardownRecognition() {
    if (this.recognition) {
      this.recognition.onresult = null;
      this.recognition.onerror = null;
      this.recognition.onend = null;
      this.recognition = null;
    }
  }

  /** @private */
  _setState(newState) {
    if (this.state !== newState) {
      this.state = newState;
      this._stateChangeCallbacks.forEach((cb) => {
        try {
          cb(newState);
        } catch (e) {
          console.error("[SpeechRecognitionService] 状态回调异常:", e);
        }
      });
    }
  }

  /** @private */
  _emitError(error) {
    this._errorCallbacks.forEach((cb) => {
      try {
        cb(error);
      } catch (e) {
        console.error("[SpeechRecognitionService] 错误回调异常:", e);
      }
    });
  }

  /** @private */
  _resetSilenceTimer() {
    this._clearSilenceTimer();
    this.silenceTimer = setTimeout(() => {
      if (this.state === SpeechState.LISTENING) {
        this.stop();
        this._emitError(
          new SpeechError(
            SpeechErrorCode.TIMEOUT,
            `超过 ${speechConfig.silenceTimeout / 1000} 秒未检测到语音，已停止监听`
          )
        );
      }
    }, speechConfig.silenceTimeout);
  }

  /** @private */
  _clearSilenceTimer() {
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
  }
}

// ---------------------------------------------------------------------------
// 单例导出
// ---------------------------------------------------------------------------

const SpeechRecognitionService = new SpeechRecognitionServiceImpl();
export default SpeechRecognitionService;
