#pragma once
#include <windows.h>
#include <tlhelp32.h>
#include <delayimp.h>
#include <cstring>
#include <string>
#include <vector>

namespace SnowHalo::HookEngine {

struct HookEntry {
    const char* dllName;   // lowercase basename e.g. "ws2_32.dll", or nullptr to match any
    const char* funcName;
    void* hookFn;
    void** origPtr;
};

namespace Detail {
inline HMODULE g_selfModule = nullptr;
inline SRWLOCK g_lock = SRWLOCK_INIT;
inline std::vector<HookEntry> g_entries;

inline HMODULE(WINAPI* g_origLoadLibraryW)(LPCWSTR) = nullptr;
inline HMODULE(WINAPI* g_origLoadLibraryA)(LPCSTR) = nullptr;
inline HMODULE(WINAPI* g_origLoadLibraryExW)(LPCWSTR, HANDLE, DWORD) = nullptr;
inline HMODULE(WINAPI* g_origLoadLibraryExA)(LPCSTR, HANDLE, DWORD) = nullptr;
inline FARPROC(WINAPI* g_origGetProcAddress)(HMODULE, LPCSTR) = nullptr;

inline bool IEquals(const char* a, const char* b) {
    return a && b && _stricmp(a, b) == 0;
}

inline bool ShouldSkipModule(HMODULE mod) {
    if (!mod || (reinterpret_cast<ULONG_PTR>(mod) & 3) || mod == g_selfModule) return true;
    wchar_t path[MAX_PATH]{};
    DWORD len = GetModuleFileNameW(mod, path, ARRAYSIZE(path));
    if (!len) return true;
    std::wstring_view sv(path, len);
    auto slash = sv.find_last_of(L"\\/");
    const wchar_t* base = slash == std::wstring_view::npos ? path : path + slash + 1;
    return _wcsicmp(base, L"ntdll.dll") == 0 ||
           _wcsicmp(base, L"kernel32.dll") == 0 ||
           _wcsicmp(base, L"kernelbase.dll") == 0 ||
           _wcsicmp(base, L"ws2_32.dll") == 0 ||
           _wcsicmp(base, L"mswsock.dll") == 0;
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
    if (IEquals(symbol, "LoadLibraryW")) { if (!g_origLoadLibraryW && currentFn) g_origLoadLibraryW = reinterpret_cast<decltype(g_origLoadLibraryW)>(currentFn); return nullptr; }
    // Loader hooks are handled separately below.
    for (const auto& e : g_entries) {
        if (strcmp(e.funcName, symbol) != 0) continue;
        if (e.dllName && importDll && !IEquals(e.dllName, importDll)) {
            // Note: kernel32/api-ms-win-core-* forwarding may appear under api-ms-win-* names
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

inline void PatchModule(HMODULE mod);

inline HMODULE WINAPI HookedLoadLibraryW(LPCWSTR path) {
    auto fn = g_origLoadLibraryW ? g_origLoadLibraryW : LoadLibraryW;
    HMODULE mod = fn(path);
    if (mod) PatchModule(mod);
    return mod;
}

inline HMODULE WINAPI HookedLoadLibraryA(LPCSTR path) {
    auto fn = g_origLoadLibraryA ? g_origLoadLibraryA : LoadLibraryA;
    HMODULE mod = fn(path);
    if (mod) PatchModule(mod);
    return mod;
}

inline HMODULE WINAPI HookedLoadLibraryExW(LPCWSTR path, HANDLE file, DWORD flags) {
    auto fn = g_origLoadLibraryExW ? g_origLoadLibraryExW : LoadLibraryExW;
    HMODULE mod = fn(path, file, flags);
    if (mod && !(flags & (DONT_RESOLVE_DLL_REFERENCES | LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE))) {
        PatchModule(mod);
    }
    return mod;
}

inline HMODULE WINAPI HookedLoadLibraryExA(LPCSTR path, HANDLE file, DWORD flags) {
    auto fn = g_origLoadLibraryExA ? g_origLoadLibraryExA : LoadLibraryExA;
    HMODULE mod = fn(path, file, flags);
    if (mod && !(flags & (DONT_RESOLVE_DLL_REFERENCES | LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE))) {
        PatchModule(mod);
    }
    return mod;
}

inline FARPROC WINAPI HookedGetProcAddress(HMODULE mod, LPCSTR procName) {
    auto realGetProc = g_origGetProcAddress ? g_origGetProcAddress : GetProcAddress;
    FARPROC realFn = realGetProc(mod, procName);
    if (!realFn || !procName || reinterpret_cast<ULONG_PTR>(procName) <= 0xFFFF) return realFn;

    if (strcmp(procName, "LoadLibraryW") == 0) {
        if (!g_origLoadLibraryW) g_origLoadLibraryW = reinterpret_cast<decltype(g_origLoadLibraryW)>(realFn);
        return reinterpret_cast<FARPROC>(HookedLoadLibraryW);
    }
    if (strcmp(procName, "LoadLibraryA") == 0) {
        if (!g_origLoadLibraryA) g_origLoadLibraryA = reinterpret_cast<decltype(g_origLoadLibraryA)>(realFn);
        return reinterpret_cast<FARPROC>(HookedLoadLibraryA);
    }
    if (strcmp(procName, "LoadLibraryExW") == 0) {
        if (!g_origLoadLibraryExW) g_origLoadLibraryExW = reinterpret_cast<decltype(g_origLoadLibraryExW)>(realFn);
        return reinterpret_cast<FARPROC>(HookedLoadLibraryExW);
    }
    if (strcmp(procName, "LoadLibraryExA") == 0) {
        if (!g_origLoadLibraryExA) g_origLoadLibraryExA = reinterpret_cast<decltype(g_origLoadLibraryExA)>(realFn);
        return reinterpret_cast<FARPROC>(HookedLoadLibraryExA);
    }
    if (strcmp(procName, "GetProcAddress") == 0) {
        return reinterpret_cast<FARPROC>(HookedGetProcAddress);
    }

    std::string modName = ModuleBaseNameLower(mod);
    AcquireSRWLockShared(&g_lock);
    void* replacement = nullptr;
    for (const auto& e : g_entries) {
        if (strcmp(e.funcName, procName) != 0) continue;
        if (e.dllName && !modName.empty() && !IEquals(e.dllName, modName.c_str())) {
            // Allow kernelbase/kernel32 cross-resolution
            bool k32 = (IEquals(e.dllName, "kernel32.dll") && (modName == "kernelbase.dll" || modName == "kernel32.dll"));
            if (!k32) continue;
        }
        if (e.origPtr && !*e.origPtr && reinterpret_cast<void*>(realFn) != e.hookFn) {
            InterlockedCompareExchangePointer(e.origPtr, reinterpret_cast<void*>(realFn), nullptr);
        }
        replacement = e.hookFn;
        break;
    }
    ReleaseSRWLockShared(&g_lock);
    return replacement ? reinterpret_cast<FARPROC>(replacement) : realFn;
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

inline void PatchThunks(BYTE* base, const char* importDll, DWORD namesRva, DWORD addrRva) {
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

        if (strcmp(symbol, "LoadLibraryW") == 0) {
            if (!g_origLoadLibraryW && cur != reinterpret_cast<void*>(HookedLoadLibraryW)) g_origLoadLibraryW = reinterpret_cast<decltype(g_origLoadLibraryW)>(cur);
            hook = reinterpret_cast<void*>(HookedLoadLibraryW);
        } else if (strcmp(symbol, "LoadLibraryA") == 0) {
            if (!g_origLoadLibraryA && cur != reinterpret_cast<void*>(HookedLoadLibraryA)) g_origLoadLibraryA = reinterpret_cast<decltype(g_origLoadLibraryA)>(cur);
            hook = reinterpret_cast<void*>(HookedLoadLibraryA);
        } else if (strcmp(symbol, "LoadLibraryExW") == 0) {
            if (!g_origLoadLibraryExW && cur != reinterpret_cast<void*>(HookedLoadLibraryExW)) g_origLoadLibraryExW = reinterpret_cast<decltype(g_origLoadLibraryExW)>(cur);
            hook = reinterpret_cast<void*>(HookedLoadLibraryExW);
        } else if (strcmp(symbol, "LoadLibraryExA") == 0) {
            if (!g_origLoadLibraryExA && cur != reinterpret_cast<void*>(HookedLoadLibraryExA)) g_origLoadLibraryExA = reinterpret_cast<decltype(g_origLoadLibraryExA)>(cur);
            hook = reinterpret_cast<void*>(HookedLoadLibraryExA);
        } else if (strcmp(symbol, "GetProcAddress") == 0) {
            if (!g_origGetProcAddress && cur != reinterpret_cast<void*>(HookedGetProcAddress)) g_origGetProcAddress = reinterpret_cast<decltype(g_origGetProcAddress)>(cur);
            hook = reinterpret_cast<void*>(HookedGetProcAddress);
        } else {
            hook = FindHookFor(importDll, symbol, cur);
        }

        if (!hook || cur == hook) continue;
        DWORD oldProt{};
        if (!VirtualProtect(&addrThunk->u1.Function, sizeof(void*), PAGE_READWRITE, &oldProt)) continue;
        InterlockedExchangePointer(reinterpret_cast<void* volatile*>(&addrThunk->u1.Function), hook);
        VirtualProtect(&addrThunk->u1.Function, sizeof(void*), oldProt, &oldProt);
    }
}

inline void PatchModule(HMODULE mod) {
    if (ShouldSkipModule(mod)) return;
    auto base = reinterpret_cast<BYTE*>(mod);
    bool lockHeld = false;
    __try {
        auto dos = reinterpret_cast<IMAGE_DOS_HEADER*>(base);
        if (dos->e_magic != IMAGE_DOS_SIGNATURE) return;
        auto nt = reinterpret_cast<IMAGE_NT_HEADERS*>(base + dos->e_lfanew);
        if (nt->Signature != IMAGE_NT_SIGNATURE) return;

        AcquireSRWLockShared(&g_lock);
        lockHeld = true;
        auto imports = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT];
        if (imports.VirtualAddress && imports.Size) {
            auto entry = reinterpret_cast<IMAGE_IMPORT_DESCRIPTOR*>(base + imports.VirtualAddress);
            for (; entry->Name; ++entry) {
                const char* dll = reinterpret_cast<const char*>(base + entry->Name);
                PatchThunks(base, dll, entry->OriginalFirstThunk, entry->FirstThunk);
            }
        }
        auto delayed = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT];
        if (delayed.VirtualAddress && delayed.Size) {
            auto entry = reinterpret_cast<ImgDelayDescr*>(base + delayed.VirtualAddress);
            for (; entry->rvaDLLName; ++entry) {
                if (entry->grAttrs & dlattrRva) {
                    const char* dll = reinterpret_cast<const char*>(base + entry->rvaDLLName);
                    PatchThunks(base, dll, entry->rvaINT, entry->rvaIAT);
                }
            }
        }
        lockHeld = false;
        ReleaseSRWLockShared(&g_lock);
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        if (lockHeld) ReleaseSRWLockShared(&g_lock);
    }
}
} // namespace Detail

inline void Init(HMODULE selfModule) {
    Detail::g_selfModule = selfModule;
    HMODULE k32 = GetModuleHandleW(L"kernel32.dll");
    if (k32) {
        Detail::g_origLoadLibraryW = reinterpret_cast<decltype(Detail::g_origLoadLibraryW)>(GetProcAddress(k32, "LoadLibraryW"));
        Detail::g_origLoadLibraryA = reinterpret_cast<decltype(Detail::g_origLoadLibraryA)>(GetProcAddress(k32, "LoadLibraryA"));
        Detail::g_origLoadLibraryExW = reinterpret_cast<decltype(Detail::g_origLoadLibraryExW)>(GetProcAddress(k32, "LoadLibraryExW"));
        Detail::g_origLoadLibraryExA = reinterpret_cast<decltype(Detail::g_origLoadLibraryExA)>(GetProcAddress(k32, "LoadLibraryExA"));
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
    AcquireSRWLockExclusive(&Detail::g_lock);
    Detail::g_entries.push_back({dllName, funcName, hookFn, origPtr});
    ReleaseSRWLockExclusive(&Detail::g_lock);
}

inline void InstallAll() {
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, GetCurrentProcessId());
    if (snap == INVALID_HANDLE_VALUE) {
        Detail::PatchModule(GetModuleHandleW(nullptr));
        return;
    }
    MODULEENTRY32W me{sizeof(me)};
    if (Module32FirstW(snap, &me)) {
        do {
            Detail::PatchModule(me.hModule);
        } while (Module32NextW(snap, &me));
    }
    CloseHandle(snap);
}

inline FARPROC RealGetProcAddress(HMODULE mod, LPCSTR name) {
    auto fn = Detail::g_origGetProcAddress ? Detail::g_origGetProcAddress : GetProcAddress;
    return fn(mod, name);
}

} // namespace SnowHalo::HookEngine
