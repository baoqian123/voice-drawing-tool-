/**
 * App.jsx — 应用根组件
 *
 * 布局: [ VoicePanel 360px ] [ Excalidraw 画布 flex:1 ]
 */

import React, { useState, useCallback, useEffect, useRef } from "react";
import { Excalidraw, serializeAsJSON } from "@excalidraw/excalidraw";
import VoicePanel from "./components/VoicePanel.jsx";
import { useVoiceDraw } from "./hooks/useVoiceDraw.js";
import SpeechSynthesisService from "./services/SpeechSynthesisService.js";
import ContextService from "./services/context-service.js";
import "@excalidraw/excalidraw/index.css";
import { canvas as canvasConfig } from "./config.js";
import "./App.css";

const STORAGE_KEY = "voice-draw-autosave";

/** 从 localStorage 恢复画布数据 */
function loadSavedData() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      const elCount = data.elements?.length || 0;
      const fileCount = Object.keys(data.files || {}).length;
      console.log(`[App] 💾 恢复: ${elCount} 个元素, ${fileCount} 个文件(图片)`);
      if (elCount > 0 || fileCount > 0) return data;
    }
  } catch (e) { console.warn("[App] 💾 恢复失败:", e.message); }
  return null;
}

/** 保存画布数据到 localStorage */
function saveData(elements, appState, files) {
  try {
    const fileKeys = Object.keys(files || {});
    // 过滤：只保留 image 类型文件（过滤掉其他二进制数据）
    const imageFiles = {};
    for (const key of fileKeys) {
      if (files[key]?.dataURL?.startsWith("data:image/")) {
        imageFiles[key] = files[key];
      }
    }
    console.log(`[App] 💾 保存: ${elements?.length || 0} 个元素, ${Object.keys(imageFiles).length} 个图片`);

    const minimal = {
      elements: elements || [],
      appState: {
        viewBackgroundColor: appState?.viewBackgroundColor,
        scrollX: appState?.scrollX,
        scrollY: appState?.scrollY,
        zoom: appState?.zoom,
      },
      files: imageFiles,
    };
    const json = JSON.stringify(minimal);
    const sizeKB = Math.round(json.length / 1024);

    // 超限时按最近使用保留图片，丢掉旧的
    if (sizeKB > 4000 && Object.keys(imageFiles).length > 1) {
      console.warn(`[App] ⚠️ 保存数据 ${sizeKB}KB 超限，移除旧图片...`);
      const sorted = Object.entries(imageFiles).sort((a, b) => (b[1].created || 0) - (a[1].created || 0));
      // 只保留最近 1 张图片
      const keep = Object.fromEntries(sorted.slice(0, 1));
      minimal.files = keep;
      const slimJson = JSON.stringify(minimal);
      const slimKB = Math.round(slimJson.length / 1024);
      try { localStorage.setItem(STORAGE_KEY, slimJson); } catch {}
      console.log(`[App] 💾 已保存(精简): ${slimKB}KB, elements=${minimal.elements.length}, images=${Object.keys(keep).length}`);
      return;
    }

    try { localStorage.setItem(STORAGE_KEY, json); } catch {
      console.warn(`[App] 💾 写入失败 (${sizeKB}KB)，尝试移除所有图片...`);
      const noImg = { ...minimal, files: {} };
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(noImg)); } catch {}
    }
    console.log(`[App] 💾 已保存: ${sizeKB}KB, elements=${minimal.elements.length}, images=${Object.keys(minimal.files).length}`);
  } catch (e) {
    console.error("[App] 💾 保存失败:", e.message, "(可能超过 5MB 限制)");
  }
}

