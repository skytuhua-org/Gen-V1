# Fixed application-owned helper. Paths arrive only as JSON data on stdin.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
# The C# source is the same fixed application-owned input used by the native
# executable launcher; keeping one canonical source prevents transport drift.
$source = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-path-guard.cs'))
Add-Type -TypeDefinition $source -ReferencedAssemblies 'System.Web.Extensions'
try {
  while ($null -ne ($line = [Console]::ReadLine())) {
    $request = $line | ConvertFrom-Json
    if ($request.command -eq 'acquire') {
      [HarnessPathGuard]::Begin([string]$request.id)
      foreach ($entry in $request.paths) { [HarnessPathGuard]::Acquire([string]$entry.path, [bool]$entry.leaf, [string]$entry.dev, [string]$entry.ino, [bool]$entry.empty, [bool]$entry.tree, [bool]$entry.readOnly, [bool]$entry.allowChildWrites, [string]$entry.childWriteRoot, [bool]$entry.gitMetadataImport) }
    } elseif ($request.command -eq 'release') { [HarnessPathGuard]::Release([string]$request.id) }
    elseif ($request.command -eq 'removeOwned') { [HarnessPathGuard]::RemoveOwned([string]$request.path, [string]$request.dev, [string]$request.ino, [bool]$request.empty, [bool]$request.directory) }
    elseif ($request.command -eq 'replaceOwned') { [HarnessPathGuard]::ReplaceOwned([string]$request.source, [string]$request.destination, [string]$request.dev, [string]$request.ino, [string]$request.sha256, [string]$request.targetDev, [string]$request.targetIno, [string]$request.targetSha256) }
    else { throw 'Invalid guard request' }
    if ($request.command -eq 'acquire' -and @($request.paths | Where-Object { $_.tree }).Count -gt 0) {
      [Console]::WriteLine((@{ id = [string]$request.id; entries = @([HarnessPathGuard]::GetManifest([string]$request.id)) } | ConvertTo-Json -Compress -Depth 5))
    } else { [Console]::WriteLine([string]$request.id) }
    [Console]::Out.Flush()
  }
} catch {
  $failure = $_.Exception.GetBaseException()
  [Console]::Error.WriteLine('GUARD_NATIVE_ERROR:' + $failure.HResult)
  [Console]::Error.WriteLine('GUARD_NATIVE_MESSAGE:' + $failure.Message)
  exit 1
}
finally { [HarnessPathGuard]::ReleaseAll() }
