/**
 * useVoiceDraw.js — 语音绘图主逻辑 Hook
 *
 * 职责：编排 SpeechRecognition → NLU → DrawingService 完整链路
 */

import { useState, useEffect, useCallback, useRef } from "react";
import SpeechRecognitionService, {
  SpeechState,
  SpeechErrorCode,
} from "../services/SpeechRecognitionService.js";
import SpeechSynthesisService from "../services/SpeechSynthesisService.js";
import DrawingService from "../services/DrawingService.js";
import { parseCommand } from "../services/command-parser.js";
import NlpService from "../services/nlp-service.js";
import uiController from "../services/ui-controller.js";
import ContextService from "../services/context-service.js";
import { nlp as nlpConfig, imageGen as imgConfig, WAKE_WORDS, SLEEP_WORDS, HELP_KEYWORDS } from "../config.js";

export function useVoiceDraw(excalidrawAPI) {
  const [uiState, setUiState] = useState(uiController.getState());
  const [isListening, setIsListening] = useState(false);
  const isListeningRef = useRef(false);
  const executingRef = useRef(false);          // 防止重复执行
  const lastTextRef = useRef("");              // 防止同一文本重复提交

  // ---- 绑定 Excalidraw API ----

  useEffect(() => {
    if (excalidrawAPI) {
      console.log("[useVoiceDraw] 🔌 API 对象到达, id:", excalidrawAPI.id,
                  "isDestroyed:", excalidrawAPI.isDestroyed,
                  "getSceneElements:", typeof excalidrawAPI.getSceneElements);
      DrawingService.bind(excalidrawAPI);
      console.log("[useVoiceDraw] ✅ DrawingService.bind 完成, isReady:", DrawingService.isReady());
    } else {
      console.warn("[useVoiceDraw] ⚠️ API 为 null/undefined — 等 onExcalidrawAPI 回调");
    }
  }, [excalidrawAPI]);

  // ---- 订阅 UI 状态 ----

  useEffect(() => {
    const unsubscribe = uiController.subscribe(setUiState);
    return unsubscribe;
  }, []);

  // ---- 初始化语音识别 ----

  useEffect(() => {
    const supported = SpeechRecognitionService.isSupported();
    uiController.setSpeechReady(supported);
    if (!supported) uiController.setInputMode("text");

    SpeechRecognitionService.onResult((results) => {
      if (!isListeningRef.current) return;
      const latest = results[results.length - 1];
      uiController.setTranscript(latest.text);

      if (latest.isFinal) {
        // ★ 收集所有候选文本（按置信度降序）
        const candidates = latest.alternatives || [{ text: latest.text, confidence: latest.confidence }];
        const allTexts = candidates.map(c => c.text.trim()).filter(t => {
          const m = t.replace(/[，,。\.！!？?、\s]/g, "");
          return m.length >= 2;
        });

        if (allTexts.length === 0) {
          console.warn("[useVoiceDraw] ⏭️ 所有候选文本均过短，忽略");
          return;
        }

        const rawText = allTexts[0];
        const confidence = candidates[0]?.confidence || 0;
        console.log("[useVoiceDraw] 🎤 最终识别:", rawText,
                    `置信度:${Math.round(confidence * 100)}%`,
                    allTexts.length > 1 ? `备选:${allTexts.slice(1).join(" | ")}` : "");

        // ★ 低置信度警告
        if (confidence < 0.5 && allTexts[0].length < 10) {
          uiController.addToast(`⚠️ 识别置信度较低 (${Math.round(confidence * 100)}%)，建议大声说慢一点或切到文本输入`, "warning");
        }

        // ★ 唤醒词检测
        if (WAKE_WORDS.some(w => rawText.includes(w))) {
          console.log("[useVoiceDraw] 🌅 唤醒词检测到:", rawText);
          SpeechSynthesisService.speak("语音绘图已启动，请说出绘图指令", { priority: "high" });
          uiController.addToast("🎤 语音控制已激活", "success");
          return;
        }

        // ★ 休眠词检测
        if (SLEEP_WORDS.some(w => rawText.includes(w))) {
          console.log("[useVoiceDraw] 🌙 休眠词检测到:", rawText);
          SpeechSynthesisService.speak("语音控制已暂停", { priority: "high" });
          SpeechRecognitionService.stop();
          setIsListening(false);
          isListeningRef.current = false;
          uiController.setSpeechState("idle");
          uiController.addToast("🌙 语音控制已暂停", "info");
          return;
        }

        uiController.setFinalTranscript(rawText);
        uiController.setSpeechState("processing");

        // ★ 多候选尝试：主候选走 LLM，备选走本地快速解析
        executeWithRetry(allTexts);
      }
    });

    SpeechRecognitionService.onError((error) => {
      console.error("[useVoiceDraw] 语音识别错误:", error.code, error.message);
      if (error.code === SpeechErrorCode.UNSUPPORTED) {
        uiController.setSpeechReady(false);
        uiController.setInputMode("text");
        uiController.showError(error.message);
      } else if (error.code === SpeechErrorCode.PERMISSION_DENIED) {
        uiController.showError(error.message);
      } else if (error.code === SpeechErrorCode.TIMEOUT) {
        uiController.addToast(error.message, "warning");
      } else {
        uiController.showError(error.message);
      }

      const failCount = SpeechRecognitionService.getFailCount();
      if (failCount >= 3 && uiController.getState().inputMode === "voice") {
        uiController.setInputMode("text");
        uiController.addToast("语音识别连续失败，已自动切换为文本输入模式", "warning");
      }
      setIsListening(false);
      isListeningRef.current = false;
    });

    SpeechRecognitionService.onStateChange((state) => {
      uiController.setSpeechState(state);
      if (state === SpeechState.LISTENING) {
        setIsListening(true);
        isListeningRef.current = true;
      } else if (state === SpeechState.IDLE || state === SpeechState.ERROR) {
        setIsListening(false);
        isListeningRef.current = false;
      }
    });
  }, []);

  // ---- 指令执行（核心链路） ----

  const executeCommand = useCallback(async (text) => {
    // 防抖：相同文本 3 秒内不重复执行
    if (text === lastTextRef.current) {
      console.warn("[useVoiceDraw] ⏭️ 重复文本，跳过:", text);
      return false;
    }
    // 防止并发执行
    if (executingRef.current) {
      console.warn("[useVoiceDraw] ⏭️ 正在执行中，跳过:", text);
      return false;
    }
    lastTextRef.current = text;
    executingRef.current = true;

    console.log("[useVoiceDraw] 🚀 executeCommand 开始, text:", text);
    console.log("[useVoiceDraw] DrawingService.isReady =", DrawingService.isReady());

    if (!DrawingService.isReady()) {
      console.error("[useVoiceDraw] ❌ DrawingService 未就绪！");
      uiController.showError("画布引擎未就绪，请稍候再试", null, false);
      return false;
    }

    try {
      // ① 解析 — 没有 LLM Key 时直接走本地，不浪费请求
      let parseResult;
      const hasLLMKey = !!import.meta.env.VITE_LLM_API_KEY;
      if (nlpConfig.provider === "llm" && hasLLMKey) {
        parseResult = await NlpService.parse(text);
      } else {
        parseResult = parseCommand(text);
      }

      console.log("[useVoiceDraw] 📋 解析结果:", {
        parsed: parseResult.parsed,
        commandCount: parseResult.commands.length,
        commands: parseResult.commands.map((c) => `${c.action}${c.color ? "(" + c.color + ")" : ""}`),
        message: parseResult.message,
        hasLLMKey,
      });

      // 先记录历史（执行后更新快照）
      const historyId = uiController.setParseResult(parseResult, null);
      /**
       * 捕获画布快照（带重试，专门处理文生图异步渲染延迟）
       * @param {number} retries - 剩余重试次数
       * @param {number} delayMs - 本次延迟
       */
      const captureSnapshot = async (retries = 3, delayMs = 800) => {
        const attempt = async () => {
          if (!DrawingService.isReady()) return null;
          const api = DrawingService._api;

          // 方案 A: 从 API 直接获取
          let elements = [];
          let files = {};
          try { elements = api.getSceneElements() || []; } catch(e) {}
          try { files = api.getFiles() || {}; } catch(e) {}

          // 方案 B: 从 localStorage autosave 兜底
          if (elements.length === 0) {
            try {
              const raw = localStorage.getItem("voice-draw-autosave");
              if (raw) {
                const data = JSON.parse(raw);
                if (data.elements?.length > 0) {
                  elements = data.elements;
                  files = data.files || {};
                  console.log("[useVoiceDraw] 📸 localStorage 兜底:", elements.length, "elements");
                }
              }
            } catch(e) {}
          }

          // 方案 C: 从 DrawingService 内部状态直接构建
          if (elements.length === 0 && DrawingService._recentElements?.length > 0) {
            console.log("[useVoiceDraw] 📸 从 DrawingService._recentElements 构建快照");
            elements = DrawingService._recentElements.map(el => ({
              id: el.id, type: el.type || "image",
              x: el.x, y: el.y, width: el.width, height: el.height,
              strokeColor: el.color || "#1e1e1e", backgroundColor: el.bgColor || "transparent",
              fileId: el.fileId,
            }));
          }

          return elements.length > 0 ? { elements, files } : null;
        };

        // 立即尝试
        let snap = await attempt();
        if (snap) return snap;

        // 重试（文生图渲染可能延迟）
        while (retries > 0) {
          retries--;
          console.log(`[useVoiceDraw] 📸 快照为空，${delayMs}ms 后重试 (剩余 ${retries + 1} 次)...`);
          await new Promise(r => setTimeout(r, delayMs));
          snap = await attempt();
          if (snap) {
            console.log(`[useVoiceDraw] 📸 重试成功: ${snap.elements.length} elements`);
            return snap;
          }
          delayMs *= 1.5; // 指数退避
        }

        console.warn("[useVoiceDraw] 📸 所有重试耗尽，快照为空");
        return null;
      };

      // ② 执行
      // ★ 处理 help 指令（TTS 播报帮助文本）
      if (parseResult.parsed && parseResult.commands.length === 1 && parseResult.commands[0].action === "help") {
        uiController.showSuccess("已列出所有可用指令");
        SpeechSynthesisService.speak(
          '你好，这是语音绘图助手。你可以说「画一个红色的矩形」来开始创作。' +
          '支持矩形、圆形、菱形、箭头、直线和文字。' +
          '也可以说「画三个蓝色矩形排成一行」「把所有圆形改成红色」「左对齐」等复合指令。' +
          '说出「帮助」可以再次听到这段说明。',
          { priority: "high" }
        );
        return true;
      }

      if (parseResult.parsed && parseResult.commands.length > 0) {
        const hasImageCmd = parseResult.commands.some(c => c.action === "image");

        // 文生图未启用 → 提示用户说具体的绘图指令
        if (hasImageCmd && !imgConfig.enabled) {
          const imgCmd = parseResult.commands.find(c => c.action === "image");
          const desc = imgCmd.text || "图片";
          console.log("[useVoiceDraw] 🎨 文生图未启用，提示用户改用具体绘图指令");
          // 过滤掉 image 指令，剩余指令继续执行
          const nonImageCmds = parseResult.commands.filter(c => c.action !== "image");
          if (nonImageCmds.length > 0) {
            parseResult.commands = nonImageCmds;
            uiController.setParseResult(parseResult);
          } else {
            uiController.showError(
              `图片生成功能不可用（需要 Kling 模型权限）。\n请直接说具体的绘图指令，如"画一个红色的矩形"或"画一个用户登录的流程图"。`,
              null,
              false
            );
            return false;
          }
        }

        let execResult;

        if (hasImageCmd && imgConfig.enabled) {
          const imgCmd = parseResult.commands.find(c => c.action === "image");
          uiController.startImageGen(imgCmd.text || "AI 绘画");
          const ticker = setInterval(() => uiController.tickImageGen(), 1000);
          try {
            console.log("[useVoiceDraw] ▶️ 开始执行（含文生图）...");
            execResult = await DrawingService.executeBatch(parseResult.commands);
            const imgResult = execResult.results.find(r => r.elementId);
            uiController.finishImageGen(execResult.success, imgResult ? "🎨 图片已插入画布" : undefined);
          } finally {
            clearInterval(ticker);
          }
        } else if (!hasImageCmd) {
          console.log("[useVoiceDraw] ▶️ 开始执行", parseResult.commands.length, "条命令...");
          execResult = await DrawingService.executeBatch(parseResult.commands);
          console.log("[useVoiceDraw] 🏁 执行完成:", execResult.success ? "成功" : "有失败项");
        }

        if (execResult && !execResult.success) {
          const failures = execResult.results.filter((r) => !r.success);
          console.error("[useVoiceDraw] 失败详情:", failures.map((f) => f.error));
          uiController.showError(`指令执行失败: ${failures.map((f) => f.error).join("; ")}`, null, false);
          SpeechSynthesisService.speak(`抱歉，指令执行失败。${failures[0]?.error || "请重试"}`, { priority: "high" });
        } else if (execResult) {
          const elements = DrawingService.getElements();
          console.log("[useVoiceDraw] 🔍 画布当前元素数:", elements.length);
          // 更新上下文
          ContextService.syncElements(elements);

          // TTS 播报结果（编辑类指令的 message 直接播报）
          let ttsMsg = "";
          const results = execResult.results || [];
          for (const r of results) {
            if (r.message) { ttsMsg = r.message; break; }
          }
          if (!ttsMsg) {
            const newElements = elements.slice(-parseResult.commands.length);
            if (newElements.length > 0 && !parseResult.commands.some(c => ["align","distribute","reorder","modify","move","select","view"].includes(c.action))) {
              const types = [...new Set(newElements.map(e => {
                const m = { rectangle: "矩形", ellipse: "圆形", diamond: "菱形", arrow: "箭头", line: "直线", text: "文字", image: "图片" };
                return m[e.type] || e.type;
              }))];
              ttsMsg = `已绘制 ${newElements.length} 个元素：${types.join("、")}`;
            } else {
              ttsMsg = parseResult.message?.replace("✅", "").replace("⚡", "").replace("🤖", "").trim() || "指令已执行";
            }
          }
          if (ttsMsg) SpeechSynthesisService.speak(ttsMsg, { priority: "normal" });
          // 记录上下文
          ContextService.recordCommand(text, parseResult.commands, execResult);
        }
        // 执行完成后捕获快照（异步，带重试，特别处理文生图延迟）
        if (historyId) {
          captureSnapshot().then(snap => {
            console.log("[useVoiceDraw] 📸 快照:", snap ? `elements=${snap.elements?.length || 0} files=${Object.keys(snap.files || {}).length}` : "null");
            if (snap) {
              uiController.updateHistorySnapshot(historyId, snap);
            } else {
              console.warn("[useVoiceDraw] 📸 快照捕获失败，此次操作无法恢复");
            }
          });
        }
        // ★ 返回 true 表示成功
        return true;
      } else {
        console.warn("[useVoiceDraw] ⚠️ 解析结果不可执行 (parsed=false 或无 commands)");
        return false;
      }
    } catch (err) {
      console.error("[useVoiceDraw] 💥 executeCommand 异常:", err.stack || err);
      uiController.showError(`指令处理异常: ${err.message}`);
      return false;
    } finally {
      // 3 秒后允许再次执行相同文本
      setTimeout(() => { lastTextRef.current = ""; }, 3000);
      executingRef.current = false;
    }
  }, []);

  // ---- 多候选重试（依赖 executeCommand，必须在其后声明）----

  const executeCommandRef = useRef(executeCommand);
  executeCommandRef.current = executeCommand;

  const executeWithRetry = useCallback(async (candidates) => {
    // ① 第一个候选：走完整 LLM 解析
    let text = candidates[0];
    let success = await executeCommandRef.current(text);
    if (success) return;

    // ② 后续候选：走本地快速解析（跳过 LLM，降低延迟）
    for (let i = 1; i < candidates.length; i++) {
      text = candidates[i];
      console.log(`[useVoiceDraw] 🔄 尝试备选(${i + 1}/${candidates.length}): "${text}"`);
      const originalProvider = nlpConfig.provider;
      nlpConfig.provider = "local";
      success = await executeCommandRef.current(text);
      nlpConfig.provider = originalProvider;
      if (success) {
        uiController.addToast("🔊 已自动切换到备选识别结果", "info");
        return;
      }
    }

    // ③ 全部失败 → 提示用户
    const confStr = candidates[0]?.confidence ? ` (置信度 ${Math.round(candidates[0].confidence * 100)}%)` : "";
    console.warn(`[useVoiceDraw] ❌ 所有候选均无法解析:`, candidates.map(c => c.text));
    uiController.showError(
      `未识别到有效绘图指令${confStr}。\n\n` +
      `你说的是: "${candidates[0]?.text || candidates[0]}"\n\n` +
      `建议: ① 说慢一点、大声一点\n② 点右侧的快捷指令\n③ 切换文本输入直接打字`,
      null, false
    );
    SpeechSynthesisService.speak(
      "抱歉，没听清。请说慢一点，或者切换到文本输入直接打字。",
      { priority: "high" }
    );
  }, []);

  // ---- 麦克风切换 ----

  const toggleMic = useCallback(async () => {
    if (isListeningRef.current) {
      SpeechRecognitionService.stop();
      setIsListening(false);
      isListeningRef.current = false;
      uiController.setSpeechState("idle");
    } else {
      uiController.reset();
      await SpeechRecognitionService.start();
    }
  }, []);

  // ---- 文本输入 ----

  const submitText = useCallback(
    (text) => {
      if (!text.trim()) return;
      if (executingRef.current) return;  // 正在执行中，忽略
      console.log("[useVoiceDraw] ⌨️ 文本输入:", text);
      uiController.setFinalTranscript(text);
      uiController.setSpeechState("processing");
      executeCommand(text);
    },
    [executeCommand]
  );

  // ---- 模式切换 ----

  const switchMode = useCallback((mode) => {
    if (mode === "text" && isListeningRef.current) {
      SpeechRecognitionService.stop();
      setIsListening(false);
      isListeningRef.current = false;
    }
    uiController.setInputMode(mode);
    uiController.resetFailCount();
  }, []);

  // ---- 恢复历史快照 ----
  const restoreSnapshot = useCallback((entry) => {
    if (!DrawingService.isReady()) {
      uiController.addToast("画布未就绪，请稍后重试", "warning");
      return;
    }
    if (!entry.snapshot || !entry.snapshot.elements?.length) {
      uiController.addToast(`无法恢复：${entry.text?.slice(0, 20)} — 快照数据为空`, "warning");
      return;
    }
    const api = DrawingService._api;
    api.updateScene({
      elements: entry.snapshot.elements || [],
      appState: { selectedElementIds: {}, selectedGroupIds: {} },
    });
    // 恢复文件（图片数据）
    if (entry.snapshot.files && Object.keys(entry.snapshot.files).length > 0) {
      try { api.addFiles(Object.values(entry.snapshot.files)); } catch(e) {}
    }
    api.refresh();
    uiController.addToast(`已恢复: "${entry.text.slice(0, 30)}..."`, "success");
    console.log("[useVoiceDraw] 🔄 恢复快照:", entry.id, entry.text.slice(0, 40));
  }, []);

  const deleteHistory = useCallback((historyId) => {
    uiController.deleteHistory(historyId);
  }, []);

  const clearHistory = useCallback(() => {
    uiController.clearHistory();
  }, []);

  return {
    uiState, isListening, inputMode: uiState.inputMode,
    toggleMic, submitText, switchMode,
    restoreSnapshot, deleteHistory, clearHistory,
  };
}

export default useVoiceDraw;
