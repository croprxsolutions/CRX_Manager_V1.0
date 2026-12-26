// Tiny forwarder: gh.exe / codex.exe in the sandbox run `node <mocks>/<name>.mjs <args>`.
// It must be a real .exe: hooks call spawnSync("gh") without a shell, and Windows then finds
// only .exe files, so a .cmd stand-in would be skipped and the real program used instead.
using System;
using System.Diagnostics;
using System.IO;

static class Shim {
  static int Main() {
    string exe = Process.GetCurrentProcess().MainModule.FileName;
    string lib = Environment.GetEnvironmentVariable("DESK_LIB");
    if (string.IsNullOrEmpty(lib)) { Console.Error.WriteLine("DESK_LIB is not set: this stand-in only works inside an eval run."); return 1; }
    string script = Path.Combine(lib, Path.GetFileNameWithoutExtension(exe) + ".mjs");
    string raw = Environment.CommandLine;
    int i = 0;
    if (raw.StartsWith("\"")) { i = raw.IndexOf('"', 1) + 1; } else { while (i < raw.Length && raw[i] != ' ') i++; }
    var start = new ProcessStartInfo("node", "\"" + script + "\" " + raw.Substring(i));
    start.UseShellExecute = false;
    using (var child = Process.Start(start)) { child.WaitForExit(); return child.ExitCode; }
  }
}
