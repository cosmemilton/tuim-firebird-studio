$ErrorActionPreference = 'Stop'
$source = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\scripts\windows\LocalDatabases.cs'))
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('firebird-desktop-test-' + [guid]::NewGuid().ToString('N'))
$folder = Join-Path $fixture ('firebird-desktop-fixture-' + [guid]::NewGuid().ToString('N'))
$blocked = Join-Path $folder 'Bloqueado'
$outside = Join-Path $fixture 'Externo'
$junction = Join-Path $folder 'Atalho'
$runner = Join-Path $fixture 'Case.exe'
$original = $null

[void](New-Item -ItemType Directory -Path $fixture)
try {
    & 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /target:exe /platform:x64 /optimize+ /codepage:65001 /r:System.Web.Extensions.dll /main:LocalDatabasesTest /out:$runner $source (Join-Path $PSScriptRoot 'LocalDatabasesTest.cs')
    if ($LASTEXITCODE -ne 0) { throw 'Falha de compilação.' }
    [void](New-Item -ItemType Directory -Path $folder, $outside, $blocked, (Join-Path $folder ('Pasta ' + [char]0xE1)))
    foreach ($name in 'Arquivo.GDB', 'Dados.fdb', 'Teste.ib', 'Dados.txt', 'Link.fdb') {
        [void](New-Item -ItemType File -Path (Join-Path $folder $name))
    }
    [void](New-Item -ItemType File -Path (Join-Path $outside 'Fora.fdb'))
    [void](New-Item -ItemType HardLink -Path (Join-Path $folder 'Link2.fdb') -Target (Join-Path $folder 'Link.fdb'))
    [void](New-Item -ItemType Junction -Path $junction -Target $outside)
    $original = Get-Acl -LiteralPath $blocked
    $acl = Get-Acl -LiteralPath $blocked
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        [Security.Principal.WindowsIdentity]::GetCurrent().User,
        [Security.AccessControl.FileSystemRights]::ListDirectory,
        [Security.AccessControl.AccessControlType]::Deny
    ))
    Set-Acl -LiteralPath $blocked -AclObject $acl
    & $runner $folder
    if ($LASTEXITCODE -ne 0) { throw 'Falha na validação nativa.' }
    $nested = Join-Path $folder ('Pasta ' + [char]0xE1)
    [void](New-Item -ItemType File -Path (Join-Path $nested ('Base a' + [char]0xE7 + [char]0xE3 + 'o.fdb')))
    & node (Join-Path $PSScriptRoot 'desktop-provider.mjs') $folder
    if ($LASTEXITCODE -ne 0) { throw 'Falha no processo local.' }
} finally {
    if ($original) { Set-Acl -LiteralPath $blocked -AclObject $original }
    if (Test-Path -LiteralPath $junction) { [IO.Directory]::Delete($junction) }
    $root = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    if ([IO.Path]::GetDirectoryName($fixture) -eq $root -and [IO.Path]::GetFileName($fixture) -match '^firebird-desktop-test-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $fixture -Recurse -Force
    }
}
