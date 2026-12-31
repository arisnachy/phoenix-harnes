#nullable disable
using System;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace Phoenix.Desktop
{
    /// <summary>Private installed app identity. App IDs never leave the trusted driver.</summary>
    public sealed class DesktopAppEntry
    {
        public string Name { get; private set; }
        public string AppId { get; private set; }
        public DesktopAppEntry(string name, string appId) { Name = name; AppId = appId; }
    }
    public sealed class DesktopAppResult
    {
        public string Status { get; private set; }
        public IntPtr Hwnd { get; private set; }
        public DesktopAppResult(string status, IntPtr hwnd) { Status = status; Hwnd = hwnd; }
    }

    /// <summary>Native OS boundary, allowing contract tests without opening applications.</summary>
    public interface IDesktopAppNative
    {
        DesktopAppEntry[] Find(string name);
        IntPtr[] VisibleWindows(string appId);
        IntPtr ForegroundWindow();
        bool MatchesWindow(IntPtr window, string appId);
        bool Focus(IntPtr hwnd);
        uint Activate(string appId);
    }

    public static class DesktopAppOpenService
    {
        private static readonly Regex AppName = new Regex(@"^[\p{L}\p{N} ._-]{2,80}\z", RegexOptions.CultureInvariant);
        private static readonly Regex PackagedAppId = new Regex(@"^[A-Za-z0-9.-]+_[A-Za-z0-9]{13}![A-Za-z0-9._-]+\z", RegexOptions.CultureInvariant);
        private static DesktopAppResult Status(string state) { return new DesktopAppResult(state, IntPtr.Zero); }

        /// <summary>Open or focus exactly one verified packaged application. No arbitrary execution fallback.</summary>
        public static async Task<DesktopAppResult> OpenAsync(string name, IDesktopAppNative native, Action authorize, int checks = 25)
        {
            if (name == null || name.Trim() != name || !AppName.IsMatch(name)) return Status("not_supported");
            authorize();
            var matches = native.Find(name).Where(entry => string.Equals(entry.Name, name, StringComparison.OrdinalIgnoreCase))
                .Select(entry => entry.AppId).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            if (matches.Length == 0) return Status("not_found");
            if (matches.Length != 1) return Status("ambiguous");
            var appId = matches[0];
            if (!PackagedAppId.IsMatch(appId)) return Status("not_supported");

            var existing = native.VisibleWindows(appId).Where(window => window != IntPtr.Zero && native.MatchesWindow(window, appId))
                .Distinct().ToArray();
            if (existing.Length != 0)
            {
                var foreground = native.ForegroundWindow();
                if (existing.Contains(foreground) && native.MatchesWindow(foreground, appId))
                    return new DesktopAppResult("focused_existing", foreground);
                if (existing.Length != 1) return Status("ambiguous");
                var window = existing[0];
                authorize();
                if (!native.MatchesWindow(window, appId)) return Status("active_unverified");
                var focused = native.Focus(window);
                if (!native.MatchesWindow(window, appId)) return Status("active_unverified");
                // Windows may refuse foreground changes from background processes.
                // The existing verified window is still present; never create a duplicate
                // or claim it is focused when the OS did not permit the change.
                return new DesktopAppResult(focused && native.ForegroundWindow() == window
                    ? "focused_existing" : "existing_verified", window);
            }

            authorize();
            // Recheck in case a matching application appeared while authorization was being acquired.
            if (native.VisibleWindows(appId).Length != 0) return Status("active_unverified");
            if (native.Activate(appId) == 0) return Status("blocked");
            // A PID alone is not evidence that an application is ready.
            var limit = Math.Min(Math.Max(checks, 1), 30);
            for (var attempt = 0; attempt < limit; attempt++)
            {
                var windows = native.VisibleWindows(appId).Where(window => window != IntPtr.Zero && native.MatchesWindow(window, appId))
                    .Distinct().ToArray();
                var foreground = native.ForegroundWindow();
                if (windows.Contains(foreground) && native.MatchesWindow(foreground, appId))
                    return new DesktopAppResult("opened_verified", foreground);
                if (windows.Length == 1 && native.MatchesWindow(windows[0], appId))
                    return new DesktopAppResult("opened_verified", windows[0]);
                if (attempt + 1 < limit) await Task.Delay(150);
            }
            return Status("active_unverified");
        }
    }
}
