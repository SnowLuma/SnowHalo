#pragma once
#include <windows.h>

namespace SnowHalo::WebContentsHook {
void Install(HWND mainWindow);
void SyncConfig(bool markdownMenuEnabled, bool contextDisplayEnabled, bool hideVoiceButtons);
void Reset();
}
