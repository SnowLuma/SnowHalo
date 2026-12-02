#pragma once
#include <windows.h>

namespace SnowHalo::WebContentsHook {
void Install(HWND mainWindow, HWND notifySink = nullptr);
void SyncConfig(bool markdownMenuEnabled, bool contextDisplayEnabled, bool hideVoiceButtons, bool chineseLocalization);
void Reset();
}
