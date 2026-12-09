[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)]
  [AllowEmptyString()]
  [string]$Subject,

  [Parameter(Mandatory=$true)]
  [AllowNull()]
  [AllowEmptyString()]
  [string]$ExpectedPublisher,

  [Parameter(Mandatory=$false)]
  [AllowEmptyString()]
  [string]$ArtifactName = 'artifact'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Split-DistinguishedName {
  param([Parameter(Mandatory=$true)][AllowEmptyString()][string]$Value)

  $parts = New-Object System.Collections.Generic.List[string]
  $current = New-Object System.Text.StringBuilder
  $quoted = $false
  $escaped = $false
  foreach ($character in $Value.ToCharArray()) {
    if ($escaped) {
      [void]$current.Append($character)
      $escaped = $false
      continue
    }
    if ($character -eq '\') {
      [void]$current.Append($character)
      $escaped = $true
      continue
    }
    if ($character -eq '"') {
      [void]$current.Append($character)
      $quoted = -not $quoted
      continue
    }
    if ($character -eq ',' -and -not $quoted) {
      $parts.Add($current.ToString())
      [void]$current.Clear()
      continue
    }
    [void]$current.Append($character)
  }
  if ($escaped) { throw "Malformed certificate subject for ${ArtifactName}: trailing escape" }
  if ($quoted) { throw "Malformed certificate subject for ${ArtifactName}: unterminated quote" }
  $parts.Add($current.ToString())
  return $parts
}

function ConvertFrom-DistinguishedNameValue {
  param([Parameter(Mandatory=$true)][AllowEmptyString()][string]$Value)

  $text = $Value.Trim()
  $quoted = $text.Length -ge 2 -and $text[0] -eq '"' -and $text[$text.Length - 1] -eq '"'
  if ($quoted) {
    $text = $text.Substring(1, $text.Length - 2).Replace('""', '"')
  }
  $decoded = New-Object System.Text.StringBuilder
  $index = 0
  while ($index -lt $text.Length) {
    if ($text[$index] -ne '\') {
      [void]$decoded.Append($text[$index])
      $index++
      continue
    }
    if ($index + 1 -ge $text.Length) { throw "Malformed certificate CN value for ${ArtifactName}: trailing escape" }
    $next = $text[$index + 1]
    if ($index + 2 -lt $text.Length -and $next -match '[0-9A-Fa-f]' -and $text[$index + 2] -match '[0-9A-Fa-f]') {
      $byte = [Convert]::ToInt32($text.Substring($index + 1, 2), 16)
      [void]$decoded.Append([char]$byte)
      $index += 3
      continue
    }
    [void]$decoded.Append($next)
    $index += 2
  }
  return $decoded.ToString()
}

function Get-CertificateCommonNames {
  param([Parameter(Mandatory=$true)][AllowEmptyString()][string]$DistinguishedName)

  $names = New-Object System.Collections.Generic.List[string]
  foreach ($rdn in Split-DistinguishedName -Value $DistinguishedName) {
    $entry = $rdn.Trim()
    $separator = $entry.IndexOf('=')
    if ($separator -lt 0) { continue }
    $attribute = $entry.Substring(0, $separator).Trim()
    if ($attribute -ieq 'CN') { $names.Add((ConvertFrom-DistinguishedNameValue -Value $entry.Substring($separator + 1))) }
  }
  return $names
}

if ([string]::IsNullOrWhiteSpace($ExpectedPublisher)) {
  throw "HARNESS_WINDOWS_PUBLISHER_NAME must be configured for signed release validation of $ArtifactName"
}

$commonNames = @(Get-CertificateCommonNames -DistinguishedName $Subject)
if ($commonNames.Count -ne 1) {
  throw "Expected exactly one certificate CN for $ArtifactName; found $($commonNames.Count)"
}
if ($commonNames[0] -cne $ExpectedPublisher) {
  throw "Certificate publisher mismatch for $ArtifactName"
}
Write-Output "Publisher verified for $ArtifactName"
