# Windows fullscreen probe: launched by win-fullscreen-watch.js via -EncodedCommand.
# Prints one JSON sample per 250ms; read-only, never touches windows. Exits when its parent is gone.
# Keep this file ASCII-only: Windows PowerShell 5.1 decodes BOM-less UTF-8 comments as ANSI.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$probeSource = @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class DshPetFullscreenProbe
{
    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MONITORINFO
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
    }

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsZoomed(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint dwFlags);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("shell32.dll")]
    private static extern int SHQueryUserNotificationState(out int state);

    private static bool dpiReady = false;

    public static void EnsureDpiAwareness()
    {
        if (dpiReady) return;
        dpiReady = true;
        // The pet helper runs with a forced device scale factor of 1, so its window and pointer
        // coordinates are physical pixels. A DPI-unaware probe would report virtualized coordinates
        // and miss pets on the right half of a scaled display.
        try
        {
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        }
        catch
        {
        }
        try
        {
            SetProcessDPIAware();
        }
        catch
        {
        }
    }

    private static string Bool(bool value)
    {
        return value ? "true" : "false";
    }

    private static void AppendRect(StringBuilder json, RECT rect)
    {
        json.Append("{\"left\":").Append(rect.Left)
            .Append(",\"top\":").Append(rect.Top)
            .Append(",\"right\":").Append(rect.Right)
            .Append(",\"bottom\":").Append(rect.Bottom)
            .Append("}");
    }

    private static bool IsShellClass(string name)
    {
        switch (name)
        {
            case "Progman":
            case "WorkerW":
            case "Shell_TrayWnd":
            case "Shell_SecondaryTrayWnd":
                return true;
            default:
                return false;
        }
    }

    public static string Poll()
    {
        int state = -1;
        try
        {
            int hr = SHQueryUserNotificationState(out state);
            if (hr != 0) state = -1;
        }
        catch
        {
            state = -1;
        }

        StringBuilder json = new StringBuilder();
        json.Append("{\"state\":").Append(state);

        IntPtr hwnd = IntPtr.Zero;
        RECT windowRect = new RECT();
        bool hasWindow = false;
        bool hasMonitor = false;
        MONITORINFO monitor = new MONITORINFO();
        uint pid = 0;
        bool visible = false;
        bool iconic = false;
        bool zoomed = false;
        bool shell = false;

        try
        {
            hwnd = GetForegroundWindow();
            if (hwnd != IntPtr.Zero)
            {
                hasWindow = GetWindowRect(hwnd, out windowRect);
                GetWindowThreadProcessId(hwnd, out pid);
                StringBuilder className = new StringBuilder(256);
                GetClassName(hwnd, className, className.Capacity);
                visible = IsWindowVisible(hwnd);
                iconic = IsIconic(hwnd);
                zoomed = IsZoomed(hwnd);
                shell = IsShellClass(className.ToString());

                IntPtr monitorHandle = MonitorFromWindow(hwnd, 2);
                if (monitorHandle != IntPtr.Zero)
                {
                    monitor.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
                    hasMonitor = GetMonitorInfo(monitorHandle, ref monitor);
                }
            }
        }
        catch
        {
            hasWindow = false;
            hasMonitor = false;
        }

        json.Append(",\"monitor\":");
        if (hasMonitor) AppendRect(json, monitor.rcMonitor); else json.Append("null");

        json.Append(",\"window\":");
        if (!hasWindow || hwnd == IntPtr.Zero)
        {
            json.Append("null");
        }
        else
        {
            json.Append("{\"left\":").Append(windowRect.Left)
                .Append(",\"top\":").Append(windowRect.Top)
                .Append(",\"right\":").Append(windowRect.Right)
                .Append(",\"bottom\":").Append(windowRect.Bottom)
                .Append(",\"pid\":").Append(pid)
                .Append(",\"visible\":").Append(Bool(visible))
                .Append(",\"iconic\":").Append(Bool(iconic))
                .Append(",\"zoomed\":").Append(Bool(zoomed))
                .Append(",\"shell\":").Append(Bool(shell))
                .Append("}");
        }

        json.Append("}");
        return json.ToString();
    }
}
'@

Add-Type -TypeDefinition $probeSource
[DshPetFullscreenProbe]::EnsureDpiAwareness()

$parentPid = 0
if ($env:DSH_PET_FULLSCREEN_PARENT_PID) {
    [void][int]::TryParse($env:DSH_PET_FULLSCREEN_PARENT_PID, [ref]$parentPid)
}

$tick = 0
while ($true) {
    # Check the parent every 8 ticks so an orphaned probe cannot stay in the background.
    if ($parentPid -gt 0 -and ($tick % 8) -eq 0) {
        if (-not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) {
            break
        }
    }
    $tick++
    try {
        [Console]::Out.WriteLine([DshPetFullscreenProbe]::Poll())
        [Console]::Out.Flush()
    }
    catch {
        try {
            [Console]::Error.WriteLine($_.Exception.Message)
            [Console]::Error.Flush()
        }
        catch {
        }
    }
    Start-Sleep -Milliseconds 250
}
