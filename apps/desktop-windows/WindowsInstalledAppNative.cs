#nullable disable
using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

namespace Phoenix.Desktop
{
    /// <summary>Windows packaged applications resolved by the current user's Shell AppsFolder.
    /// Does not use model-supplied executables, arguments, scripts, URLs or shortcuts.
    /// </summary>
    public sealed class WindowsInstalledAppNative : IDesktopAppNative
    {
        private const uint QueryLimitedInformation = 0x1000;
        private const int InsufficientBuffer = 122;
        private const uint NoErrorUi = 2;

        private static object Member(object target, string name, BindingFlags flag, params object[] args)
        {
            return target.GetType().InvokeMember(name, flag, null, target, args);
        }

        private static void Release(object value)
        {
            if (value != null && Marshal.IsComObject(value)) Marshal.ReleaseComObject(value);
        }

        public DesktopAppEntry[] Find(string name)
        {
            var type = Type.GetTypeFromProgID("Shell.Application", true);
            if (type == null) throw new InvalidOperationException("Windows application catalog is unavailable");
            object shell = null, folder = null, items = null;
            var found = new List<DesktopAppEntry>();
            try
            {
                shell = Activator.CreateInstance(type);
                if (shell == null) throw new InvalidOperationException("Windows application catalog is unavailable");
                folder = Member(shell, "NameSpace", BindingFlags.InvokeMethod, "shell:AppsFolder");
                if (folder == null) throw new InvalidOperationException("Windows application catalog is unavailable");
                items = Member(folder, "Items", BindingFlags.InvokeMethod);
                if (items == null) throw new InvalidOperationException("Windows application catalog is unavailable");
                var count = Convert.ToInt32(Member(items, "Count", BindingFlags.GetProperty));
                if (count < 0 || count > 8192) throw new InvalidOperationException("Windows application catalog is too large to resolve safely");
                for (var index = 0; index < count; index++)
                {
                    object entry = null;
                    try
                    {
                        entry = Member(items, "Item", BindingFlags.InvokeMethod, index);
                        if (entry == null) continue;
                        var actual = Member(entry, "Name", BindingFlags.GetProperty) as string;
                        if (!string.Equals(actual, name, StringComparison.OrdinalIgnoreCase)) continue;
                        var appId = Member(entry, "Path", BindingFlags.GetProperty) as string;
                        if (appId != null) found.Add(new DesktopAppEntry(actual, appId));
                    }
                    finally { Release(entry); }
                }
                return found.ToArray();
            }
            finally { Release(items); Release(folder); Release(shell); }
        }

        public IntPtr ForegroundWindow() { return GetForegroundWindow(); }

        private static bool ProcessMatches(IntPtr hwnd, string appId)
        {
            uint pid;
            if (GetWindowThreadProcessId(hwnd, out pid) == 0 || pid == 0) return false;
            var process = OpenProcess(QueryLimitedInformation, false, pid);
            if (process == IntPtr.Zero) return false;
            try
            {
                uint length = 0;
                if (GetApplicationUserModelId(process, ref length, null) != InsufficientBuffer || length == 0 || length > 1024) return false;
                var actual = new StringBuilder((int)length);
                return GetApplicationUserModelId(process, ref length, actual) == 0
                    && string.Equals(actual.ToString(), appId, StringComparison.OrdinalIgnoreCase);
            }
            finally { CloseHandle(process); }
        }

        public bool MatchesWindow(IntPtr window, string appId)
        {
            if (window == IntPtr.Zero || !IsWindowVisible(window)) return false;
            if (ProcessMatches(window, appId)) return true;
            // Only a known packaged application frame may resolve by a child process.
            var className = new StringBuilder(128);
            if (GetClassName(window, className, className.Capacity) <= 0 ||
                !string.Equals(className.ToString(), "ApplicationFrameWindow", StringComparison.Ordinal)) return false;
            var matched = false;
            EnumChildWindows(window, (child, _) =>
            {
                matched = ProcessMatches(child, appId);
                return !matched;
            }, IntPtr.Zero);
            return matched;
        }

        public IntPtr[] VisibleWindows(string appId)
        {
            var result = new List<IntPtr>();
            EnumWindows((window, _) =>
            {
                if (MatchesWindow(window, appId)) result.Add(window);
                return true;
            }, IntPtr.Zero);
            return result.ToArray();
        }

        public bool Focus(IntPtr hwnd)
        {
            if (!IsWindowVisible(hwnd)) return false;
            if (IsIconic(hwnd)) ShowWindowAsync(hwnd, 9);
            return GetForegroundWindow() == hwnd || SetForegroundWindow(hwnd);
        }

        public uint Activate(string appId)
        {
            var clsid = new Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C");
            var type = Type.GetTypeFromCLSID(clsid, true);
            if (type == null) throw new InvalidOperationException("Windows packaged application activation is unavailable");
            object instance = null;
            try
            {
                instance = Activator.CreateInstance(type);
                var manager = instance as IApplicationActivationManager;
                if (manager == null) return 0;
                uint pid;
                var result = manager.ActivateApplication(appId, null, NoErrorUi, out pid);
                return result >= 0 ? pid : 0;
            }
            finally { Release(instance); }
        }

        [ComImport, Guid("2E941141-7F97-4756-BA1D-9DECDE894A3D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IApplicationActivationManager
        {
            [PreserveSig] int ActivateApplication(
                [MarshalAs(UnmanagedType.LPWStr)] string appUserModelId,
                [MarshalAs(UnmanagedType.LPWStr)] string arguments,
                uint options, out uint processId);
        }

        private delegate bool EnumWindowCallback(IntPtr hwnd, IntPtr data);
        [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool EnumWindows(EnumWindowCallback callback, IntPtr data);
        [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool EnumChildWindows(IntPtr parent, EnumWindowCallback callback, IntPtr data);
        [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool ShowWindowAsync(IntPtr hwnd, int command);
        [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hwnd, StringBuilder className, int maxCount);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint access, [MarshalAs(UnmanagedType.Bool)] bool inherit, uint processId);
        [DllImport("kernel32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern int GetApplicationUserModelId(IntPtr process, ref uint length, StringBuilder appId);
    }
}
