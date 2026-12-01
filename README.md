# SnowHalo

**Antigravity 透明代理、无限制沙盒、界面内状态浮窗与多账号管理工具（无需分身）**

## Architecture

```text
+-----------------------------------+
|      Manager Program              |   .NET 9 (WinForms + WebView2) + React
|      SnowHalo.exe                 |   统一控制面板：账号管理 / 代理诊断 / 沙盒 / 界面内 UI
+-----------------+-----------------+
                  |  --launch / --report
+-----------------v-----------------+
|      Launcher Program             |   C++20 (Win32)
|      SnowHaloLauncher.exe         |   挂起拉起 Antigravity.exe 并注入 DLL（支持 --no-sandbox）
+-----------------+-----------------+
                  |  QueueUserAPC (LoadLibraryW)
+-----------------v-----------------+
|      Runtime Library              |   C++20 (Win32 / WinSock2 / V8 / libuv)
|      SnowHaloShell.dll            |   1) 子进程注入继承 (language_server / node / agy)
|                                   |   2) 免 TUN 透明代理 (SOCKS5 / HTTP + Fake-IP + ConnectEx)
|                                   |   3) 界面内 UI 悬浮胶囊 (Electron V8 注入 + WM_COPYDATA 实时同步)
+-----------------------------------+
```
