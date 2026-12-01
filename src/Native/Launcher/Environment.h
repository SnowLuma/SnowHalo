#pragma once
#include "Launch.h"
#include <filesystem>

DWORD LaunchAntigravity(const std::filesystem::path& configPathOverride, DWORD& pid);