export default function App() {
  const [excalidrawAPI, setExcalidrawAPI] = useState(null);
  const containerRef = useRef(null);
  const [dimensions, setDimensions] = useState({ width: 800, height: 600 });
  const [savedData] = useState(() => loadSavedData());
  const initializedRef = useRef(false); // 防止初始化的空 onChange 覆盖好数据

  // ---- 测量容器真实尺寸 ----
  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const measure = () => {
      const { width, height } = node.getBoundingClientRect();
      if (width > 0 && height > 0) {
        setDimensions({ width: Math.round(width), height: Math.round(height) });
      }
    };
    measure();
    const timer = setInterval(measure, 200);
    return () => clearInterval(timer);
  }, []);

  // ---- Excalidraw API 获取 ----
  const handleMount = useCallback((payload) => {
    if (payload?.excalidrawAPI && !excalidrawAPI) {
      const api = payload.excalidrawAPI;
      console.log("[App] onMount: API ready");

      // 显式恢复图片文件（Excalidraw 可能不会自动从 initialData.files 恢复）
      if (savedData?.files) {
        const fileEntries = Object.values(savedData.files);
        if (fileEntries.length > 0) {
          try {
            api.addFiles(fileEntries);
            console.log("[App] 📁 恢复图片文件:", fileEntries.length, "个");
          } catch (e) {
            console.warn("[App] 📁 恢复图片文件失败:", e.message);
          }
        }
      }
      setExcalidrawAPI(payload.excalidrawAPI);
    }
  }, [excalidrawAPI, savedData]);

  const handleExcalidrawAPI = useCallback((api) => {
    setExcalidrawAPI(api);
  }, []);

  // ---- TTS 预加载语音列表 ----
  useEffect(() => {
    if (SpeechSynthesisService.isSupported()) {
      // Chrome 异步加载语音列表
      const loadVoices = () => {
        const voices = window.speechSynthesis.getVoices();
        if (voices.length > 0) console.log("[App] 🗣️ TTS 语音已加载:", voices.filter(v => v.lang.startsWith("zh")).map(v => v.name).join(", "));
      };
      loadVoices();
      window.speechSynthesis.onvoiceschanged = loadVoices;

      // 欢迎提示（首次访问仅播一次）
      const welcomed = localStorage.getItem("voice-draw-welcomed");
      let timer = null;
      if (!welcomed) {
        timer = setTimeout(() => {
          SpeechSynthesisService.speak(
            '欢迎使用语音绘图工具。你可以说「画一个红色矩形」来开始。说「帮助」了解更多。',
            { priority: "low" }
          );
          localStorage.setItem("voice-draw-welcomed", "1");
        }, 1500);
      }
      return () => {
        if (timer) clearTimeout(timer);
        window.speechSynthesis.onvoiceschanged = null;
      };
    }
  }, []);

  // ---- 自动保存 + 上下文同步（初始化期间跳过，防止空数据覆盖） ----
  const handleChange = useCallback((elements, appState, files) => {
    // 同步 ContextService 中的画布状态
    if (elements?.length > 0) {
      ContextService.syncElements(elements);
    }

    // 初始化完成前不保存（onChange 可能在 addFiles 之前触发，files 为空会覆盖好数据）
    if (!initializedRef.current) {
      const hasFiles = Object.keys(files || {}).length > 0;
      if (hasFiles || elements?.length > 0) {
        initializedRef.current = true; // 有真实数据进来 → 标记初始化完成
        console.log("[App] ✅ 初始化完成，开始自动保存");
      } else {
        console.log("[App] ⏭️ 初始化中，跳过保存 (elements=0, files=0)");
        return;
      }
    }
    const fileKeys = Object.keys(files || {});
    const imageKeys = fileKeys.filter(k => files[k]?.dataURL?.startsWith("data:image/"));
    console.log(`[App] onChange: elements=${elements?.length} imageKeys=${imageKeys.length}`);
    saveData(elements, appState, files);
  }, []);

  // ---- 语音绘图逻辑 ----
  const {
    uiState, isListening, inputMode,
    toggleMic, submitText, switchMode,
    restoreSnapshot, deleteHistory, clearHistory,
  } = useVoiceDraw(excalidrawAPI);

  // ---- 构建 initialData（合并 savedData + 尺寸） ----
  const initialData = {
    ...(savedData || {}),
    appState: {
      ...(savedData?.appState || {}),
      viewBackgroundColor: canvasConfig.backgroundColor,
      gridModeEnabled: canvasConfig.gridModeEnabled,
      width: dimensions.width,
      height: dimensions.height,
      offsetTop: 0,
      offsetLeft: 0,
    },
  };

  return (
    <div className="app-container">
      <VoicePanel
        uiState={uiState}
        isListening={isListening}
        inputMode={inputMode}
        onToggleMic={toggleMic}
        onSubmitText={submitText}
        onSwitchMode={switchMode}
        onRestoreSnapshot={restoreSnapshot}
        onDeleteHistory={deleteHistory}
        onClearHistory={clearHistory}
      />
      <div className="canvas-container" ref={containerRef}>
        {dimensions.width > 100 && (
          <Excalidraw
            aiEnabled={false}
            onExcalidrawAPI={handleExcalidrawAPI}
            onMount={handleMount}
            onChange={handleChange}
            initialData={initialData}
            UIOptions={{
              canvasActions: {
                toggleTheme: true,
                export: { saveFileToDisk: true },
              },
            }}
          />
        )}
        {dimensions.width <= 100 && (
          <div className="canvas-placeholder">⏳ 正在测量画布尺寸...</div>
        )}
      </div>
    </div>
  );
}
