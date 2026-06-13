/**
 * SpeechSynthesisService.js — TTS 语音反馈服务（接口隔离层）
 *
 * 职责：
 *   1. 封装浏览器 Web Speech Synthesis API
 *   2. 播报执行状态、错误提示、帮助信息
 *   3. 队列管理 + 自动中断 + 中文语音优选
 *
 * 设计原则：
 *   - 可替换为任何 TTS 实现（服务端 / 第三方 SDK）
 *   - 不直接操作 DOM，只通过回调通知外部
 *
 * @module SpeechSynthesisService
 */

import { tts as ttsConfig } from "../config.js";

class SpeechSynthesisServiceImpl {
  constructor() {
    this._queue = [];
    this._speaking = false;
    this._enabled = ttsConfig.enabled;
    this._callbacks = { onStart: [], onEnd: [], onError: [] };
  }

  // ---- 公开 API ----

  /** 检查浏览器是否支持 TTS */
  isSupported() {
    return typeof window !== "undefined" && !!window.speechSynthesis;
  }

  /** 启用/禁用 */
  setEnabled(enabled) {
    this._enabled = enabled;
    if (!enabled) this.stop();
  }

  isEnabled() { return this._enabled; }

  /**
   * 播报文本（立即中断当前播报）
   * @param {string} text
   * @param {{ priority?: 'high'|'normal'|'low', rate?: number }} [opts]
   */
  speak(text, opts = {}) {
    if (!this._enabled || !this.isSupported() || !text?.trim()) return;

    const priority = opts.priority || "normal";
    const maxLen = ttsConfig.maxLength;
    const utterance = text.length > maxLen ? text.slice(0, maxLen) + "..." : text;

    if (priority === "high") {
      this.stop();
      this._queue.unshift(utterance);
    } else if (priority === "low") {
      this._queue.push(utterance);
    } else {
      // normal: 中断当前，放到队首
      this.stop();
      this._queue = [utterance, ...this._queue];
    }

    if (!this._speaking) this._speakNext();
  }

  /** 停止所有播报 */
  stop() {
    if (this.isSupported()) {
      window.speechSynthesis.cancel();
    }
    this._queue = [];
    this._speaking = false;
  }

  /** 是否正在播报 */
  isSpeaking() { return this._speaking; }

  /** 事件回调 */
  on(event, cb) {
    if (this._callbacks[event]) this._callbacks[event].push(cb);
  }

  // ---- 内部 ----

  _speakNext() {
    if (!this._queue.length || !this.isSupported()) {
      this._speaking = false;
      return;
    }

    const text = this._queue.shift();
    this._speaking = true;

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "zh-CN";
    utterance.rate = ttsConfig.rate;
    utterance.pitch = ttsConfig.pitch;
    utterance.volume = ttsConfig.volume;

    // 优选中文女声
    const voice = this._pickChineseVoice();
    if (voice) utterance.voice = voice;

    utterance.onstart = () => {
      this._callbacks.onStart.forEach(cb => { try { cb(text); } catch {} });
    };

    utterance.onend = () => {
      this._speaking = false;
      this._callbacks.onEnd.forEach(cb => { try { cb(text); } catch {} });
      this._speakNext();
    };

    utterance.onerror = (e) => {
      // "interrupted" 是正常流程（用户说了新指令），不报错
      if (e.error !== "interrupted") {
        console.warn("[TTS] 播报异常:", e.error);
        this._callbacks.onError.forEach(cb => { try { cb(e); } catch {} });
      }
      this._speaking = false;
      this._speakNext();
    };

    window.speechSynthesis.speak(utterance);
  }

  /** 选择中文语音（优先女声） */
  _pickChineseVoice() {
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return null;

    // 按优先级：指定名 > 中文女声 > 中文任意 > 默认
    if (ttsConfig.voiceName) {
      const exact = voices.find(v => v.name === ttsConfig.voiceName);
      if (exact) return exact;
    }

    const zhFemale = voices.find(v =>
      v.lang.startsWith("zh") && (v.name.includes("Tingting") || v.name.includes("Yaoyao") || v.name.includes("Meijia"))
    );
    if (zhFemale) return zhFemale;

    const zhAny = voices.find(v => v.lang.startsWith("zh"));
    if (zhAny) return zhAny;

    return voices[0];
  }
}

const SpeechSynthesisService = new SpeechSynthesisServiceImpl();
export default SpeechSynthesisService;
