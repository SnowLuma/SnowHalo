#pragma once
#include <windows.h>

namespace SnowHalo::WebContentsHook {
void Install(HWND mainWindow);
void SetMarkdownMenuEnabled(bool enabled);
void Reset();
}
