# VietLens 2.0 — Windows Native OCR Host (WinRT Windows.Media.Ocr)
# Speaks Chrome Native Messaging 4-byte LE length-prefixed UTF-8 JSON protocol.
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.DataWriter, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime]

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await-WinRtOp {
  param($WinRtTask, [Type]$ResultType, [int]$TimeoutMs = 15000)
  $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
  if (-not $netTask.Wait($TimeoutMs)) {
    throw "WinRT OCR timed out after ${TimeoutMs}ms"
  }
  return $netTask.Result
}

$asTaskAction = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
})[0]

function Await-WinRtAction {
  param($WinRtAction)
  $netTask = $asTaskAction.Invoke($null, @($WinRtAction))
  $netTask.Wait(-1) | Out-Null
}

function Read-NativeMessage {
  $stdin = [Console]::OpenStandardInput()
  $lenBytes = New-Object byte[] 4
  $read = $stdin.Read($lenBytes, 0, 4)
  if ($read -lt 4) { return $null }
  $len = [BitConverter]::ToInt32($lenBytes, 0)
  if ($len -le 0 -or $len -gt 67108864) { return $null }
  $buf = New-Object byte[] $len
  $offset = 0
  while ($offset -lt $len) {
    $chunk = $stdin.Read($buf, $offset, $len - $offset)
    if ($chunk -le 0) { break }
    $offset += $chunk
  }
  $jsonText = [System.Text.Encoding]::UTF8.GetString($buf, 0, $offset)
  return ($jsonText | ConvertFrom-Json)
}

function Write-NativeMessage {
  param($Obj)
  $json = $Obj | ConvertTo-Json -Compress -Depth 6
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $lenBytes = [BitConverter]::GetBytes([int]$bytes.Length)
  $stdout = [Console]::OpenStandardOutput()
  $stdout.Write($lenBytes, 0, 4)
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

function Get-AvailableOcrTags {
  $langs = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
  $tags = @()
  foreach ($l in $langs) {
    $tags += $l.LanguageTag
  }
  return $tags
}

function Pick-OcrEngines {
  param([string]$SourceLang)
  $available = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
  $order = switch ($SourceLang) {
    "ja" { @("ja", "zh-Hans", "zh-Hant", "en") }
    "en" { @("en", "zh-Hans", "zh-Hant", "ja") }
    default { @("zh-Hans", "zh-Hant", "ja", "en") } # Priority: Chinese primary -> Japanese secondary -> English basic
  }

  $picked = @()
  $seen = @{}
  foreach ($prefix in $order) {
    foreach ($lang in $available) {
      if ($lang.LanguageTag -like "$prefix*" -and -not $seen.ContainsKey($lang.LanguageTag)) {
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
        if ($null -ne $engine) {
          $picked += @{ Tag = $lang.LanguageTag; Engine = $engine }
          $seen[$lang.LanguageTag] = $true
        }
      }
    }
  }
  if ($picked.Count -eq 0) {
    $fallback = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -ne $fallback) {
      $picked += @{ Tag = $fallback.RecognizerLanguage.LanguageTag; Engine = $fallback }
    }
  }
  return $picked
}

