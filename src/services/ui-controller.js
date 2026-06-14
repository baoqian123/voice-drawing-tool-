/**
 * ui-controller.js — UI 状态管理器
 *
 * 职责：
 *   1. 管理所有 UI 状态：loading、error、toast、命令历史、波形动画
 *   2. 通过 EventEmitter 模式通知 React 组件更新
 *   3. 不持有任何 DOM 引用，只管理状态数据
 *
 * 设计原则：
 *   - 纯状态管理，不涉及 DOM 操作
 *   - React 组件通过 subscribe 模式获取更新
 *   - 所有状态变更都有迹可查（console 日志）
 *
 * @module ui-controller
 */

import { ui as uiConfig } from "../config.js";

const HISTORY_KEY = "voice-draw-history";
const FILES_KEY = "voice-draw-files";    // 图片文件单独存储
const MAX_HISTORY_SIZE = 20;
const MAX_STORAGE_MB = 4.5;              // 安全阈值，留 0.5MB 余量

// ---------------------------------------------------------------------------
// 状态枚举
// ---------------------------------------------------------------------------

export const UIStatus = {
  IDLE: "idle",
  LISTENING: "listening",
  PROCESSING: "processing",
  GENERATING: "generating",  // 文生图进行中，禁用输入
  SUCCESS: "success",
  ERROR: "error",
  WARNING: "warning",
};

// ---------------------------------------------------------------------------
// 实现
// ---------------------------------------------------------------------------

class UIController {
  constructor() {
    this._loadedHistory = this._loadHistory();
    this.state = {
      /** 当前 UI 状态 */
      status: UIStatus.IDLE,
      /** 状态消息（显示在状态栏） */
      message: "",
      /** 错误详情 */
      error: null,
      /** 当前识别的文本（流式更新） */
      currentTranscript: "",
      /** 最终确认的文本 */
      finalTranscript: "",
      /** 命令历史 — 从 localStorage 恢复 */
      history: this._loadedHistory || [],
      /** 历史最大条数 */
      maxHistory: uiConfig.maxHistoryItems,
      /** 是否正在显示波形动画 */
      isAnimating: false,
      /** Toast 消息队列 */
      toasts: [],
      /** 语音识别是否就绪 */
      isSpeechReady: false,
      /** 当前模式: 'voice' | 'text' */
      inputMode: "voice",
      /** 文生图进度: { active: boolean, prompt: string, elapsed: number } */
      imageGenProgress: null,
      /** 连续失败次数（用于自动降级判断） */
      failCount: 0,
    };

    /** @type {Function[]} 订阅者列表 */
    this._subscribers = [];

    /** @type {number} Toast 自增 ID */
    this._toastId = 0;
  }

  // ---- 订阅机制 ----

  /**
   * 订阅状态变更
   * @param {(state: Object) => void} callback
   * @returns {() => void} 取消订阅函数
   */
  subscribe(callback) {
    this._subscribers.push(callback);
    // 立即推送当前状态
    callback(this.getState());
    return () => {
      this._subscribers = this._subscribers.filter((cb) => cb !== callback);
    };
  }

  /** @private */
  _notify() {
    const snapshot = this.getState();
    this._subscribers.forEach((cb) => {
      try {
        cb(snapshot);
      } catch (e) {
        console.error("[UIController] 订阅回调异常:", e);
      }
    });
  }

  /**
   * 获取当前状态快照（不可变）
   * @returns {Readonly<Object>}
   */
  getState() {
    return Object.freeze({ ...this.state });
  }

  // ---- 状态更新方法 ----

  /**
   * 设置语音识别状态
   * @param {string} speechState - SpeechState 枚举值
   */
  setSpeechState(speechState) {
    switch (speechState) {
      case "listening":
        this.state.status = UIStatus.LISTENING;
        this.state.isAnimating = true;
        this.state.message = "🎤 正在聆听...";
        break;
      case "processing":
        this.state.status = UIStatus.PROCESSING;
        this.state.message = "⏳ 识别中...";
        break;
      case "idle":
        if (
          this.state.status !== UIStatus.ERROR &&
          this.state.status !== UIStatus.SUCCESS
        ) {
          this.state.status = UIStatus.IDLE;
          this.state.message = "点击麦克风开始语音绘图";
        }
        this.state.isAnimating = false;
        break;
      case "error":
        this.state.status = UIStatus.ERROR;
        this.state.isAnimating = false;
        break;
      case "unsupported":
        this.state.status = UIStatus.WARNING;
        this.state.isSpeechReady = false;
        this.state.message = "⚠️ 浏览器不支持语音识别";
        this.state.isAnimating = false;
        break;
    }
    this._notify();
  }

