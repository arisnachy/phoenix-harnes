#nullable enable
using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Phoenix.Desktop;

public static class DesktopAppOpenContractTests
{
    private sealed class Fake : IDesktopAppNative
    {
        public DesktopAppEntry[] Entries = Array.Empty<DesktopAppEntry>();
        public IntPtr[] Windows = Array.Empty<IntPtr>();
        public IntPtr Foreground;
        public bool FocusVerified = true;
        public bool ActivationVerified = true;
        public int Focuses, Activations;
        public DesktopAppEntry[] Find(string name) => Entries;
        public IntPtr[] VisibleWindows(string appId) => Windows;
        public IntPtr ForegroundWindow() => Foreground;
        public bool MatchesWindow(IntPtr window, string appId) => Array.Exists(Windows, x => x == window);
        public bool Focus(IntPtr hwnd)
        {
            Focuses++;
            if (FocusVerified) Foreground = hwnd;
            return FocusVerified;
        }
        public uint Activate(string appId)
        {
            Activations++;
            if (ActivationVerified) Windows = new[] { new IntPtr(0x123) };
            return 23;
        }
    }

    private const string Name = "Calculadora";
    private const string AppId = "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App";
    private static Fake Installed() => new() { Entries = new[] { new DesktopAppEntry(Name, AppId) } };

    public static async Task Run(List<string> failures)
    {
        var native = Installed();
        var result = await DesktopAppOpenService.OpenAsync(Name, native, () => { }, 1);
        if (result.Status != "opened_verified" || result.Hwnd != new IntPtr(0x123) || native.Activations != 1)
            failures.Add("new application must be opened and verified exactly once");

        native = Installed();
        native.Windows = new[] { new IntPtr(0x234) };
        result = await DesktopAppOpenService.OpenAsync(Name, native, () => { }, 1);
        if (result.Status != "focused_existing" || result.Hwnd != new IntPtr(0x234) || native.Focuses != 1 || native.Activations != 0)
            failures.Add("existing identity must focus without duplicate activation");

        native = Installed();
        native.Windows = new[] { new IntPtr(0x234), new IntPtr(0x345) };
        result = await DesktopAppOpenService.OpenAsync(Name, native, () => { }, 1);
        if (result.Status != "ambiguous" || native.Focuses != 0 || native.Activations != 0)
            failures.Add("ambiguous windows must not dispatch");

        native = Installed();
        native.Entries = new[] { new DesktopAppEntry(Name, AppId), new DesktopAppEntry(Name, "Other.App_8wekyb3d8bbwe!App") };
        result = await DesktopAppOpenService.OpenAsync(Name, native, () => { }, 1);
        if (result.Status != "ambiguous" || native.Activations != 0) failures.Add("ambiguous app names must not dispatch");

        native = new() { Entries = new[] { new DesktopAppEntry(Name, "C:\\Windows\\notepad.exe") } };
        result = await DesktopAppOpenService.OpenAsync(Name, native, () => { }, 1);
        if (result.Status != "not_supported" || native.Activations != 0) failures.Add("arbitrary shortcut must not dispatch");

        native = new() { Entries = new[] { new DesktopAppEntry("Other", AppId) } };
        result = await DesktopAppOpenService.OpenAsync(Name, native, () => { }, 1);
        if (result.Status != "not_found" || native.Activations != 0) failures.Add("only exact specified app names may dispatch");

        native = Installed();
        native.ActivationVerified = false;
        result = await DesktopAppOpenService.OpenAsync(Name, native, () => { }, 1);
        if (result.Status != "active_unverified" || result.Hwnd != IntPtr.Zero || native.Activations != 1)
            failures.Add("activation PID alone is not verification; do not retry");

        native = Installed();
        native.Windows = new[] { new IntPtr(0x445) };
        native.FocusVerified = false;
        result = await DesktopAppOpenService.OpenAsync(Name, native, () => { }, 1);
        if (result.Status != "existing_verified" || result.Hwnd != new IntPtr(0x445) || native.Activations != 0 || native.Focuses != 1)
            failures.Add("denied focus must preserve and report the verified existing window without a duplicate");

        native = Installed();
        var denied = false;
        try { await DesktopAppOpenService.OpenAsync(Name, native, () => throw new InvalidOperationException("paused"), 1); }
        catch (InvalidOperationException) { denied = true; }
        if (!denied || native.Activations != 0 || native.Focuses != 0) failures.Add("native pause must prevent any dispatch");
    }
}
