#pragma once
#include <windows.h>
#include <delayimp.h>
#include <cstring>
#include <string>
#include <vector>

namespace SnowHalo::HookEngine {

struct HookEntry {
    const char* dllName;   // lowercase basename e.g. "kernel32.dll", or nullptr to match any
    const char* funcName;
    void* hookFn;
    void** origPtr;
};

namespace Detail {
struct PatchedSlot {
    void** slot;
    void* origFn;
};

inline std::vector<HookEntry> g_entries;
inline std::vector<PatchedSlot> g_patched;
inline FARPROC(WINAPI* g_origGetProcAddress)(HMODULE, LPCSTR) = nullptr;

inline bool IEquals(const char* a, const char* b) {
    return a && b && _stricmp(a, b) == 0;
}

inline std::string ModuleBaseNameLower(HMODULE mod) {
    wchar_t path[MAX_PATH]{};
    DWORD len = GetModuleFileNameW(mod, path, ARRAYSIZE(path));
    if (!len) return {};
    std::wstring full(path, len);
    auto slash = full.find_last_of(L"\\/");
    std::wstring base = slash == std::wstring::npos ? full : full.substr(slash + 1);
    std::string out;
    out.reserve(base.size());
    for (wchar_t ch : base) {
        if (ch >= L'A' && ch <= L'Z') out.push_back(static_cast<char>(ch - L'A' + L'a'));
        else out.push_back(static_cast<char>(ch & 0xFF));
    }
    return out;
}

inline void* FindHookFor(const char* importDll, const char* symbol, void* currentFn) {
    for (const auto& e : g_entries) {
        if (strcmp(e.funcName, symbol) != 0) continue;
        if (e.dllName && importDll && !IEquals(e.dllName, importDll)) {
            if (_strnicmp(importDll, "api-ms-win-", 11) != 0 && _strnicmp(importDll, "ext-ms-win-", 11) != 0)
                continue;
        }
        if (e.origPtr && !*e.origPtr && currentFn && currentFn != e.hookFn) {
            InterlockedCompareExchangePointer(e.origPtr, currentFn, nullptr);
        }
        return e.hookFn;
    }
    return nullptr;
}

inline FARPROC WINAPI HookedGetProcAddress(HMODULE mod, LPCSTR procName) {
    auto realGetProc = g_origGetProcAddress ? g_origGetProcAddress : GetProcAddress;
    FARPROC realFn = realGetProc(mod, procName);
    if (!realFn || !procName || reinterpret_cast<ULONG_PTR>(procName) <= 0xFFFF) return realFn;

    std::string modName;
    for (const auto& e : g_entries) {
        if (strcmp(e.funcName, procName) != 0) continue;
        if (e.dllName) {
            if (modName.empty()) modName = ModuleBaseNameLower(mod);
            if (!modName.empty() && !IEquals(e.dllName, modName.c_str())) {
                bool k32 = (IEquals(e.dllName, "kernel32.dll") && (modName == "kernelbase.dll" || modName == "kernel32.dll"));
                if (!k32) continue;
            }
        }
        if (e.origPtr && !*e.origPtr && reinterpret_cast<void*>(realFn) != e.hookFn) {
            InterlockedCompareExchangePointer(e.origPtr, reinterpret_cast<void*>(realFn), nullptr);
        }
        return reinterpret_cast<FARPROC>(e.hookFn);
    }
    return realFn;
}

inline const char* ResolveOrdinalName(const char* importDll, WORD ordinal, char* scratch, size_t scratchLen) {
    if (!importDll || !scratch || scratchLen == 0) return nullptr;
    HMODULE mod = GetModuleHandleA(importDll);
    if (!mod) return nullptr;
    auto base = reinterpret_cast<const BYTE*>(mod);
    auto dos = reinterpret_cast<const IMAGE_DOS_HEADER*>(base);
    if (dos->e_magic != IMAGE_DOS_SIGNATURE) return nullptr;
    auto nt = reinterpret_cast<const IMAGE_NT_HEADERS*>(base + dos->e_lfanew);
    if (nt->Signature != IMAGE_NT_SIGNATURE) return nullptr;
    auto expDir = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXPORT];
    if (!expDir.VirtualAddress || !expDir.Size) return nullptr;
    auto exp = reinterpret_cast<const IMAGE_EXPORT_DIRECTORY*>(base + expDir.VirtualAddress);
    if (ordinal < exp->Base) return nullptr;
    DWORD idx = ordinal - exp->Base;
    if (idx >= exp->NumberOfFunctions) return nullptr;
    auto names = reinterpret_cast<const DWORD*>(base + exp->AddressOfNames);
    auto nameOrds = reinterpret_cast<const WORD*>(base + exp->AddressOfNameOrdinals);
    for (DWORD i = 0; i < exp->NumberOfNames; ++i) {
        if (nameOrds[i] == idx) {
            const char* name = reinterpret_cast<const char*>(base + names[i]);
            strncpy_s(scratch, scratchLen, name, _TRUNCATE);
            return scratch;
        }
    }
    return nullptr;
}

inline void PatchThunks(BYTE* base, const char* importDll, DWORD namesRva, DWORD addrRva, bool hookGetProcAddress) {
    if (!namesRva || !addrRva) return;
    auto nameThunk = reinterpret_cast<IMAGE_THUNK_DATA*>(base + namesRva);
    auto addrThunk = reinterpret_cast<IMAGE_THUNK_DATA*>(base + addrRva);
    for (; nameThunk->u1.AddressOfData; ++nameThunk, ++addrThunk) {
        char ordBuf[128]{};
        const char* symbol = nullptr;
        if (IMAGE_SNAP_BY_ORDINAL(nameThunk->u1.Ordinal)) {
            symbol = ResolveOrdinalName(importDll, static_cast<WORD>(IMAGE_ORDINAL(nameThunk->u1.Ordinal)), ordBuf, sizeof(ordBuf));
        } else {
            symbol = reinterpret_cast<IMAGE_IMPORT_BY_NAME*>(base + nameThunk->u1.AddressOfData)->Name;
        }
        if (!symbol) continue;
        void* cur = reinterpret_cast<void*>(addrThunk->u1.Function);
        void* hook = nullptr;

        if (hookGetProcAddress && strcmp(symbol, "GetProcAddress") == 0) {
            if (!g_origGetProcAddress && cur != reinterpret_cast<void*>(HookedGetProcAddress)) {
                g_origGetProcAddress = reinterpret_cast<decltype(g_origGetProcAddress)>(cur);
            }
            hook = reinterpret_cast<void*>(HookedGetProcAddress);
        } else {
            hook = FindHookFor(importDll, symbol, cur);
        }

        if (!hook || cur == hook) continue;
        DWORD oldProt{};
        if (!VirtualProtect(&addrThunk->u1.Function, sizeof(void*), PAGE_READWRITE, &oldProt)) continue;
        auto** slot = reinterpret_cast<void**>(&addrThunk->u1.Function);
        InterlockedExchangePointer(slot, hook);
        VirtualProtect(&addrThunk->u1.Function, sizeof(void*), oldProt, &oldProt);
        g_patched.push_back({slot, cur});
    }
}

inline void PatchModule(HMODULE mod, bool hookGetProcAddress) {
    if (!mod || (reinterpret_cast<ULONG_PTR>(mod) & 3)) return;
    auto base = reinterpret_cast<BYTE*>(mod);
    __try {
        auto dos = reinterpret_cast<IMAGE_DOS_HEADER*>(base);
        if (dos->e_magic != IMAGE_DOS_SIGNATURE) return;
        auto nt = reinterpret_cast<IMAGE_NT_HEADERS*>(base + dos->e_lfanew);
        if (nt->Signature != IMAGE_NT_SIGNATURE) return;

        auto imports = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT];
        if (imports.VirtualAddress && imports.Size) {
            auto entry = reinterpret_cast<IMAGE_IMPORT_DESCRIPTOR*>(base + imports.VirtualAddress);
            for (; entry->Name; ++entry) {
                const char* dll = reinterpret_cast<const char*>(base + entry->Name);
                PatchThunks(base, dll, entry->OriginalFirstThunk, entry->FirstThunk, hookGetProcAddress);
            }
        }
        auto delayed = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT];
        if (delayed.VirtualAddress && delayed.Size) {
            auto entry = reinterpret_cast<ImgDelayDescr*>(base + delayed.VirtualAddress);
            for (; entry->rvaDLLName; ++entry) {
                if (entry->grAttrs & dlattrRva) {
                    const char* dll = reinterpret_cast<const char*>(base + entry->rvaDLLName);
                    PatchThunks(base, dll, entry->rvaINT, entry->rvaIAT, hookGetProcAddress);
                }
            }
        }
    } __except (EXCEPTION_EXECUTE_HANDLER) {
    }
}
} // namespace Detail

