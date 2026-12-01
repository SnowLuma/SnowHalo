#pragma once
#include "../Common/ProxyConfig.h"
#include <cstdint>

namespace SnowHalo::ProxyBridge {
uint16_t EnsureRunning(const ProxyConfig& config);
void Shutdown();
}