function Invoke-OcrOnBase64 {
  param([string]$Base64Data, [string]$SourceLang)
  $clean = $Base64Data
  if ($clean -match '^data:image/[^;]+;base64,(.+)$') {
    $clean = $Matches[1]
  }
  $bytes = [Convert]::FromBase64String($clean)

  $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
  $writer = New-Object Windows.Storage.Streams.DataWriter($stream)
  $writer.WriteBytes($bytes)
  $null = Await-WinRtOp ($writer.StoreAsync()) ([UInt32])
  $null = Await-WinRtOp ($writer.FlushAsync()) ([Boolean])
  $stream.Seek(0)

  $decoder = Await-WinRtOp ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await-WinRtOp ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied)) ([Windows.Graphics.Imaging.SoftwareBitmap])

  $imgW = [Math]::Max(1, [double]$bitmap.PixelWidth)
  $imgH = [Math]::Max(1, [double]$bitmap.PixelHeight)

  $engines = Pick-OcrEngines -SourceLang $SourceLang
  $availTags = Get-AvailableOcrTags
  if ($engines.Count -eq 0) {
    $bitmap.Dispose()
    $stream.Dispose()
    return @{
      ok = $false
      availableLanguages = $availTags
      error = "Windows chưa cài gói ngôn ngữ OCR nào."
    }
  }

  $bestLines = @()
  $bestTag = $engines[0].Tag
  $bestScore = -1
  $testedJa = $false

  foreach ($item in $engines) {
    # When auto-detecting, if we already have a strong zh-Hans result, still probe ja (once) to catch Japanese manga Kana
    if ($SourceLang -eq "auto" -and $bestScore -ge 6 -and $item.Tag -notlike "ja*") {
      if ($testedJa) { break }
      continue
    }
    $ocrRes = Await-WinRtOp ($item.Engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $linesOut = @()
    $kanaCount = 0
    $hanziCount = 0
    foreach ($line in $ocrRes.Lines) {
      $words = $line.Words
      if ($words.Count -eq 0) { continue }
      $minX = [double]::PositiveInfinity
      $minY = [double]::PositiveInfinity
      $maxX = 0.0
      $maxY = 0.0
      foreach ($w in $words) {
        $r = $w.BoundingRect
        if ($r.X -lt $minX) { $minX = $r.X }
        if ($r.Y -lt $minY) { $minY = $r.Y }
        if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
        if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
      }
      $txt = [string]$line.Text
      if ($item.Tag -like "zh*" -or $item.Tag -like "ja*") {
        $txt = $txt -replace '\s+', ''
      } else {
        $txt = $txt.Trim()
      }
      if (-not $txt) { continue }
      $kanaMatches = [regex]::Matches($txt, '[\u3040-\u30FF]')
      $hanziMatches = [regex]::Matches($txt, '[\u4E00-\u9FFF]')
      $kanaCount += $kanaMatches.Count
      $hanziCount += $hanziMatches.Count

      $y1 = [Math]::Round([Math]::Max(0, [Math]::Min(1000, ($minY / $imgH) * 1000)), 1)
      $x1 = [Math]::Round([Math]::Max(0, [Math]::Min(1000, ($minX / $imgW) * 1000)), 1)
      $y2 = [Math]::Round([Math]::Max($y1 + 2, [Math]::Min(1000, ($maxY / $imgH) * 1000)), 1)
      $x2 = [Math]::Round([Math]::Max($x1 + 2, [Math]::Min(1000, ($maxX / $imgW) * 1000)), 1)
      $linesOut += @{
        text = $txt
        bbox = @($y1, $x1, $y2, $x2)
      }
    }

    if ($item.Tag -like "ja*") {
      $testedJa = $true
    }

    $score = $hanziCount + ($kanaCount * 2) + $linesOut.Count
    if ($item.Tag -like "ja*" -and $kanaCount -ge 4) {
      # Genuine Japanese text has Hiragana/Katakana that zh-Hans OCR drops/corrupts
      $score += 200
    }

    if ($score -gt $bestScore -and $linesOut.Count -gt 0) {
      $bestLines = $linesOut
      $bestTag = $item.Tag
      $bestScore = $score
    }
    $charCount = 0
    foreach ($ln in $linesOut) {
      if ($ln.text) { $charCount += $ln.text.Length }
    }
    if ($SourceLang -ne "auto") {
      break
    }
    if ($item.Tag -like "ja*" -and $kanaCount -ge 4) {
      break
    }
  }

  $bitmap.Dispose()
  $stream.Dispose()

  $hasZhPack = $false
  foreach ($t in $availTags) {
    if ($t -like "zh*") { $hasZhPack = $true; break }
  }

  return @{
    ok = $true
    language = $bestTag
    availableLanguages = @($availTags)
    hasChinesePack = $hasZhPack
    width = [int]$imgW
    height = [int]$imgH
    lines = @($bestLines)
  }
}

while ($null -ne ($req = Read-NativeMessage)) {
  $respId = $req.id
  try {
    if ($req.cmd -eq "ping") {
      $out = @{
        ok = $true
        availableLanguages = @(Get-AvailableOcrTags)
      }
      if ($null -ne $respId) { $out.id = $respId }
      Write-NativeMessage $out
    } elseif ($req.cmd -eq "ocr") {
      $res = Invoke-OcrOnBase64 -Base64Data ([string]$req.imageBase64) -SourceLang ([string]$req.sourceLang)
      if ($null -ne $respId) { $res.id = $respId }
      Write-NativeMessage $res
    } else {
      $errObj = @{ ok = $false; error = "Unknown command" }
      if ($null -ne $respId) { $errObj.id = $respId }
      Write-NativeMessage $errObj
    }
  } catch {
    $errObj = @{ ok = $false; error = $_.Exception.Message }
    if ($null -ne $respId) { $errObj.id = $respId }
    Write-NativeMessage $errObj
  }
  if (-not $req.keepAlive) {
    break
  }
}
