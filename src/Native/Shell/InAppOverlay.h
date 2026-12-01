#pragma once
#include "../Common/ProxyConfig.h"
#include <windows.h>

namespace SnowHalo {

class InAppOverlay {
public:
    void Apply(HWND mainWindow, const ProxyConfig& config);
    void Reset();
};

} // namespace SnowHalo
