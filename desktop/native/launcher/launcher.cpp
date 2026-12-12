// Gamma's launcher: installed as $INSTDIR\Gamma.exe by the Windows installer
// (desktop/docs/architecture.md "In-app updates"). The app itself sits in one
// of two folders beside it, app-a\ or app-b\, and the file `current` beside
// it names the one to start. Everything that starts Gamma points here (the
// shortcuts, the file types, "Open with Gamma" on folders, the login item),
// so an update only ever writes a whole version into the other folder and
// then replaces `current` in one step: whatever starts next starts the new
// version, and the running one is never touched.
//
// This program starts <folder>\Gamma.exe with its own arguments, as given,
// in its own working folder and window state, and exits. It falls back to
// the other folder when `current` is missing, names neither folder, or names
// one whose Gamma.exe does not start.

#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif

#include <windows.h>

#include <cwchar>
#include <string>

static const wchar_t* const kSlots[] = {L"app-a", L"app-b"};

// This program's full path.
static std::wstring OwnPath() {
  std::wstring path(MAX_PATH, L'\0');
  for (;;) {
    DWORD n = GetModuleFileNameW(nullptr, &path[0], static_cast<DWORD>(path.size()));
    if (n == 0) return L"";
    if (n < path.size()) {
      path.resize(n);
      return path;
    }
    path.resize(path.size() * 2);
  }
}

// The folder `current` names: 0 for app-a, 1 for app-b, -1 when it is
// missing or names neither. Opened with every share mode and closed at
// once: an update renaming its new `current` over this one in that instant
// is refused, and tries again (lib/stage.js retry).
static int CurrentSlot(const std::wstring& folder) {
  HANDLE file = CreateFileW((folder + L"\\current").c_str(), GENERIC_READ,
                            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
                            FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) return -1;
  char text[32] = {};
  DWORD read = 0;
  BOOL ok = ReadFile(file, text, sizeof(text) - 1, &read, nullptr);
  CloseHandle(file);
  if (!ok) return -1;
  std::string name(text, read);
  size_t end = name.find_last_not_of(" \t\r\n");
  name = end == std::string::npos ? "" : name.substr(0, end + 1);
  if (name == "app-a") return 0;
  if (name == "app-b") return 1;
  return -1;
}

// The arguments of this program's command line, as typed: what follows the
// program name, read the way CommandLineToArgvW reads argv[0] (up to the
// closing quote when it starts with one, else up to the first space or
// tab), less the spaces and tabs after it. A program name that is this
// program's full path left unquoted, spaces and all (a caller that passed
// its own command line to CreateProcess), is skipped whole.
static const wchar_t* Arguments(const wchar_t* line, const std::wstring& self) {
  const wchar_t* p = line;
  size_t n = self.size();
  if (n && *p != L'"' && CompareStringOrdinal(p, static_cast<int>(wcsnlen(p, n)), self.c_str(), static_cast<int>(n), TRUE) == CSTR_EQUAL &&
      (p[n] == L'\0' || p[n] == L' ' || p[n] == L'\t')) {
    p += n;
  } else if (*p == L'"') {
    p++;
    while (*p && *p != L'"') p++;
    if (*p == L'"') p++;
  } else {
    while (*p && *p != L' ' && *p != L'\t') p++;
  }
  while (*p == L' ' || *p == L'\t') p++;
  return p;
}

// Starts `exe` with `args`, the window state and working folder this
// program was given; true when it started. Created suspended so that it may
// take the foreground (it may hand over to a running Gamma, which then
// comes forward) before its first instruction runs.
static bool Start(const std::wstring& exe, const wchar_t* args) {
  if (GetFileAttributesW(exe.c_str()) == INVALID_FILE_ATTRIBUTES) return false;
  std::wstring line = L"\"" + exe + L"\"";
  if (*args) line += std::wstring(L" ") + args;

  STARTUPINFOW si;
  GetStartupInfoW(&si);
  si.cb = sizeof(si);
  si.lpReserved = nullptr;
  si.cbReserved2 = 0;
  si.lpReserved2 = nullptr;
  if (si.dwFlags & STARTF_USESTDHANDLES) {
    si.dwFlags &= ~STARTF_USESTDHANDLES;
    si.hStdInput = si.hStdOutput = si.hStdError = nullptr;
  }

  PROCESS_INFORMATION pi = {};
  if (!CreateProcessW(exe.c_str(), &line[0], nullptr, nullptr, FALSE, CREATE_SUSPENDED, nullptr, nullptr, &si, &pi)) {
    return false;
  }
  AllowSetForegroundWindow(pi.dwProcessId);
  ResumeThread(pi.hThread);
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  return true;
}

int WINAPI WinMain(HINSTANCE, HINSTANCE, LPSTR, int) {
  // Load nothing from beside this program or the working folder.
  SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);

  std::wstring self = OwnPath();
  std::wstring folder = self.substr(0, self.find_last_of(L'\\'));
  const wchar_t* args = Arguments(GetCommandLineW(), self);
  int first = CurrentSlot(folder);
  if (first < 0) first = 0;
  for (int i = 0; i < 2; i++) {
    int slot = (first + i) % 2;
    if (Start(folder + L"\\" + kSlots[slot] + L"\\Gamma.exe", args)) return 0;
  }
  MessageBoxW(nullptr,
              L"Gamma could not start: its files are missing from this folder.\n\n"
              L"Install Gamma again from https://github.com/tim4431/Gamma/releases. "
              L"Your libraries and settings are kept.",
              L"Gamma", MB_OK | MB_ICONERROR);
  return 1;
}
