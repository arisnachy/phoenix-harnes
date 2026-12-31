using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Phoenix.Desktop;

/// <summary>
/// Native Phoenix desktop shell. The left WebView hosts Phoenix itself; the right WebView is a
/// real Edge/Chromium browser surface that stays inside the same application window.
/// </summary>
internal sealed class PhoenixDesktopWindow : Form
{
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();
    private readonly Uri phoenixUri;
    private readonly SplitContainer split = new();
    private readonly WebView2 phoenixView = new();
    private readonly WebView2 browserView = new();
    private readonly DesktopLivePane desktopLive = new();
    private readonly DesktopWindowsState windowsState = new();
    private ToolStrip? browserToolbar;
    private ToolStrip? browserDebugStrip;
    private readonly ToolStripLabel browserDebugStatus = new("Kira · navegador sin iniciar");
    private readonly ToolStripButton browserInspectButton = new("Inspeccionar");
    private readonly ToolStripButton browserDevToolsButton = new("Depurar");
    private bool browserPageReady;
    private string? lastBrowserError;
    private DateTimeOffset? lastBrowserInspectionAt;
    private string lastBrowserAction = "Sin actividad del navegador";
    private readonly ToolStripTextBox address = new();
    private readonly ToolStripButton backButton = new("←");
    private readonly ToolStripButton forwardButton = new("→");
    private readonly Panel startupOverlay = new();
    private readonly Label startupStatus = new();
    private readonly Label startupSpinner = new();
    private readonly System.Windows.Forms.Timer startupAnimationTimer = new() { Interval = 120 };
    private int startupAnimationFrame;
    private bool initialized;
    private bool runtimeReady;
    private bool applyingBrowserLayout;
    private int? browserWidthOverride;
    private Task? browserInitializationTask;
    private DateTimeOffset lastPhoenixNavigationAt = DateTimeOffset.MinValue;
    private int phoenixNavigationRetryCount;
    private bool phoenixNavigationRetryScheduled;
    private bool phoenixNavigationInFlight;

    // Exposed to the native smoke test so CI verifies the real SplitContainer state,
    // not only the pure layout contract.
    internal bool IsBrowserPaneVisible => !split.Panel2Collapsed;
    internal bool RuntimeReady => runtimeReady;
    internal bool IsStartupOverlayVisible => startupOverlay.Visible;

    internal event EventHandler? LogoutRequested;

    internal PhoenixDesktopWindow(Uri phoenixUri, bool initializeWebViewsOnShow = true)
    {
        this.phoenixUri = phoenixUri;
        Text = "Phoenix";
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1440, 900);
        MinimumSize = new Size(980, 640);
        WindowState = FormWindowState.Maximized;
        KeyPreview = true;

        split.Dock = DockStyle.Fill;
        split.Orientation = Orientation.Vertical;
        split.SplitterWidth = 6;
        // Collapse immediately, before the first paint. Waiting for Shown caused a visible
        // half-chat/half-browser flash on startup and made Phoenix look as if the browser owned
        // half the application even when no page had been requested.
        split.Panel2Collapsed = BrowserLayout.StartCollapsed;

        phoenixView.Dock = DockStyle.Fill;
        browserView.Dock = DockStyle.Fill;
        split.Panel1.Controls.Add(phoenixView);

        BuildStartupOverlay();
        split.Panel1.Controls.Add(startupOverlay);
        startupOverlay.BringToFront();

        browserToolbar = BuildBrowserToolbar();
        browserDebugStrip = BuildBrowserDebugStrip();
        split.Panel2.Controls.Add(browserView);
        split.Panel2.Controls.Add(browserToolbar);
        split.Panel2.Controls.Add(browserDebugStrip);
        split.Panel2.Controls.Add(desktopLive);
        desktopLive.Dock = DockStyle.Fill;
        desktopLive.Visible = false;
        desktopLive.CloseRequested += (_, _) => SetBrowserVisible(false);
        Controls.Add(split);

