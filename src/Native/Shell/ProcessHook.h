#pragma once
#include "../Common/ProxyConfig.h"
#include <windows.h>

namespace SnowHalo::ProcessHook {
void Register(HMODULE selfModule, const ProxyConfig& config);
}
