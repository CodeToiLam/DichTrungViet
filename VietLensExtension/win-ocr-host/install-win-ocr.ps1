# VietLens 2.0 — 1-Click Installer for Windows Native OCR Host
param(
  [string]$ExtensionId = ""
)

$ErrorActionPreference = "Stop"
$hostDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$cmdPath = Join-Path $hostDir "vietlens_ocr_host.cmd"
$manifestPath = Join-Path $hostDir "com.vietlens.ocr.json"

Write-Host "=== VietLens 2.0 — Cai dat Windows Native OCR Offline ===" -ForegroundColor Cyan

if (-not $ExtensionId) {
  Write-Host ""
  Write-Host "Mo chrome://extensions (hoac edge://extensions), bat Developer mode va copy ID cua VietLens."
  $ExtensionId = Read-Host "Dan Extension ID vao day (vd: abcdefghijklmnopqrstuvwxyz123456)"
}
$ExtensionId = ($ExtensionId -replace '\s+', '').ToLower()
if (-not ($ExtensionId -match '^[a-p]{32}$')) {
  Write-Host "Extension ID khong hop le (phai gom 32 ky tu a-p). Huy cai dat." -ForegroundColor Red
  exit 1
}

$manifestObj = @{
  name = "com.vietlens.ocr"
  description = "VietLens 2.0 Windows Native OCR Host"
  path = $cmdPath
  type = "stdio"
  allowed_origins = @("chrome-extension://$ExtensionId/")
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($manifestPath, ($manifestObj | ConvertTo-Json -Depth 4), $utf8NoBom)

$regKeys = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.vietlens.ocr",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.vietlens.ocr",
  "HKCU:\Software\CocCoc\Browser\NativeMessagingHosts\com.vietlens.ocr",
  "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.vietlens.ocr"
)

foreach ($rk in $regKeys) {
  New-Item -Path $rk -Force | Out-Null
  Set-ItemProperty -Path $rk -Name "(Default)" -Value $manifestPath
}

Write-Host ""
Write-Host "Da dang ky Native Messaging Host tai:" -ForegroundColor Green
Write-Host "  $manifestPath"

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$langs = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag }
Write-Host ""
Write-Host "Cac goi ngon ngu Windows OCR dang co san: $($langs -join ', ')" -ForegroundColor Yellow

$needed = @("zh-CN", "ja-JP", "en-US")
$missing = @()
if (-not ($langs | Where-Object { $_ -like "zh*" })) { $missing += "Language.OCR~~~zh-CN~0.0.1.0" }
if (-not ($langs | Where-Object { $_ -like "ja*" })) { $missing += "Language.OCR~~~ja-JP~0.0.1.0" }
if (-not ($langs | Where-Object { $_ -like "en*" })) { $missing += "Language.OCR~~~en-US~0.0.1.0" }

if ($missing.Count -gt 0) {
  Write-Host ""
  Write-Host "Luu y: Windows cua ban chua cai goi OCR cho Trung/Nhat. De doc anh truyen Trung/Nhat offline," -ForegroundColor Yellow
  Write-Host "hay mo PowerShell (Run as Administrator) va chay:" -ForegroundColor Yellow
  foreach ($cap in $missing) {
    Write-Host "  Add-WindowsCapability -Online -Name $cap"
  }
}
Write-Host ""
Write-Host "Hoan tat! Khoi dong lai extension hoac bam 'Kiem tra OCR' trong popup VietLens." -ForegroundColor Green