inline void Init() {
    HMODULE k32 = GetModuleHandleW(L"kernel32.dll");
    if (k32) {
        Detail::g_origGetProcAddress = reinterpret_cast<decltype(Detail::g_origGetProcAddress)>(GetProcAddress(k32, "GetProcAddress"));
    }
}

inline void Register(const char* dllName, const char* funcName, void* hookFn, void** origPtr) {
    if (origPtr && !*origPtr && dllName) {
        HMODULE mod = GetModuleHandleA(dllName);
        if (mod) {
            auto realGetProc = Detail::g_origGetProcAddress ? Detail::g_origGetProcAddress : GetProcAddress;
            *origPtr = reinterpret_cast<void*>(realGetProc(mod, funcName));
        }
    }
    Detail::g_entries.push_back({dllName, funcName, hookFn, origPtr});
}

inline void Install(bool hookGetProcAddress) {
    Detail::PatchModule(GetModuleHandleW(nullptr), hookGetProcAddress);
}

inline void Uninstall() {
    for (auto it = Detail::g_patched.rbegin(); it != Detail::g_patched.rend(); ++it) {
        if (!it->slot) continue;
        DWORD oldProt{};
        if (!VirtualProtect(it->slot, sizeof(void*), PAGE_READWRITE, &oldProt)) continue;
        InterlockedExchangePointer(it->slot, it->origFn);
        VirtualProtect(it->slot, sizeof(void*), oldProt, &oldProt);
    }
    Detail::g_patched.clear();
    Detail::g_entries.clear();
}

inline FARPROC RealGetProcAddress(HMODULE mod, LPCSTR name) {
    auto fn = Detail::g_origGetProcAddress ? Detail::g_origGetProcAddress : GetProcAddress;
    return fn(mod, name);
}

} // namespace SnowHalo::HookEngine
