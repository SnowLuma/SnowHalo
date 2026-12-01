# SnowHalo

Antigravity 管理工具

## Architecture

```text
+-----------------------------------+
|      Manager Program              |   .NET 9 (WinForms + WebView2) + React
|      SnowHalo.exe                 |   统一控制面板
+-----------------+-----------------+
                  |  --launch / --report
+-----------------v-----------------+
|      Launcher Program             |   C++20 (Win32)
|      SnowHaloLauncher.exe         |   挂起拉起 Antigravity.exe
+-----------------+-----------------+
                  |  QueueUserAPC (LoadLibraryW)
+-----------------v-----------------+
|      Runtime Library              |   C++20 (Win32 / WinSock2 / V8 / libuv)
|      SnowHaloShell.dll            |   1) 子进程继承 (language_server / node / agy)
|                                   |   2) 透明代理 (无需 TUN)
|                                   |   3) 界面增强 (Electron V8)
+-----------------------------------+
```
