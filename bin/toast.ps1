# toast.ps1 - send a Windows system toast notification.
#
# Used by dsh-policy-guard's optional built-in notifications and usable directly:
#   powershell -NoProfile -WindowStyle Hidden -File toast.ps1 "Text"
#   powershell -NoProfile -WindowStyle Hidden -File toast.ps1 "Text" -Seconds 3

param(
    [Parameter(Position = 0)][string]$Text = 'DSH notification',
    [int]$Seconds = 4,
    [string]$Corner = 'BottomRight'
)

$ErrorActionPreference = 'Stop'

try {
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

    $title = 'DeepSeek Harness'
    $xmlText = @"
<toast>
  <visual>
    <binding template="ToastGeneric">
      <text>$([System.Security.SecurityElement]::Escape($title))</text>
      <text>$([System.Security.SecurityElement]::Escape($Text))</text>
    </binding>
  </visual>
</toast>
"@
    $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
    $xml.LoadXml($xmlText)
    $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
    $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
    exit 0
} catch {
    # Fall through to the WinForms fallback below.
}

# Fall back to the previous WinForms window when the native toast path fails.
try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
} catch {
    exit 1
}

$font = New-Object System.Drawing.Font('Microsoft YaHei', 11)
$label = New-Object System.Windows.Forms.Label
$label.Text = $Text
$label.AutoSize = $true
$label.Font = $font
$label.ForeColor = [System.Drawing.Color]::White
$label.BackColor = [System.Drawing.Color]::FromArgb(30, 30, 30)
$label.Padding = New-Object System.Windows.Forms.Padding(16, 12, 16, 12)

$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = 'None'
$form.StartPosition = 'Manual'
$form.ShowInTaskbar = $false
$form.TopMost = $true
$form.BackColor = [System.Drawing.Color]::FromArgb(30, 30, 30)
$form.Controls.Add($label)
$form.ClientSize = New-Object System.Drawing.Size(
    $label.PreferredWidth, $label.PreferredHeight)

$area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$gap = 24
switch ($Corner) {
    'TopRight' {
        $form.Left = $area.Right - $form.Width - $gap
        $form.Top = $area.Top + $gap
    }
    'TopLeft' {
        $form.Left = $area.Left + $gap
        $form.Top = $area.Top + $gap
    }
    'BottomLeft' {
        $form.Left = $area.Left + $gap
        $form.Top = $area.Bottom - $form.Height - $gap
    }
    default {
        $form.Left = $area.Right - $form.Width - $gap
        $form.Top = $area.Bottom - $form.Height - $gap
    }
}

# Show() without activating the form keeps keyboard focus where the user is
# typing. The timer closes the notice without requiring a click.
$form.Show()

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = [Math]::Max(1, $Seconds) * 1000
$timer.Add_Tick({
    $timer.Stop()
    $form.Close()
})
$timer.Start()

[System.Windows.Forms.Application]::Run($form)