  /**
   * 更新流式识别文本
   * @param {string} transcript
   */
  setTranscript(transcript) {
    this.state.currentTranscript = transcript;
    this._notify();
  }

  /**
   * 确认最终识别结果
   * @param {string} transcript
   */
  setFinalTranscript(transcript) {
    this.state.finalTranscript = transcript;
    this.state.currentTranscript = transcript;
    this._notify();
  }

  /**
   * 显示解析结果 + 保存画布快照
   */
  setParseResult(parseResult, snapshot = null) {
    if (parseResult.parsed) {
      this.state.status = UIStatus.SUCCESS;
      this.state.message = parseResult.message || "指令已执行";
    } else {
      this.state.status = UIStatus.ERROR;
      this.state.message = parseResult.message || "无法识别指令";
    }

    const hasImage = parseResult.commands.some(c => c.action === "image");
    const entry = {
      id: `h-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      text: parseResult.raw,
      commands: parseResult.commands,
      timestamp: Date.now(),
      status: parseResult.parsed ? "success" : "error",
      snapshot: snapshot || null,  // { elements, files }
      hasImage: hasImage || !!(snapshot?.files && Object.keys(snapshot.files).length > 0),
    };

    this.state.history.unshift(entry);
    if (this.state.history.length > this.state.maxHistory) {
      this.state.history.pop();
    }
    this._saveHistory();
    this._notify();
    return entry.id;
  }

  /** 后续更新某条历史的快照（文生图异步完成后） */
  updateHistorySnapshot(historyId, snapshot) {
    const entry = this.state.history.find(h => h.id === historyId);
    if (entry) {
      entry.snapshot = snapshot;
      entry.hasImage = !!(snapshot?.files && Object.keys(snapshot.files).length > 0);
      this._saveHistory();
      this._notify();
    }
  }

  /** 删除某条历史 */
  deleteHistory(historyId) {
    this.state.history = this.state.history.filter(h => h.id !== historyId);
    this._saveHistory();
    this._notify();
  }

  /** 清空所有历史 */
  clearHistory() {
    // 清理所有历史引用的文件
    for (const h of this.state.history) {
      if (h._fileIds?.length) {
        const fd = this._loadFileStore();
        for (const fid of h._fileIds) delete fd[fid];
        this._saveFileStore(fd);
      }
    }
    this.state.history = [];
    this._saveHistory();
    this._notify();
  }

  // ===== localStorage 持久化 =====

  _saveHistory() {
    const activeFileIds = new Set();
    const slim = this.state.history.slice(0, MAX_HISTORY_SIZE).map(h => {
      const entry = { ...h };
      if (h.snapshot) {
        const elements = (h.snapshot.elements || []).slice(0, 100).map(el => {
          const { isDeleted, versionNonce, seed, updated, ...essential } = el;
          if (essential.boundElements === undefined) essential.boundElements = null;
          if (essential.groupIds === undefined) essential.groupIds = [];
          if (essential.index === undefined) essential.index = null;
          return essential;
        });
        entry.snapshot = { elements };
        if (h.snapshot.files && Object.keys(h.snapshot.files).length > 0) {
          const filesData = this._loadFileStore();
          const fileIds = [];
          for (const [fid, fileObj] of Object.entries(h.snapshot.files)) {
            if (fileObj.dataURL?.startsWith("data:image/")) {
              filesData[fid] = { dataURL: fileObj.dataURL, mimeType: fileObj.mimeType || "image/png", created: fileObj.created || Date.now() };
              fileIds.push(fid);
            }
          }
          this._saveFileStore(filesData);
          entry._fileIds = fileIds;
          fileIds.forEach(id => activeFileIds.add(id));
        }
        delete entry.snapshot.files; // ★ 快照不存 Base64
      }
      return entry;
    });
    this._safeSetItem(HISTORY_KEY, JSON.stringify(slim));
    this._gcFiles(activeFileIds);
  }

  _loadHistory() {
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      if (!raw) return null;
      const history = JSON.parse(raw);
      const filesData = this._loadFileStore();
      for (const entry of history) {
        if (entry._fileIds && entry.snapshot) {
          entry.snapshot.files = {};
          for (const fid of entry._fileIds) {
            if (filesData[fid]) entry.snapshot.files[fid] = filesData[fid];
          }
        }
      }
      return history;
    } catch (e) { return null; }
  }

  // ---- 文件独立存储 + GC ----

  _loadFileStore() {
    try { const raw = localStorage.getItem(FILES_KEY); return raw ? JSON.parse(raw) : {}; }
    catch (e) { return {}; }
  }

  _saveFileStore(data) {
    try { this._safeSetItem(FILES_KEY, JSON.stringify(data)); } catch {}
  }

  _gcFiles(activeIds = new Set()) {
    const filesData = this._loadFileStore();
    let cleaned = false;
    for (const fid of Object.keys(filesData)) {
      if (!activeIds.has(fid)) { delete filesData[fid]; cleaned = true; }
    }
    if (cleaned) this._saveFileStore(filesData);
  }

  _safeSetItem(key, value) {
    try { localStorage.setItem(key, value); } catch {
      console.warn("[UIController] 💾 storage full, pruning...");
      this.state.history = this.state.history.slice(0, 3);
      this._saveFileStore({});
      try { localStorage.setItem(key, value); } catch {}
    }
  }

  /**
   * 显示错误
   * @param {string} message
   * @param {Error} [error]
   * @param {boolean} [autoDismiss=true]
   */
  showError(message, error = null, autoDismiss = true) {
    this.state.status = UIStatus.ERROR;
    this.state.message = `❌ ${message}`;
    this.state.error = error;
    this.state.failCount++;
    this._notify();

    if (autoDismiss) {
      this.addToast(message, "error");
    }

    console.error("[UIController] 错误:", message, error);
  }

  /**
   * 显示成功提示
   * @param {string} message
   */
  showSuccess(message) {
    this.state.failCount = 0; // 成功时重置失败计数
    this.addToast(message, "success");
  }

  /**
   * 添加 Toast 消息
   * @param {string} message
   * @param {'info'|'success'|'error'|'warning'} type
   */
  addToast(message, type = "info") {
    const id = ++this._toastId;
    this.state.toasts.push({ id, message, type, timestamp: Date.now() });
    this._notify();

    if (uiConfig.toastDuration > 0) {
      setTimeout(() => {
        this.state.toasts = this.state.toasts.filter((t) => t.id !== id);
        this._notify();
      }, uiConfig.toastDuration);
    }
  }

  /**
   * 切换输入模式
   * @param {'voice' | 'text'} mode
   */
  setInputMode(mode) {
    this.state.inputMode = mode;
    this.state.message =
      mode === "voice" ? "🎤 语音输入模式" : "⌨️ 文本输入模式";
    this._notify();
  }

  /**
   * 设置语音识别是否就绪
   * @param {boolean} ready
   */
  setSpeechReady(ready) {
    this.state.isSpeechReady = ready;
    if (!ready) {
      this.state.message = "⚠️ 语音识别未就绪，请使用文本输入";
    }
    this._notify();
  }

  /**
   * 重置失败计数
   */
  resetFailCount() {
    this.state.failCount = 0;
    this._notify();
  }

  /**
   * 开始文生图（显示进度，禁用输入）
   */
  startImageGen(prompt) {
    this.state.status = UIStatus.GENERATING;
    this.state.imageGenProgress = { active: true, prompt, elapsed: 0, startTime: Date.now() };
    this.state.message = "🎨 AI 正在生成图片，请稍候…";
    this._notify();
  }

  /**
   * 更新文生图进度（由轮询循环调用）
   */
  tickImageGen() {
    if (!this.state.imageGenProgress?.active) return;
    this.state.imageGenProgress.elapsed = Math.round((Date.now() - this.state.imageGenProgress.startTime) / 1000);
    this.state.message = `🎨 AI 绘画中… 已等待 ${this.state.imageGenProgress.elapsed} 秒`;
    this._notify();
  }

  /**
   * 文生图完成
   */
  finishImageGen(success, msg) {
    this.state.status = success ? UIStatus.SUCCESS : UIStatus.ERROR;
    this.state.message = msg || (success ? "🎨 图片已插入画布" : "❌ 图片生成失败");
    this.state.imageGenProgress = null;
    this._notify();
  }

  /**
   * 重置所有状态
   */
  reset() {
    this.state.status = UIStatus.IDLE;
    this.state.message = "就绪";
    this.state.error = null;
    this.state.currentTranscript = "";
    this.state.finalTranscript = "";
    this.state.isAnimating = false;
    this.state.failCount = 0;
    this.state.toasts = [];
    this._notify();
  }
}

// ---------------------------------------------------------------------------
// 单例导出
// ---------------------------------------------------------------------------

const uiController = new UIController();
export default uiController;
