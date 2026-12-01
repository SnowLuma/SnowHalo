<div align="center">

# SnowHalo

**面向 Antigravity 的 Windows 精确代理、账号配额、无沙盒直通与轻量扩展面板**
<img width="960" height="619" alt="SnowHalo" src="assets/preview.png" />

</div>

## Description

面向 Windows 端 Antigravity 客户端构建的轻量运行时注入与控制面板，脱离全局 WinSock 透明 Hook，直接为 Electron 主进程提供原生代理参数，并通过局部 HTTP/SOCKS5 桥接精确隔离 `language_server` 网络流量；同时提供多账号 OAuth 与配额监测、关闭桌面与终端沙盒隔离、页面扩展注入以及多跳网络 Trace 与活跃时间遥测视图。

## Architecture

```text
+-----------------------------------+
|      Manager Program              |   .NET 9 (WinForms + WebView2) + React
|      SnowHalo.exe                 |   控制面板、账号配额、网络 Trace 与状态管理
+-----------------+-----------------+
                  |  --config <path> --report (Launch & Exit)
+-----------------v-----------------+
|      Launcher Program             |   C++20 (Win32)
|      SnowHaloLauncher.exe         |   挂起拉起 Antigravity.exe 并注入 DLL 后立即退出
+-----------------+-----------------+
                  |  QueueUserAPC (LoadLibraryW)
+-----------------v-----------------+
|      Runtime Library              |   C++20 (Win32 / WinSock2 / V8 / libuv)
|      SnowHaloShell.dll            |   运行在 Antigravity.exe 与 language_server* 进程内
+-----------------------------------+
```

## Implementation
由 GPT / Gemini 辅助完成
