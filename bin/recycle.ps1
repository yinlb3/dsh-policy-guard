# recycle.ps1 - Move files and directories to the Windows Recycle Bin.
# Usage: powershell -NoProfile -File recycle.ps1 -Paths <path> [<path> ...]

param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string[]]$Paths
)

Add-Type -AssemblyName Microsoft.VisualBasic

$failed = $false
foreach ($rawPath in $Paths) {
    try {
        $fullPath = [System.IO.Path]::GetFullPath($rawPath)
        $root = [System.IO.Path]::GetPathRoot($fullPath)
        if ($fullPath -eq $root) {
            throw "Refusing drive root: $fullPath"
        }
        $systemRoot = [System.IO.Path]::GetFullPath($env:SystemRoot)
        if ($fullPath.StartsWith(
            $systemRoot,
            [System.StringComparison]::OrdinalIgnoreCase
        )) {
            throw "Refusing system directory: $fullPath"
        }
        if (-not (Test-Path -LiteralPath $fullPath)) {
            throw "Path not found: $fullPath"
        }
        $item = Get-Item -LiteralPath $fullPath -Force
        if ($item.PSIsContainer) {
            [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(
                $item.FullName,
                'OnlyErrorDialogs',
                'SendToRecycleBin'
            )
        } else {
            [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(
                $item.FullName,
                'OnlyErrorDialogs',
                'SendToRecycleBin'
            )
        }
        Write-Output "Moved to Recycle Bin: $($item.FullName)"
    } catch {
        Write-Error $_
        $failed = $true
    }
}

if ($failed) {
    exit 1
}
