using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class Program {
  [StructLayout(LayoutKind.Sequential)]
  private struct LASTINPUTINFO {
    public uint cbSize;
    public uint dwTime;
  }

  private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

  [DllImport("user32.dll")]
  private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

  [DllImport("kernel32.dll")]
  private static extern uint GetTickCount();

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr h);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool QueryFullProcessImageName(IntPtr hProcess, uint flags, StringBuilder exeName, ref uint size);

  private static string EscapeJson(string s) {
    if (string.IsNullOrEmpty(s)) return "";
    var sb = new StringBuilder(s.Length + 8);
    for (int i = 0; i < s.Length; i++) {
      char c = s[i];
      if (c == '\\') sb.Append("\\\\");
      else if (c == '"') sb.Append("\\\"");
      else if (c == '\n') sb.Append("\\n");
      else if (c == '\r') sb.Append("\\r");
      else if (c == '\t') sb.Append("\\t");
      else if (c < 0x20) sb.AppendFormat("\\u{0:x4}", (int)c);
      else sb.Append(c);
    }
    return sb.ToString();
  }

  private static string ResolveProcessName(uint pid, StringBuilder pathSb) {
    if (pid == 0) return "";
    IntPtr hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (hProc != IntPtr.Zero) {
      try {
        uint cap = (uint)pathSb.Capacity;
        if (QueryFullProcessImageName(hProc, 0, pathSb, ref cap) && cap > 0) {
          string full = pathSb.ToString(0, (int)cap);
          int slash = full.LastIndexOf('\\');
          string file = slash >= 0 ? full.Substring(slash + 1) : full;
          if (file.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) {
            file = file.Substring(0, file.Length - 4);
          }
          if (file.Length > 0) return file;
        }
      } finally {
        CloseHandle(hProc);
      }
    }
    try {
      using (Process proc = Process.GetProcessById((int)pid)) {
        return proc.ProcessName ?? "";
      }
    } catch {
      return "";
    }
  }

  public static void Main() {
    Console.InputEncoding = Encoding.UTF8;
    Console.OutputEncoding = Encoding.UTF8;
    var titleSb = new StringBuilder(512);
    var pathSb = new StringBuilder(1024);
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      if (line == "EXIT") break;
      if (line != "QUERY") continue;

      string appName = "";
      string title = "";
      IntPtr w = GetForegroundWindow();
      if (w != IntPtr.Zero) {
        uint pid = 0;
        GetWindowThreadProcessId(w, out pid);
        if (pid > 0) {
          appName = ResolveProcessName(pid, pathSb);
        }
        titleSb.Length = 0;
        GetWindowText(w, titleSb, titleSb.Capacity);
        title = titleSb.ToString();
      }

      int idleSec = 0;
      var lii = new LASTINPUTINFO();
      lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
      if (GetLastInputInfo(ref lii)) {
        uint elapsed = unchecked(GetTickCount() - lii.dwTime);
        idleSec = (int)(elapsed / 1000u);
      }

      string json = "{\"app\":\"" + EscapeJson(appName) + "\",\"title\":\"" + EscapeJson(title) + "\",\"idleSec\":" + idleSec + "}";
      Console.Out.WriteLine(Convert.ToBase64String(Encoding.UTF8.GetBytes(json)));
      Console.Out.Flush();
    }
  }
}
