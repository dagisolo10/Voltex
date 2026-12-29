$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

function Read-SelectedText($element) {
    if ($null -eq $element) { return '' }
    try {
        $pattern = $null
        if ($element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
            $parts = @()
            foreach ($range in $pattern.GetSelection()) {
                $text = $range.GetText(-1)
                if (-not [string]::IsNullOrWhiteSpace($text)) { $parts += $text }
            }
            return ($parts -join [Environment]::NewLine)
        }
    } catch { }
    return ''
}

$focused = [System.Windows.Automation.AutomationElement]::FocusedElement
$text = Read-SelectedText $focused
if (-not [string]::IsNullOrWhiteSpace($text)) {
    [Console]::Write($text)
    exit 0
}

# Clicking the reader can move focus away from the selected text. Check the
# previously foreground window, verifying that its handle still belongs to it.
if ($env:RA_PREVIOUS_WINDOW -and [long]$env:RA_PREVIOUS_WINDOW -ne 0) {
    try {
        $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([long]$env:RA_PREVIOUS_WINDOW))
        if ($root.Current.ProcessId -ne [int]$env:RA_PREVIOUS_PROCESS) { exit 0 }
        $condition = New-Object System.Windows.Automation.PropertyCondition (
            [System.Windows.Automation.AutomationElement]::IsTextPatternAvailableProperty, $true)
        $elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
        $limit = [Math]::Min($elements.Count, 100)
        for ($i = 0; $i -lt $limit; $i++) {
            $text = Read-SelectedText ($elements.Item($i))
            if (-not [string]::IsNullOrWhiteSpace($text)) {
                [Console]::Write($text)
                exit 0
            }
        }
    } catch { }
}
