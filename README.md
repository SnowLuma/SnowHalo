<div align="center">

# SnowHalo

**面向 Antigravity 的 Windows 增强与账号与汉化管理工具**
<img width="960" height="619" alt="SnowHalo" src="assets/preview.png" />

</div>

## Description

Antigravity 的 Windows 增强右键打开文件，在Windows 22H2与Windows10 可禁用不完整能力沙箱，让模型和Gui正常工作，增强上下文查看。
<img width="764" height="46" alt="6463680c-caab-4f3f-a5eb-afb741094f92" src="https://github.com/user-attachments/assets/91f016c4-2bf8-4a08-8f65-084be0361329" />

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
