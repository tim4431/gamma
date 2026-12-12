// Stands in for app-a\Gamma.exe and app-b\Gamma.exe in the launcher's tests
// (test/launcher.test.js): writes the folder it runs from, its working
// folder and each argument it was started with, as CommandLineToArgvW reads
// them, plus the raw command line, to record.txt in the folder above its own
// (the install folder), one per line in UTF-8, the file's last line `end`.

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
#include <shellapi.h>

#include <string>

static std::string Utf8(const std::wstring& s) {
  int n = WideCharToMultiByte(CP_UTF8, 0, s.c_str(), -1, nullptr, 0, nullptr, nullptr);
  std::string out(n > 0 ? n - 1 : 0, '\0');
  if (n > 1) WideCharToMultiByte(CP_UTF8, 0, s.c_str(), -1, &out[0], n, nullptr, nullptr);
  return out;
}

int WINAPI WinMain(HINSTANCE, HINSTANCE, LPSTR, int) {
  wchar_t self[MAX_PATH];
  DWORD n = GetModuleFileNameW(nullptr, self, MAX_PATH);
  std::wstring dir(self, n);
  dir = dir.substr(0, dir.find_last_of(L'\\'));
  std::wstring slot = dir.substr(dir.find_last_of(L'\\') + 1);
  std::wstring root = dir.substr(0, dir.find_last_of(L'\\'));

  wchar_t cwd[MAX_PATH];
  DWORD m = GetCurrentDirectoryW(MAX_PATH, cwd);

  std::string text = "slot=" + Utf8(slot) + "\n";
  text += "cwd=" + Utf8(std::wstring(cwd, m)) + "\n";
  text += "line=" + Utf8(GetCommandLineW()) + "\n";
  int argc = 0;
  LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  for (int i = 1; argv && i < argc; i++) text += "arg=" + Utf8(argv[i]) + "\n";
  text += "end\n";
  LocalFree(argv);

  std::wstring out = root + L"\\record.txt";
  std::wstring tmp = out + L".tmp";
  HANDLE file = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) return 1;
  DWORD written = 0;
  WriteFile(file, text.data(), static_cast<DWORD>(text.size()), &written, nullptr);
  CloseHandle(file);
  MoveFileExW(tmp.c_str(), out.c_str(), MOVEFILE_REPLACE_EXISTING);
  return 0;
}
