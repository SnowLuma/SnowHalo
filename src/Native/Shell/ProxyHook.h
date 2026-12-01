#pragma once
#include "../Common/ProxyConfig.h"
#include <windows.h>

namespace SnowHalo::ProxyHook {
void Register(const ProxyConfig& config);
void UpdateConfig(const ProxyConfig& config);
}
