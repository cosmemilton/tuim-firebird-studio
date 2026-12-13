[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)] [string]$Payload,
    [Parameter(Mandatory = $true)] [string]$MakeNsis,
    [Parameter(Mandatory = $true)] [string]$Output
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = (Get-Item -LiteralPath $Payload -Force).FullName.TrimEnd('\')
$compiler = (Get-Item -LiteralPath $MakeNsis -Force).FullName
$destination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
if ($destination -notmatch '\.exe$' -or $destination.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Use a destination .exe outside the payload.'
}
if (Test-Path -LiteralPath $destination) { throw 'Output already exists. Choose an unused path.' }
foreach ($file in 'Firebird Console.exe', 'resources\app\icon.ico', 'resources\app\main.cjs', 'resources\runtime\node.exe', 'resources\web\server.js') {
    if (!(Test-Path -LiteralPath (Join-Path $root $file) -PathType Leaf)) { throw "Missing payload file: $file" }
}
if ($root.Contains('$') -or $destination.Contains('$')) { throw 'Unsupported NSIS path.' }
$folders = [Collections.Generic.List[string]]::new()
$files = [Collections.Generic.List[string]]::new()
$pending = [Collections.Generic.Stack[string]]::new()
$pending.Push($root)
$size = [long]0
$max = 0
while ($pending.Count) {
    $dir = $pending.Pop()
    if ([IO.File]::GetAttributes($dir) -band [IO.FileAttributes]::ReparsePoint) { throw 'Directory link in payload.' }
    foreach ($item in Get-ChildItem -LiteralPath $dir -Force) {
        $name = $item.FullName.Substring($root.Length + 1)
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $name.Contains('$')) {
            throw 'Unsupported link or filename in payload.'
        }
        if ($item.Name -match '^(\.env($|\.)|\.git$|\.test-data$|\.test-isolated$|\.firebird-console-install$|Uninstall\.exe$)|\.(sqlite[0-9]?(-wal|-shm)?|fdb|gdb|key|pfx|p12|bak|log)$' -or
            $name -match '^(resources\\(app|web)\\)?(data|backups?|screenshots?)(\\|$)') {
            throw 'Local configuration, data or reserved filename in payload. Review the packaging inputs.'
        }
        if ($item.PSIsContainer) {
            $folders.Add($name)
            $pending.Push($item.FullName)
        } else {
            $files.Add($name)
            $max = [Math]::Max($max, $name.Length)
            $size += $item.Length
        }
    }
}

# Generate an exact file list at build time. The uninstaller never reads a mutable list from the installation.
# The destination, separator, longest relative path and NUL must fit in MAX_PATH.
# The wizard and the install/uninstall checks all use this generated limit.
$windowsMaxPath = 260
$limit = $windowsMaxPath - 2 - $max
$appVersion = (Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\..\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
if ($appVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'Use a numeric release version.' }
$installerRevision = 0
if ($limit -lt 50) { throw "The payload needs shorter paths. Max relative length is $max." }
$folder = [IO.Path]::GetDirectoryName($destination)
[void][IO.Directory]::CreateDirectory($folder)
$include = Join-Path ([IO.Path]::GetTempPath()) ('firebird-files-' + [Guid]::NewGuid().ToString('N') + '.nsh')
try {
    $script = [Collections.Generic.List[string]]::new()
    $script.Add('!define MaxDirectory ' + $limit)
    $script.Add('!define SizeKB ' + [Math]::Ceiling($size / 1024))
    $script.Add('!macro CheckPayload prefix')
    foreach ($name in @($folders) + @($files) + @('Uninstall.exe')) {
        $script.Add('Push "$INSTDIR\' + $name + '"')
        $script.Add('Call ${prefix}ValidateEntry')
    }
    $script.Add('!macroend')
    $script.Add('!macro InstallPayload')
    $last = $null
    foreach ($name in $files) {
        $relative = [IO.Path]::GetDirectoryName($name)
        if ($relative -ne $last) {
            $script.Add('SetOutPath "$INSTDIR\' + $relative + '"')
            $last = $relative
        }
        $script.Add('File "' + $root + '\' + $name + '"')
    }
    $script.Add('!macroend')
    $script.Add('!macro RemovePayload')
    foreach ($name in $files) {
        if ($name -ne 'Firebird Console.exe') { $script.Add('Delete "$INSTDIR\' + $name + '"') }
    }
    for ($i = $folders.Count - 1; $i -ge 0; $i--) { $script.Add('RMDir "$INSTDIR\' + $folders[$i] + '"') }
    $script.Add('!macroend')
    [IO.File]::WriteAllLines($include, $script, [Text.UTF8Encoding]::new($true))
    $icon = Join-Path $root 'resources\app\icon.ico'
    $arguments = @('/V2', '/INPUTCHARSET', 'UTF8', "/DManifest=$include", "/DInstaller=$destination",
        "/DAppVersion=$appVersion", "/DRevision=$installerRevision", "/DProductIcon=$icon", (Join-Path $PSScriptRoot 'installer.nsi'))
    & $compiler @arguments
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $destination -PathType Leaf)) {
        throw "Installer compilation failed with exit code $LASTEXITCODE."
    }
    [PSCustomObject]@{
        Installer = $destination
        FileVersion = "$appVersion.$installerRevision"
        PayloadFiles = $files.Count
        MaxInstallPath = $limit
        LongestRelativePath = $max
        InstallerRevision = $installerRevision
        Bytes = (Get-Item -LiteralPath $destination).Length
        SHA256 = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash
    }
} finally {
    if (Test-Path -LiteralPath $include) { [IO.File]::Delete($include) }
}