        // SplitContainer validates min sizes against its current Width. During construction the
        // control has not been laid out yet, so apply geometry only after WinForms has a real size.
        // The chat owns the full window at startup; the compact browser appears only when invoked.
        Shown += (_, _) => { ApplyInitialSplitLayout(); windowsState.Start(); };
        split.Resize += (_, _) => { if (!split.Panel2Collapsed) ApplyBrowserSplitLayout(); };
        split.SplitterMoved += (_, _) =>
        {
            if (applyingBrowserLayout || split.Panel2Collapsed) return;
            var width = Math.Max(0, split.ClientSize.Width - split.SplitterDistance - split.SplitterWidth);
            if (width > 0) browserWidthOverride = width;
        };
        if (initializeWebViewsOnShow)
            Shown += async (_, _) => await InitializeAsync();
        KeyDown += OnWindowKeyDown;
    }

    private void ApplyInitialSplitLayout()
    {
        split.Panel2Collapsed = BrowserLayout.StartCollapsed;
        if (!split.Panel2Collapsed)
            ApplyBrowserSplitLayout();
    }

    private void ApplyBrowserSplitLayout()
    {
        if (applyingBrowserLayout || split.Panel2Collapsed)
            return;

        var width = split.ClientSize.Width;
        if (width <= split.SplitterWidth + 2)
            return;

        applyingBrowserLayout = true;
        try
        {
            const int desiredLeftMin = BrowserLayout.MinimumChatWidth;
            const int desiredRightMin = BrowserLayout.MinimumBrowserWidth;
            var desiredBrowserWidth = browserWidthOverride ?? BrowserLayout.PreferredBrowserWidth(width);

            // Reset constraints before moving the splitter, then restore as much of the desired
            // geometry as the actual window width can safely accommodate.
            split.Panel1MinSize = 0;
            split.Panel2MinSize = 0;

            var maxDistance = Math.Max(1, width - desiredRightMin - split.SplitterWidth);
            var minDistance = Math.Min(desiredLeftMin, maxDistance);
            var desiredDistance = width - desiredBrowserWidth - split.SplitterWidth;
            var distance = Math.Clamp(desiredDistance, minDistance, maxDistance);
            split.SplitterDistance = distance;
            split.Panel1MinSize = Math.Min(desiredLeftMin, distance);

            var availableRight = Math.Max(0, width - distance - split.SplitterWidth);
            split.Panel2MinSize = Math.Min(desiredRightMin, availableRight);
        }
        finally
        {
            applyingBrowserLayout = false;
        }
    }

    internal void ShowAndActivate()
    {
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        BringToFront();
    }

    internal void PrepareForAppEntry()
    {
        if (IsDisposed) return;
        if (InvokeRequired)
        {
            try { BeginInvoke((Action)PrepareForAppEntry); } catch { }
            return;
        }

        // Re-entering Phoenix must never resurrect an old browser split as if it were the app
        // itself. Keep the browser session available in memory, but return the visible surface to
        // chat-first every time the user opens Phoenix from the EXE or tray.
        if (DesktopStartupContract.ReentryCollapsesBrowser && !split.Panel2Collapsed)
            SetBrowserVisible(false);

        RefreshPhoenixOnEntry();
    }

    internal void RefreshPhoenixOnEntry()
    {
        if (IsDisposed || !runtimeReady || phoenixView.CoreWebView2 is null) return;
        if (InvokeRequired)
        {
            try { BeginInvoke((Action)RefreshPhoenixOnEntry); } catch { }
            return;
        }

        // MarkRuntimeReady may have navigated moments before ShowWindow runs. Avoid a duplicate
        // first-load request while still guaranteeing that later tray/second-launch entries refresh.
        // A WebView navigation can also take longer than the debounce window, so never overlap an
        // in-flight loopback load with another Navigate() call.
        if (phoenixNavigationInFlight
            || DateTimeOffset.UtcNow - lastPhoenixNavigationAt < TimeSpan.FromSeconds(1))
            return;

        _ = NavigatePhoenixFreshAsync();
    }

    internal void MarkRuntimeUnavailable()
    {
        if (IsDisposed) return;
        if (InvokeRequired)
        {
            try { BeginInvoke((Action)MarkRuntimeUnavailable); } catch { }
            return;
        }

        runtimeReady = false;
    }

    internal void SetStartupStatus(string text, bool isError = false)
    {
        if (IsDisposed) return;
        if (InvokeRequired)
        {
            try { BeginInvoke((Action)(() => SetStartupStatus(text, isError))); } catch { }
            return;
        }

        startupStatus.Text = text;
        startupStatus.ForeColor = isError ? Color.Firebrick : SystemColors.ControlText;
        startupSpinner.ForeColor = isError ? Color.Firebrick : SystemColors.ControlText;
        startupOverlay.Visible = true;
        startupOverlay.BringToFront();
        if (!startupAnimationTimer.Enabled)
            startupAnimationTimer.Start();
    }

    internal void MarkRuntimeReady()
    {
        if (IsDisposed) return;
        if (InvokeRequired)
        {
            try { BeginInvoke((Action)MarkRuntimeReady); } catch { }
            return;
        }

        runtimeReady = true;
        phoenixNavigationRetryCount = 0;
        phoenixNavigationRetryScheduled = false;
        SetStartupStatus("Abriendo Phoenix…");
        if (phoenixView.CoreWebView2 is not null)
            _ = NavigatePhoenixFreshAsync();
    }

    private Task NavigatePhoenixFreshAsync()
    {
        var core = phoenixView.CoreWebView2;
        if (core is null || phoenixNavigationInFlight)
            return Task.CompletedTask;

        var navigationBase = DesktopPhoenixLoopback.NavigationBase(phoenixUri, phoenixNavigationRetryCount);
        var launchUri = new UriBuilder(navigationBase);
        var existingQuery = launchUri.Query.TrimStart('?');
        var prefix = string.IsNullOrWhiteSpace(existingQuery) ? string.Empty : existingQuery + "&";
        launchUri.Query = $"{prefix}surface=desktop&shellVersion={Uri.EscapeDataString(Application.ProductVersion)}&launch={DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}";

        // The launch query already cache-busts the HTML shell. Clearing the entire Chromium cache
        // here made every entry slower and, more importantly, inserted an await between deciding
        // to navigate and recording that navigation. MarkRuntimeReady + ShowWindow could therefore
        // issue two competing Navigate() calls and WebView2 sometimes surfaced the loser as Unknown.
        lastPhoenixNavigationAt = DateTimeOffset.UtcNow;
        phoenixNavigationInFlight = true;
        try
        {
            DesktopLog.Write($"Phoenix WebView navigating to {launchUri.Uri} (retry={phoenixNavigationRetryCount}).");
            core.Navigate(launchUri.Uri.ToString());
        }
        catch
        {
            phoenixNavigationInFlight = false;
            throw;
        }

        return Task.CompletedTask;
    }

    private async Task RetryPhoenixNavigationAsync(int attempt)
    {
        if (phoenixNavigationRetryScheduled || IsDisposed || !runtimeReady)
            return;

        phoenixNavigationRetryScheduled = true;
        try
        {
            await Task.Delay(DesktopNavigationRecovery.RetryDelayMilliseconds(attempt));
            if (IsDisposed || !runtimeReady || phoenixView.CoreWebView2 is null)
                return;

            await NavigatePhoenixFreshAsync();
        }
        catch (Exception ex)
        {
            DesktopLog.Write("Phoenix WebView retry failed before navigation.", ex);
        }
        finally
        {
            phoenixNavigationRetryScheduled = false;
        }
    }

    internal Task ClearSessionAsync()
    {
        if (IsDisposed) return Task.CompletedTask;
        if (!InvokeRequired) return ClearSessionCoreAsync();

        var completion = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        try
        {
            BeginInvoke((Action)(async () =>
            {
                try
                {
                    await ClearSessionCoreAsync();
                    completion.SetResult();
                }
                catch (Exception ex)
                {
                    completion.SetException(ex);
                }
            }));
        }
        catch (Exception ex)
        {
            completion.SetException(ex);
        }
        return completion.Task;
    }

    private async Task ClearSessionCoreAsync()
    {
        var core = phoenixView.CoreWebView2;
        if (core is null) return;

        var origin = $"{phoenixUri.Scheme}://{phoenixUri.Host}:{phoenixUri.Port}";
        try
        {
            await core.CallDevToolsProtocolMethodAsync(
                "Storage.clearDataForOrigin",
                JsonSerializer.Serialize(new { origin, storageTypes = "all" }));
            await core.CallDevToolsProtocolMethodAsync("Network.clearBrowserCookies", "{}");
            await core.CallDevToolsProtocolMethodAsync("Network.clearBrowserCache", "{}");
        }
        finally
        {
            core.Navigate("about:blank");
        }
    }

    private void BuildStartupOverlay()
    {
        startupOverlay.Dock = DockStyle.Fill;
        startupOverlay.BackColor = SystemColors.Window;

        var spinnerFrames = new[] { "◐", "◓", "◑", "◒" };
        startupAnimationTimer.Tick += (_, _) =>
        {
            if (!startupOverlay.Visible)
            {
                startupAnimationTimer.Stop();
                return;
            }

            startupAnimationFrame = (startupAnimationFrame + 1) % spinnerFrames.Length;
            startupSpinner.Text = spinnerFrames[startupAnimationFrame];
        };

        var title = new Label
        {
            AutoSize = true,
            Text = "Phoenix",
            Font = new Font(SystemFonts.MessageBoxFont.FontFamily, 28, FontStyle.Bold),
            ForeColor = SystemColors.ControlText,
            Anchor = AnchorStyles.None,
        };

        startupSpinner.AutoSize = true;
        startupSpinner.Text = spinnerFrames[0];
        startupSpinner.Font = new Font(SystemFonts.MessageBoxFont.FontFamily, 20, FontStyle.Regular);
        startupSpinner.ForeColor = SystemColors.ControlText;

        startupStatus.AutoSize = false;
        startupStatus.TextAlign = ContentAlignment.MiddleCenter;
        startupStatus.Font = new Font(SystemFonts.MessageBoxFont.FontFamily, 12, FontStyle.Regular);
        startupStatus.ForeColor = SystemColors.ControlText;
        startupStatus.Dock = DockStyle.Fill;
        startupStatus.Padding = new Padding(30, 125, 30, 30);
        startupStatus.Text = DesktopStartupContract.InitialStatus;

        startupOverlay.Controls.Add(startupStatus);
        startupOverlay.Controls.Add(startupSpinner);
        startupOverlay.Controls.Add(title);
        startupOverlay.Resize += (_, _) =>
        {
            title.Left = Math.Max(16, (startupOverlay.ClientSize.Width - title.Width) / 2);
            title.Top = Math.Max(32, (startupOverlay.ClientSize.Height / 2) - 105);
            startupSpinner.Left = Math.Max(16, (startupOverlay.ClientSize.Width - startupSpinner.Width) / 2);
            startupSpinner.Top = Math.Max(80, (startupOverlay.ClientSize.Height / 2) - 18);
        };
        startupAnimationTimer.Start();
    }

    private ToolStrip BuildBrowserToolbar()
    {
        var toolbar = new ToolStrip
        {
            Dock = DockStyle.Top,
            GripStyle = ToolStripGripStyle.Hidden,
            Stretch = true,
        };

        backButton.ToolTipText = "Atrás";
        forwardButton.ToolTipText = "Adelante";
        var reload = new ToolStripButton("↻") { ToolTipText = "Recargar" };
        var home = new ToolStripButton("⌂") { ToolTipText = "Inicio" };
        var go = new ToolStripButton("Ir");
        var close = new ToolStripButton("×") { Alignment = ToolStripItemAlignment.Right, ToolTipText = "Ocultar navegador (F9 para volver a abrir)" };

        address.AutoSize = false;
        address.Width = 260;
        address.ToolTipText = "Dirección o búsqueda";

        backButton.Click += (_, _) => { if (browserView.CanGoBack) browserView.GoBack(); };
        forwardButton.Click += (_, _) => { if (browserView.CanGoForward) browserView.GoForward(); };
        reload.Click += (_, _) =>
        {
            if (browserView.CoreWebView2 is not null)
                browserView.Reload();
        };
        home.Click += (_, _) => NavigateBrowser("about:blank");
        go.Click += (_, _) => NavigateBrowser(address.Text);
        close.Click += (_, _) => SetBrowserVisible(false);
        address.KeyDown += (_, e) =>
        {
            if (e.KeyCode != Keys.Enter) return;
            e.SuppressKeyPress = true;
            NavigateBrowser(address.Text);
        };

        toolbar.Items.Add(backButton);
        toolbar.Items.Add(forwardButton);
        toolbar.Items.Add(reload);
        toolbar.Items.Add(home);
        toolbar.Items.Add(new ToolStripSeparator());
        toolbar.Items.Add(address);
        toolbar.Items.Add(go);
        toolbar.Items.Add(close);
        return toolbar;
    }

    private ToolStrip BuildBrowserDebugStrip()
    {
        var strip = new ToolStrip
        {
            Dock = DockStyle.Bottom,
            GripStyle = ToolStripGripStyle.Hidden,
            Stretch = true,
            BackColor = Color.FromArgb(248, 250, 252),
            ForeColor = Color.FromArgb(51, 65, 85),
        };
        browserDebugStatus.ToolTipText = "Estado real del WebView, no una prueba de que Kira haya visto u oído contenido.";
        browserInspectButton.ToolTipText = "Inspeccionar esta página y registrar evidencia de su contenido visible.";
        browserDevToolsButton.ToolTipText = "Abrir las herramientas de desarrollo de Edge para depurar el navegador.";
        browserInspectButton.Click += async (_, _) =>
        {
            try { _ = await InspectBrowserAsync(); }
            catch (Exception ex)
            {
                lastBrowserError = ex.GetType().Name;
                SetBrowserDebugStatus("Kira · inspección fallida (" + lastBrowserError + ")");
                DesktopLog.Write("Browser inspection failed", ex);
            }
        };
        browserDevToolsButton.Click += (_, _) =>
        {
            if (browserView.CoreWebView2 is null)
            {
                SetBrowserDebugStatus("Kira · abre una página antes de depurar");
                return;
            }
            browserView.CoreWebView2.OpenDevToolsWindow();
            SetBrowserDebugStatus("Kira · herramientas de desarrollo abiertas");
        };
        strip.Items.Add(browserDebugStatus);
        strip.Items.Add(new ToolStripSeparator());
        strip.Items.Add(browserInspectButton);
        strip.Items.Add(browserDevToolsButton);
        return strip;
    }

    private void SetBrowserDebugStatus(string message)
    {
        if (IsDisposed) return;
        browserDebugStatus.Text = message;
        lastBrowserAction = message;
        DesktopLog.Write("Browser perception: " + message);
    }

    private async Task InitializeAsync()
    {
        if (initialized) return;
        initialized = true;

        // CoreWebView2Environment.CreateAsync can spend several seconds in synchronous native
        // startup before returning an incomplete Task on a cold profile. Yield once so the Shown
        // event can finish and Windows can paint the Phoenix startup surface before WebView2 does
        // any cold-start work. The installer pre-warms this profile, but portable/direct EXE
        // launches must remain visibly responsive too.
        await Task.Yield();

        try
        {
            var shellProfile = DesktopPhoenixLoopback.ShellProfilePath(Program.InstallRoot);
            Directory.CreateDirectory(shellProfile);
            var shellOptions = new CoreWebView2EnvironmentOptions
            {
                // The Phoenix shell only talks to the local runtime. Bypass Windows/VPN/system
                // proxies here so a proxy cannot turn a healthy 127.0.0.1 server into WebView2
                // "Unknown" navigation failures. The separate user browser WebView keeps normal
                // system proxy behavior.
                AdditionalBrowserArguments = DesktopPhoenixLoopback.ShellBrowserArguments,
            };
            DesktopLog.Write($"Initializing Phoenix WebView profile at {shellProfile} with {DesktopPhoenixLoopback.ShellBrowserArguments}.");
            var shellEnvironment = await CoreWebView2Environment.CreateAsync(null, shellProfile, shellOptions);
            await phoenixView.EnsureCoreWebView2Async(shellEnvironment);
            ConfigureWebView(phoenixView.CoreWebView2, isPhoenixSurface: true);
            phoenixView.CoreWebView2.WebMessageReceived += (_, e) => HandlePhoenixMessage(e.WebMessageAsJson);
            phoenixView.CoreWebView2.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                if (e.IsUserInitiated)
                    OpenBrowser(e.Uri);
                else
                    DesktopLog.Write($"Blocked background new-window request from the Phoenix shell: {e.Uri}");
            };
            phoenixView.CoreWebView2.NavigationStarting += (_, e) =>
            {
                if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var target)) return;
                if (IsPhoenixUri(target)) return;
                e.Cancel = true;
                if (e.IsUserInitiated)
                    OpenBrowser(target.ToString());
                else
                    DesktopLog.Write($"Blocked background external navigation from the Phoenix shell: {target}; canonical={phoenixUri}.");
            };
            phoenixView.CoreWebView2.NavigationCompleted += (_, e) =>
            {
                // Release the single-flight gate for every completion, including completions that
                // arrive while the runtime is being restarted.
                phoenixNavigationInFlight = false;
                if (!runtimeReady) return;
                if (e.IsSuccess)
                {
                    phoenixNavigationRetryCount = 0;
                    phoenixNavigationRetryScheduled = false;
                    startupOverlay.Visible = false;
                    startupAnimationTimer.Stop();
                    return;
                }

                var status = e.WebErrorStatus.ToString();
                if (DesktopNavigationRecovery.IsTransient(status)
                    && phoenixNavigationRetryCount < DesktopNavigationRecovery.MaxRetries)
                {
                    phoenixNavigationRetryCount++;
                    SetStartupStatus("Phoenix está terminando de iniciar…");
                    DesktopLog.Write($"Transient Phoenix WebView navigation failure: {status}; retry {phoenixNavigationRetryCount}/{DesktopNavigationRecovery.MaxRetries}.");
                    _ = RetryPhoenixNavigationAsync(phoenixNavigationRetryCount);
                    return;
                }

                var failedSource = phoenixView.Source?.ToString() ?? "(sin URL)";
                SetStartupStatus($"Phoenix está activo, pero la interfaz no pudo cargarse ({status}).\n\nPhoenix intentó reparar la conexión local automáticamente.\n\nDiagnóstico: {Program.LogPath}", isError: true);
                DesktopLog.Write($"Phoenix WebView navigation failed after retries: status={status}; source={failedSource}; retryCount={phoenixNavigationRetryCount}; profile={DesktopPhoenixLoopback.ShellProfilePath(Program.InstallRoot)}");
            };
            await phoenixView.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(BridgeScript);

            // Chat-first startup: do not initialize the second Chromium surface here.
            // The browser pane is created lazily on the first page request so it cannot delay
            // conversation hydration or steal half of the first rendered frame.
            if (runtimeReady)
                await NavigatePhoenixFreshAsync();
        }
        catch (WebView2RuntimeNotFoundException ex)
        {
            DesktopLog.Write("WebView2 Runtime is not installed", ex);
            SetStartupStatus("Phoenix necesita Microsoft Edge WebView2 Runtime. Instálalo y vuelve a abrir Phoenix.", isError: true);
            MessageBox.Show(
                "Phoenix necesita Microsoft Edge WebView2 Runtime para mostrar el navegador embebido. Instala WebView2 Runtime y vuelve a abrir Phoenix.",
                "Phoenix · navegador embebido",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }
        catch (Exception ex)
        {
            DesktopLog.Write("Embedded WebView initialization failed", ex);
            SetStartupStatus($"Phoenix no pudo iniciar su interfaz.\n\n{ex.Message}\n\nDiagnóstico: {Program.LogPath}", isError: true);
            MessageBox.Show(
                $"Phoenix no pudo iniciar el navegador embebido.\n\n{ex.Message}\n\nDiagnóstico: {Program.LogPath}",
                "Phoenix · navegador embebido",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }
    }

    private static void ConfigureWebView(CoreWebView2 core, bool isPhoenixSurface)
    {
        core.Settings.AreDefaultContextMenusEnabled = true;
        core.Settings.AreDevToolsEnabled = true;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = true;
        core.Settings.AreBrowserAcceleratorKeysEnabled = true;
        core.Settings.IsWebMessageEnabled = true;
        if (isPhoenixSurface)
            core.Settings.AreHostObjectsAllowed = false;
    }

    private void HandlePhoenixMessage(string json)
    {
        if (!BrowserCommand.TryParse(json, out var command)) return;
        _ = ExecuteBrowserCommandAsync(command);
    }

    /// <summary>
    /// Execute the same typed browser command whether it came from the Phoenix WebView bridge or
    /// from the model/runtime named-pipe control channel. Only the latter can parse automation
    /// command types; this method still re-checks the live page origin before every DOM mutation.
    /// </summary>
    internal Task<string?> ExecuteBrowserCommandAsync(BrowserCommand command)
    {
        if (IsDisposed)
            return Task.FromException<string?>(new ObjectDisposedException(nameof(PhoenixDesktopWindow)));

        if (!InvokeRequired)
            return ExecuteBrowserCommandCoreAsync(command);

        var completion = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        try
        {
            BeginInvoke((Action)(async () =>
            {
                try
                {
                    completion.SetResult(await ExecuteBrowserCommandCoreAsync(command));
                }
                catch (Exception ex)
                {
                    completion.SetException(ex);
                }
            }));
        }
        catch (Exception ex)
        {
            completion.SetException(ex);
        }
        return completion.Task;
    }

    private async Task<string?> ExecuteBrowserCommandCoreAsync(BrowserCommand command)
    {
        switch (command.Type)
        {
            case "phoenix.desktop.app-open":
                if (command.SessionId is null || command.AppName is null)
                    throw new InvalidOperationException("Application opening requires an owning session and installed app name.");
                var appResult = await DesktopAppOpenService.OpenAsync(command.AppName, new WindowsInstalledAppNative(),
                    () => desktopLive.AssertSessionAccess(command.SessionId, observe: false));
                var appReceipt = new Dictionary<string, string>
                {
                    ["schema"] = "phoenix.app-open.v1", ["appName"] = command.AppName, ["status"] = appResult.Status,
                };
                if (appResult.Hwnd != IntPtr.Zero) appReceipt["hwnd"] = $"0x{appResult.Hwnd.ToInt64():x}";
                return JsonSerializer.Serialize(appReceipt);
            case "phoenix.desktop.windows-state":
                return windowsState.Snapshot();
            case "phoenix.desktop.windows":
                return ListNativeDesktopWindows();
            case "phoenix.desktop.screenshot":
                return desktopLive.CaptureTargetAsBase64() ?? CaptureNativeDesktopScreenshot();
            case "phoenix.desktop.preview":
                return ShowDesktopLive(command);
            case "phoenix.desktop.live-state":
                return desktopLive.StateForSession(command.SessionId);
            case "phoenix.desktop.live-frame":
                return desktopLive.FrameForSession(command.SessionId);
            case "phoenix.audio.status":
                return DesktopAudioCapture.Status(command.SessionId);
            case "phoenix.audio.capture":
                return await DesktopAudioCapture.CaptureAsync(this, command.SessionId!, command.Seconds, command.AudioSource);
            case "phoenix.senses.status":
                return JsonSerializer.Serialize(new
                {
                    desktopShell = true,
                    browserPaneVisible = !split.Panel2Collapsed && !desktopLive.Visible,
                    desktopLivePaneVisible = !split.Panel2Collapsed && desktopLive.Visible,
                    desktopLive = JsonSerializer.Deserialize<JsonElement>(desktopLive.StateForSession(command.SessionId)),
                    browser = new
                    {
                        initialized = browserView.CoreWebView2 is not null,
                        visible = !split.Panel2Collapsed && !desktopLive.Visible,
                        pageReady = browserPageReady,
                        origin = browserView.Source is Uri uri && uri.Scheme is "http" or "https"
                            ? uri.GetLeftPart(UriPartial.Authority) : null,
                        title = browserView.CoreWebView2?.DocumentTitle,
                        debugStripVisible = browserDebugStrip?.Visible == true && !split.Panel2Collapsed,
                        lastNavigationError = lastBrowserError,
                        lastInspectedAt = lastBrowserInspectionAt,
                        lastAction = lastBrowserAction,
                    },
                    windowsAudio = JsonSerializer.Deserialize<JsonElement>(DesktopAudioCapture.Status(command.SessionId)),
                    evidence = "A visible viewer is not proof of a frame. Verify desktop.live-frame or computer screenshots separately."
                });
            case "phoenix.browser.inspect":
                return await InspectBrowserAsync();
            case "phoenix.browser.fill-form":
                return await FillBrowserFormAsync(command);
            case "phoenix.browser.click-text":
                return await ClickBrowserTextAsync(command);
            case "phoenix.browser.login":
                return await LoginBrowserAsync(command);
            default:
                ExecuteBrowserCommand(command);
                return null;
        }
    }

    private static string NativeWindowTitle(IntPtr hWnd)
    {
        var length = GetWindowTextLength(hWnd);
        if (length <= 0) return string.Empty;
        var text = new StringBuilder(length + 1);
        _ = GetWindowText(hWnd, text, text.Capacity);
        return text.ToString().Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ').Trim();
    }

    private static string ListNativeDesktopWindows()
    {
        var active = GetForegroundWindow();
        var lines = new List<string>();
        var success = EnumWindows((hWnd, _) =>
        {
            if (!IsWindowVisible(hWnd)) return true;
            var title = NativeWindowTitle(hWnd);
            if (title.Length == 0) return true;
            GetWindowThreadProcessId(hWnd, out var pid);
            lines.Add($"hwnd=0x{hWnd.ToInt64():X} pid={pid} active={(hWnd == active).ToString().ToLowerInvariant()} title={title}");
            return true;
        }, IntPtr.Zero);
        if (!success)
            throw new InvalidOperationException($"EnumWindows failed with Win32 error {Marshal.GetLastWin32Error()}.");
        return lines.Count == 0 ? "<no visible top-level windows>" : string.Join(Environment.NewLine, lines);
    }

    private static string CaptureNativeDesktopScreenshot()
    {
        var bounds = SystemInformation.VirtualScreen;
        if (bounds.Width <= 0 || bounds.Height <= 0)
            throw new InvalidOperationException("Desktop has no capturable virtual screen.");
        using var bitmap = new Bitmap(bounds.Width, bounds.Height);
        using (var graphics = Graphics.FromImage(bitmap))
            graphics.CopyFromScreen(bounds.Left, bounds.Top, 0, 0, bitmap.Size, CopyPixelOperation.SourceCopy);
        using var stream = new MemoryStream();
        bitmap.Save(stream, System.Drawing.Imaging.ImageFormat.Png);
        return Convert.ToBase64String(stream.ToArray());
    }

    private void ExecuteBrowserCommand(BrowserCommand command)
    {
        switch (command.Type)
        {
            case "phoenix.browser.open":
                OpenBrowser(command.Url);
                break;
            case "phoenix.browser.close":
                SetBrowserVisible(false);
                break;
            case "phoenix.browser.back":
                if (browserView.CanGoBack) browserView.GoBack();
                break;
            case "phoenix.browser.forward":
                if (browserView.CanGoForward) browserView.GoForward();
                break;
            case "phoenix.browser.reload":
                if (browserView.CoreWebView2 is not null)
                    browserView.Reload();
                break;
            case "phoenix.browser.home":
                OpenBrowser("about:blank");
                break;
            case "phoenix.browser.focus":
                SetBrowserVisible(true);
                _ = EnsureBrowserInitializedAsync();
                browserView.Focus();
                break;
            case "phoenix.app.logout":
                LogoutRequested?.Invoke(this, EventArgs.Empty);
                break;
            default:
                throw new InvalidOperationException($"Unsupported browser command: {command.Type}");
        }
    }

    private async Task<CoreWebView2> RequireBrowserForOriginAsync(string? rawOrigin)
    {
        var expected = BrowserNavigation.NormalizeCredentialOrigin(rawOrigin)
            ?? throw new InvalidOperationException("Browser automation requires a secure origin.");
        await EnsureBrowserInitializedAsync();
        var core = browserView.CoreWebView2
            ?? throw new InvalidOperationException("Embedded browser is unavailable.");
        var live = BrowserNavigation.NormalizeCredentialOrigin(browserView.Source?.ToString());
        if (!string.Equals(expected, live, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Embedded browser origin changed; refusing origin-bound automation.");
        return core;
    }

    private static string DecodeScriptJson(string raw)
    {
        try
        {
            return JsonSerializer.Deserialize<string>(raw) ?? "{}";
        }
        catch (JsonException)
        {
            return "{}";
        }
    }

    private async Task<string> InspectBrowserAsync()
    {
        // Do not initialize an empty browser and mistake that for a successful observation.
        var core = browserView.CoreWebView2;
        if (core is null || !browserPageReady)
        {
            SetBrowserDebugStatus("Kira · no hay una página cargada que inspeccionar");
            return JsonSerializer.Serialize(new { available = false, observed = false,
                reason = core is null ? "BROWSER_NOT_INITIALIZED" : "BROWSER_PAGE_NOT_READY" });
        }
        var raw = await core.ExecuteScriptAsync(BrowserInspectScript);
        var result = DecodeScriptJson(raw);
        using var inspection = JsonDocument.Parse(result);
        if (inspection.RootElement.ValueKind != JsonValueKind.Object
            || !inspection.RootElement.TryGetProperty("url", out var pageUrl)
            || pageUrl.ValueKind != JsonValueKind.String)
        {
            SetBrowserDebugStatus("Kira · la página no devolvió una inspección válida");
            return JsonSerializer.Serialize(new { available = true, observed = false,
                reason = "BROWSER_INSPECT_INVALID_RESPONSE" });
        }
        lastBrowserInspectionAt = DateTimeOffset.UtcNow;
        var mediaCount = inspection.RootElement.TryGetProperty("media", out var media)
            && media.ValueKind == JsonValueKind.Array ? media.GetArrayLength() : 0;
        SetBrowserDebugStatus($"Kira · inspección confirmada · {mediaCount} medios");
        return result;
    }

    private async Task<string> FillBrowserFormAsync(BrowserCommand command)
    {
        var core = await RequireBrowserForOriginAsync(command.Origin);
        var raw = await core.ExecuteScriptAsync(BuildBrowserFillScript(command));
        var receipt = DecodeScriptJson(raw);
        using var result = JsonDocument.Parse(receipt);
        if (result.RootElement.TryGetProperty("filled", out var filled) && filled.TryGetInt32(out var count))
            SetBrowserDebugStatus($"Kira · {count} campos actualizados");
        return receipt;
    }

    /// <summary>Build a form update without interpreting markers inside field values.</summary>
    internal static string BuildBrowserFillScript(BrowserCommand command)
    {
        var fields = command.Fields ?? throw new InvalidOperationException("Browser form fields are missing.");
        var fieldPayload = fields.Select(field => new
        {
            field = field.Field,
            value = field.Value,
            @checked = field.Checked,
        });
        return Regex.Replace(BrowserFillScript, "__(?:ORIGIN|FIELDS|SUBMIT)__", match => match.Value switch
        {
            "__ORIGIN__" => JsonSerializer.Serialize(command.Origin),
            "__FIELDS__" => JsonSerializer.Serialize(fieldPayload),
            "__SUBMIT__" => command.Submit ? "true" : "false",
            _ => throw new InvalidOperationException("Unknown browser form marker."),
        });
    }

    private async Task<string> ClickBrowserTextAsync(BrowserCommand command)
    {
        var core = await RequireBrowserForOriginAsync(command.Origin);
        var script = BrowserClickTextScript
            .Replace("__ORIGIN__", JsonSerializer.Serialize(command.Origin), StringComparison.Ordinal)
            .Replace("__TEXT__", JsonSerializer.Serialize(command.Text ?? string.Empty), StringComparison.Ordinal);
        var raw = await core.ExecuteScriptAsync(script);
        var receipt = DecodeScriptJson(raw);
        using var result = JsonDocument.Parse(receipt);
        if (result.RootElement.TryGetProperty("clicked", out var clicked)
            && clicked.ValueKind is JsonValueKind.True or JsonValueKind.False)
            SetBrowserDebugStatus(clicked.GetBoolean() ? "Kira · clic confirmado" : "Kira · botón no encontrado");
        return receipt;
    }

    private async Task<string> LoginBrowserAsync(BrowserCommand command)
    {
        var core = await RequireBrowserForOriginAsync(command.Origin);
        if (string.IsNullOrEmpty(command.Account) || string.IsNullOrEmpty(command.Secret))
            throw new InvalidOperationException("Origin-bound login is incomplete.");
        var raw = await core.ExecuteScriptAsync(BuildBrowserLoginScript(command));
        var receipt = DecodeScriptJson(raw);
        using var result = JsonDocument.Parse(receipt);
        if (result.RootElement.TryGetProperty("submitted", out var submitted)
            && submitted.ValueKind is JsonValueKind.True or JsonValueKind.False)
            SetBrowserDebugStatus(submitted.GetBoolean()
                ? "Kira · formulario de acceso enviado" : "Kira · acceso pendiente de completar");
        // Credentials are never added to the visual activity strip or diagnostic logs.
        return receipt;
    }

    /// <summary>Substitute trusted JSON literals once so credential text cannot be interpreted as a template marker.</summary>
    internal static string BuildBrowserLoginScript(BrowserCommand command) => Regex.Replace(
        BrowserLoginScript, "__(?:ORIGIN|ACCOUNT|SECRET|EXTRAS|SUBMIT)__", match => match.Value switch
        {
            "__ORIGIN__" => JsonSerializer.Serialize(command.Origin),
            "__ACCOUNT__" => JsonSerializer.Serialize(command.Account),
            "__SECRET__" => JsonSerializer.Serialize(command.Secret),
            "__EXTRAS__" => JsonSerializer.Serialize(command.Extras ?? new Dictionary<string, string>()),
            "__SUBMIT__" => command.Submit ? "true" : "false",
            _ => throw new InvalidOperationException("Unknown browser login marker."),
        });

    private const string BrowserInspectScript = """
        (() => {
          const visible = (el) => {
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
          };
          const label = (el) => {
            const aria = el.getAttribute('aria-label');
            if (aria) return aria.slice(0, 300);
            if (el.id) {
              const bound = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
              if (bound?.innerText) return bound.innerText.trim().slice(0, 300);
            }
            const parent = el.closest('label');
            return (parent?.innerText || '').trim().slice(0, 300);
          };
          const nodes = Array.from(document.querySelectorAll('input,textarea,select'))
            .filter((el) => visible(el) && (el.getAttribute('type') || '').toLowerCase() !== 'hidden');
          const fields = nodes.map((el, index) => {
            const tag = el.tagName.toLowerCase();
            const type = (el.getAttribute('type') || tag).toLowerCase();
            const item = {
              field: index,
              tag,
              type,
              name: (el.getAttribute('name') || '').slice(0, 200),
              id: (el.id || '').slice(0, 200),
              label: label(el),
              placeholder: (el.getAttribute('placeholder') || '').slice(0, 300),
              autocomplete: (el.getAttribute('autocomplete') || '').slice(0, 100),
              required: !!el.required
            };
            if (tag === 'select') {
              item.options = Array.from(el.options).slice(0, 100).map((option) => ({
                text: (option.text || '').trim().slice(0, 200),
                value: String(option.value || '').slice(0, 200)
              }));
            }
            return item;
          });
          const buttons = Array.from(document.querySelectorAll('button,a,[role="button"],input[type="submit"],input[type="button"]'))
            .filter(visible)
            .slice(0, 100)
            .map((el) => ({
              text: String(el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 300),
              tag: el.tagName.toLowerCase(),
              type: String(el.getAttribute('type') || '').toLowerCase()
            }));
          return JSON.stringify({
            origin: location.origin,
            url: location.href.slice(0, 4096),
            title: document.title.slice(0, 500),
            text: String(document.body?.innerText || '').slice(0, 12000),
            fields,
            buttons,
            media: Array.from(document.querySelectorAll('video,audio')).slice(0, 12).map((el) => ({
              type: el.tagName.toLowerCase(),
              paused: !!el.paused,
              muted: !!el.muted,
              durationSeconds: Number.isFinite(el.duration) ? Math.round(el.duration) : null,
              positionSeconds: Number.isFinite(el.currentTime) ? Math.round(el.currentTime) : null,
              captions: Array.from(el.textTracks || []).slice(0, 10).map(track => ({
                kind: track.kind, language: track.language, label: track.label
              }))
            }))
          });
        })()
        """;

    private const string BrowserFillScript = """
        (() => {
          const expected = __ORIGIN__;
          if (location.origin !== expected) throw new Error('origin mismatch');
          const changes = __FIELDS__;
          const submit = __SUBMIT__;
          const visible = (el) => {
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
          };
          const nodes = Array.from(document.querySelectorAll('input,textarea,select'))
            .filter((el) => visible(el) && (el.getAttribute('type') || '').toLowerCase() !== 'hidden');
          const setValue = (el, value) => {
            const tag = el.tagName.toLowerCase();
            if (tag === 'select') {
              el.value = value;
            } else {
              const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
              if (descriptor?.set) descriptor.set.call(el, value);
              else el.value = value;
            }
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          };
          const touchedForms = new Set();
          let filled = 0;
          const missing = [];
          const protectedFields = [];
          for (const change of changes) {
            const el = nodes[change.field];
            if (!el) {
              missing.push(change.field);
              continue;
            }
            const type = (el.getAttribute('type') || '').toLowerCase();
            if (type === 'password' || type === 'file') {
              protectedFields.push(change.field);
              continue;
            }
            if (change.checked !== null && change.checked !== undefined) {
              if (type !== 'checkbox' && type !== 'radio') {
                missing.push(change.field);
                continue;
              }
              el.checked = !!change.checked;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
            } else {
              setValue(el, String(change.value ?? ''));
            }
            if (el.form) touchedForms.add(el.form);
            filled++;
          }
          if (protectedFields.length) {
            throw new Error('protected credential/file fields must use their dedicated broker');
          }
          let submitted = false;
          if (submit) {
            if (touchedForms.size !== 1) throw new Error('submit requires all changed fields to belong to one form');
            const form = Array.from(touchedForms)[0];
            const actionOrigin = new URL(form.action || location.href, location.href).origin;
            if (actionOrigin !== expected) throw new Error('cross-origin form submit refused');
            if (typeof form.requestSubmit === 'function') form.requestSubmit();
            else form.submit();
            submitted = true;
          }
          return JSON.stringify({ origin: location.origin, filled, missing, submitted });
        })()
        """;

    private const string BrowserClickTextScript = """
        (() => {
          const expected = __ORIGIN__;
          if (location.origin !== expected) throw new Error('origin mismatch');
          const wanted = String(__TEXT__).trim().replace(/\s+/g, ' ').toLowerCase();
          const visible = (el) => {
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
          };
          const candidates = Array.from(document.querySelectorAll('button,a,[role="button"],input[type="submit"],input[type="button"]'))
            .filter(visible);
          const textOf = (el) => String(el.innerText || el.value || el.getAttribute('aria-label') || '')
            .trim().replace(/\s+/g, ' ');
          let match = candidates.find((el) => textOf(el).toLowerCase() === wanted);
          if (!match) match = candidates.find((el) => textOf(el).toLowerCase().includes(wanted));
          if (!match) return JSON.stringify({ origin: location.origin, clicked: false });
          const label = textOf(match).slice(0, 300);
          match.click();
          return JSON.stringify({ origin: location.origin, clicked: true, text: label });
        })()
        """;

    private const string BrowserLoginScript = """
        (() => {
          const expected = __ORIGIN__;
          if (location.origin !== expected) throw new Error('origin mismatch');
          const account = __ACCOUNT__;
          const secret = __SECRET__;
          const extras = __EXTRAS__;
          const submit = __SUBMIT__;
          const visible = (el) => {
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
          };
          const inputs = Array.from(document.querySelectorAll('input')).filter(visible);
          const scoreAccount = (el) => {
            const type = (el.type || '').toLowerCase();
            if (type === 'password' || type === 'hidden' || type === 'file') return -1000;
            const ac = (el.autocomplete || '').toLowerCase();
            const identity = ((el.name || '') + ' ' + (el.id || '') + ' ' + (el.placeholder || '')).toLowerCase();
            let score = 0;
            if (ac === 'username') score += 100;
            if (type === 'email') score += 80;
            if (/user|email|login|account|usuario|correo|tel[eé]fono|documento|c[eé]dula/.test(identity)) score += 50;
            if (type === 'text' || type === 'email' || type === 'tel' || !type) score += 10;
            return score;
          };
          const secretFields = inputs.filter((el) => (el.type || '').toLowerCase() === 'password');
          if (secretFields.length > 1)
            return JSON.stringify({ origin: location.origin, phase: 'ambiguous-login-form', submitted: false });
          const secretField = secretFields.find((el) => (el.autocomplete || '').toLowerCase() === 'current-password')
            || secretFields[0]
            || null;
          const form = secretField?.form || null;
          let loginRoot = form;
          if (!loginRoot && secretField) {
            for (let root = secretField.parentElement, depth = 0; root && depth < 8; root = root.parentElement, depth++) {
              const buttons = Array.from(root.querySelectorAll('button,[role="button"],input[type="submit"]'))
                .filter(visible).filter(el => !el.disabled && /^(?:ingresar|iniciar sesi[oó]n|acceder|entrar|log ?in|sign ?in)$/i.test((el.innerText || el.textContent || el.value || '').trim()));
              if (buttons.length === 1 && root.querySelectorAll('input').length >= 2) { loginRoot = root; break; }
            }
          }
          const loginInputs = loginRoot ? inputs.filter(el => loginRoot.contains(el)) : secretField ? [] : inputs;
          const accountFields = loginInputs.filter((el) => ['text', 'email', 'tel', 'number'].includes(el.type) && scoreAccount(el) >= 0)
            .sort((a, b) => scoreAccount(b) - scoreAccount(a));
          if (!secretField && accountFields.length > 1)
            return JSON.stringify({ origin: location.origin, phase: 'ambiguous-login-form', submitted: false });
          const accountField = accountFields[0] || null;
          const setValue = (el, value) => {
            const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            if (descriptor?.set) descriptor.set.call(el, value);
            else el.value = value;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          };
          if ((!accountField && !secretField) || (secretField && !loginRoot))
            return JSON.stringify({ origin: location.origin, phase: 'fields-not-found', submitted: false });

          const submitForm = form || accountField?.form;
          if (submitForm && new URL(submitForm.action || location.href, location.href).origin !== expected)
            return JSON.stringify({ origin: location.origin, phase: 'cross-origin-login-refused', submitted: false });
          const extraInputs = loginInputs.filter(el => el !== accountField && el !== secretField
            && ['text', 'email', 'tel', 'number'].includes(el.type) && el.autocomplete !== 'one-time-code');
          if (extraInputs.length > 4 || extraInputs.some((el, i) => el.required && !extras['extra:' + i]))
            return JSON.stringify({ origin: location.origin, phase: 'additional-login-field-required', submitted: false });

          if (accountField) setValue(accountField, account);
          if (secretField) setValue(secretField, secret);
          extraInputs.forEach((el, i) => { if (typeof extras['extra:' + i] === 'string') setValue(el, extras['extra:' + i]); });

          let submitted = false;
          let phase = secretField ? 'credentials-filled' : 'account-filled';
          if (submit) {
            const form = submitForm;
            if (form) {
              const actionOrigin = new URL(form.action || location.href, location.href).origin;
              if (actionOrigin !== expected) throw new Error('cross-origin login submit refused');
              if (typeof form.requestSubmit === 'function') form.requestSubmit();
              else form.submit();
              submitted = true;
              phase = secretField ? 'credentials-submitted' : 'account-submitted';
            }
            else if (loginRoot) {
              const button = Array.from(loginRoot.querySelectorAll('button,[role="button"],input[type="submit"]'))
                .filter(visible).find(el => !el.disabled && /^(?:ingresar|iniciar sesi[oó]n|acceder|entrar|log ?in|sign ?in)$/i.test((el.innerText || el.textContent || el.value || '').trim()));
              if (button) { button.click(); submitted = true; phase = 'credentials-submitted'; }
            }
          }
          return JSON.stringify({ origin: location.origin, phase, submitted });
        })()
        """;

    private void OpenBrowser(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return;
        ShowAndActivate();
        SetBrowserVisible(true);
        NavigateBrowser(value);
    }

    private void NavigateBrowser(string value)
    {
        var uri = BrowserNavigation.NormalizeAddress(value);
        if (uri is null) return;
        address.Text = uri.ToString();
        _ = NavigateBrowserAsync(uri);
    }

    private async Task NavigateBrowserAsync(Uri uri)
    {
        try
        {
            await EnsureBrowserInitializedAsync();
            if (browserView.CoreWebView2 is not null)
                browserView.CoreWebView2.Navigate(uri.ToString());
            else
                browserView.Source = uri;
        }
        catch (Exception ex)
        {
            DesktopLog.Write("Embedded browser navigation initialization failed", ex);
        }
    }

    private Task EnsureBrowserInitializedAsync()
    {
        browserInitializationTask ??= InitializeBrowserAsync();
        return browserInitializationTask;
    }

    private async Task InitializeBrowserAsync()
    {
        var browserProfile = Path.Combine(Program.InstallRoot, "webview", "browser");
        Directory.CreateDirectory(browserProfile);
        var browserEnvironment = await CoreWebView2Environment.CreateAsync(null, browserProfile);
        await browserView.EnsureCoreWebView2Async(browserEnvironment);
        ConfigureWebView(browserView.CoreWebView2, isPhoenixSurface: false);
        browserView.CoreWebView2.NavigationStarting += (_, e) =>
        {
            address.Text = e.Uri;
            browserPageReady = false;
            lastBrowserError = null;
            SetBrowserDebugStatus("Kira · navegando…");
        };
        browserView.CoreWebView2.NavigationCompleted += (_, e) =>
        {
            var current = browserView.Source;
            browserPageReady = BrowserNavigation.IsInspectablePage(current, e.IsSuccess);
            lastBrowserError = e.IsSuccess ? null : e.WebErrorStatus.ToString();
            SetBrowserDebugStatus(browserPageReady
                ? "Kira · página lista para inspección"
                : e.IsSuccess ? "Kira · sin página web activa" : "Kira · error " + lastBrowserError);
            PublishBrowserState();
        };
        browserView.CoreWebView2.SourceChanged += (_, _) => PublishBrowserState();
        browserView.CoreWebView2.DocumentTitleChanged += (_, _) => PublishBrowserState();
        browserView.CoreWebView2.HistoryChanged += (_, _) => PublishBrowserState();
        browserView.CoreWebView2.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            OpenBrowser(e.Uri);
        };
        browserView.CoreWebView2.Navigate("about:blank");
        PublishBrowserState();
    }

    private string ShowDesktopLive(BrowserCommand command)
    {
        // This command is accepted only from the current-user named pipe, never from WebView JS.
        // Lock each burst of desktop actions to its initiating Phoenix conversation.
        desktopLive.AssertSessionAccess(command.SessionId, command.Observe);
        if (desktopLive.IsDismissed)
            return "Desktop Live oculto por el usuario. Ctrl+F10 para volver a abrir el visor.";
        // Never steal foreground focus from the target before guarded input.
        var opening = split.Panel2Collapsed;
        split.Panel2Collapsed = false;
        if (opening) browserWidthOverride = null;
        ApplyBrowserSplitLayout();
        browserView.Visible = false;
        if (browserToolbar is not null) browserToolbar.Visible = false;
        if (browserDebugStrip is not null) browserDebugStrip.Visible = false;
        desktopLive.Open(command.Text, command.SessionId);
        return "Desktop Live visible; la captura se actualiza mientras Kira trabaja.";
    }

    internal void ReopenDesktopLive()
    {
        desktopLive.ResetDismissal();
        _ = ShowDesktopLive(new BrowserCommand("phoenix.desktop.preview", Observe: true));
    }

    private void SetBrowserVisible(bool visible)
    {
        desktopLive.HideForBrowser();
        browserView.Visible = true;
        if (browserToolbar is not null) browserToolbar.Visible = true;
        if (browserDebugStrip is not null) browserDebugStrip.Visible = true;
        var opening = visible && split.Panel2Collapsed;
        split.Panel2Collapsed = !visible;
        if (visible)
        {
            // Every newly-opened browser pane starts at the requested 60/40 split. A user can
            // still drag the splitter while it remains open; closing/reopening resets the default.
            if (opening) browserWidthOverride = null;
            ApplyBrowserSplitLayout();
            _ = EnsureBrowserInitializedAsync();
        }
        PublishBrowserState();
    }

    private bool IsPhoenixUri(Uri target)
    {
        // The local runtime may legitimately redirect between 127.0.0.1, localhost and ::1.
        // Treat all loopback aliases on Phoenix's port as the same trusted local origin.
        return DesktopPhoenixLoopback.IsPhoenixOrigin(target, phoenixUri);
    }

    private void PublishBrowserState()
    {
        if (browserView.CoreWebView2 is null || phoenixView.CoreWebView2 is null) return;
        backButton.Enabled = browserView.CanGoBack;
        forwardButton.Enabled = browserView.CanGoForward;
        var current = browserView.Source?.ToString() ?? "about:blank";
        address.Text = current;
        var payload = JsonSerializer.Serialize(new
        {
            type = "phoenix.browser.state",
            open = !split.Panel2Collapsed && !desktopLive.Visible,
            url = current,
            title = browserView.CoreWebView2.DocumentTitle ?? string.Empty,
            canGoBack = browserView.CanGoBack,
            canGoForward = browserView.CanGoForward,
            pageReady = browserPageReady,
            lastNavigationError = lastBrowserError,
            lastInspectedAt = lastBrowserInspectionAt,
            lastAction = lastBrowserAction,
        });
        phoenixView.CoreWebView2.PostWebMessageAsJson(payload);
    }

    private void OnWindowKeyDown(object? sender, KeyEventArgs e)
    {
        if (e.Control && e.KeyCode == Keys.F10)
        {
            ReopenDesktopLive();
            e.Handled = true;
            return;
        }
        if (e.KeyCode == Keys.F9)
        {
            SetBrowserVisible(split.Panel2Collapsed);
            e.Handled = true;
            return;
        }

        if (e.Control && e.KeyCode == Keys.L)
        {
            SetBrowserVisible(true);
            address.Focus();
            address.SelectAll();
            e.SuppressKeyPress = true;
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            windowsState.Dispose();
            startupAnimationTimer.Dispose();
        }
        base.Dispose(disposing);
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (DesktopStartupContract.UserCloseHidesToTray && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            Hide();
            DesktopLog.Write("Phoenix window closed by user; shell hidden to tray while runtime remains active.");
            return;
        }
        base.OnFormClosing(e);
    }

    private const string BridgeScript = """
        (() => {
          if (window.phoenixDesktop?.browser) return;
          const send = (type, url) => {
            const message = url === undefined ? { type } : { type, url };
            window.chrome?.webview?.postMessage(message);
          };
          const browser = Object.freeze({
            open: (url) => send('phoenix.browser.open', String(url ?? '')),
            close: () => send('phoenix.browser.close'),
            back: () => send('phoenix.browser.back'),
            forward: () => send('phoenix.browser.forward'),
            reload: () => send('phoenix.browser.reload'),
            home: () => send('phoenix.browser.home'),
            focus: () => send('phoenix.browser.focus')
          });
          const app = Object.freeze({
            logout: () => send('phoenix.app.logout')
          });
          const surface = Object.freeze({
            kind: 'desktop',
            nativeShell: true,
            embeddedBrowser: 'webview2',
            automationBrowser: 'chrome'
          });
          Object.defineProperty(window, 'phoenixDesktop', {
            value: Object.freeze({ browser, app, surface }),
            configurable: false,
            enumerable: true,
            writable: false
          });
        })();
        """;
}
