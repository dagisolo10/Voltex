$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class ScreenDpi {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
[void][ScreenDpi]::SetProcessDPIAware()
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size)
$graphics.Dispose()

$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = 'None'
$form.StartPosition = 'Manual'
$form.Bounds = $bounds
$form.TopMost = $true
$form.KeyPreview = $true
$form.Cursor = [System.Windows.Forms.Cursors]::Cross
$state = @{ Start = $null; End = $null; Region = $null }
$form.Add_Paint({
    param($sender, $eventArgs)
    $g = $eventArgs.Graphics
    $g.DrawImageUnscaled($bitmap, 0, 0)
    $shade = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(95, 0, 0, 0))
    $g.FillRectangle($shade, $sender.ClientRectangle)
    $shade.Dispose()
    if ($null -ne $state.Start -and $null -ne $state.End) {
        $x = [Math]::Min($state.Start.X, $state.End.X)
        $y = [Math]::Min($state.Start.Y, $state.End.Y)
        $w = [Math]::Abs($state.Start.X - $state.End.X)
        $h = [Math]::Abs($state.Start.Y - $state.End.Y)
        if ($w -gt 0 -and $h -gt 0) {
            $rect = New-Object System.Drawing.Rectangle $x, $y, $w, $h
            $g.DrawImage($bitmap, $rect, $rect, [System.Drawing.GraphicsUnit]::Pixel)
            $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 235, 95, 47)), 2
            $g.DrawRectangle($pen, $rect)
            $pen.Dispose()
        }
    }
})
$form.Add_MouseDown({
    param($sender, $eventArgs)
    if ($eventArgs.Button -eq 'Left') {
        $state.Start = $eventArgs.Location
        $state.End = $eventArgs.Location
        $sender.Capture = $true
    }
})
$form.Add_MouseMove({
    param($sender, $eventArgs)
    if ($null -ne $state.Start) {
        $state.End = $eventArgs.Location
        $sender.Invalidate()
    }
})
$form.Add_MouseUp({
    param($sender, $eventArgs)
    if ($eventArgs.Button -eq 'Left' -and $null -ne $state.Start) {
        $x = [Math]::Max(0, [Math]::Min($state.Start.X, $eventArgs.X))
        $y = [Math]::Max(0, [Math]::Min($state.Start.Y, $eventArgs.Y))
        $right = [Math]::Min($bitmap.Width, [Math]::Max($state.Start.X, $eventArgs.X))
        $bottom = [Math]::Min($bitmap.Height, [Math]::Max($state.Start.Y, $eventArgs.Y))
        if ($right - $x -ge 8 -and $bottom - $y -ge 8) {
            $state.Region = New-Object System.Drawing.Rectangle $x, $y, ($right - $x), ($bottom - $y)
        }
        $sender.Close()
    }
})
$form.Add_KeyDown({
    param($sender, $eventArgs)
    if ($eventArgs.KeyCode -eq 'Escape') { $sender.Close() }
})
[void]$form.ShowDialog()
if ($null -ne $state.Region) {
    $crop = $bitmap.Clone($state.Region, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $crop.Save([Console]::OpenStandardOutput(), [System.Drawing.Imaging.ImageFormat]::Png)
    $crop.Dispose()
}
$form.Dispose()
$bitmap.Dispose()
