$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and
    $_.GetParameters().Length -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

function Complete-WinRT($Operation, [type]$ResultType) {
    $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
    $task.GetAwaiter().GetResult()
}

$language = [Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime]::new('ru')
$engine = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]::TryCreateFromLanguage($language)
if ($null -eq $engine) {
    throw 'Install the Russian OCR language in Windows.'
}

$images = Get-ChildItem -LiteralPath $env:KANTKOD_OCR_IMAGES -File -Filter 'page-*.*' |
    Where-Object { $_.Extension -in '.png', '.jpg', '.jpeg' } | Sort-Object Name
$pages = foreach ($image in $images) {
    $file = Complete-WinRT (
        [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]::GetFileFromPathAsync($image.FullName)
    ) ([Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime])
    $stream = Complete-WinRT ($file.OpenReadAsync()) (
        [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType=WindowsRuntime]
    )
    try {
        $decoder = Complete-WinRT (
            [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]::CreateAsync($stream)
        ) ([Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime])
        if ($decoder.PixelWidth -gt 8192 -or $decoder.PixelHeight -gt 8192 -or
            [long]$decoder.PixelWidth * $decoder.PixelHeight -gt 20000000) {
            throw 'The image is too large for local OCR.'
        }
        $bitmap = Complete-WinRT ($decoder.GetSoftwareBitmapAsync()) (
            [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
        )
        try {
            $result = Complete-WinRT ($engine.RecognizeAsync($bitmap)) (
                [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
            )
            $bounds = @()
            if ($env:KANTKOD_OCR_GEOMETRY -eq '1') {
                $bounds = @(foreach ($line in $result.Lines) {
                    $words = @($line.Words | ForEach-Object { $_.BoundingRect })
                    if (!$words.Count) { ,@(); continue }
                    $left = ($words | Measure-Object -Property X -Minimum).Minimum
                    $top = ($words | Measure-Object -Property Y -Minimum).Minimum
                    $right = ($words | ForEach-Object { $_.X + $_.Width } | Measure-Object -Maximum).Maximum
                    $bottom = ($words | ForEach-Object { $_.Y + $_.Height } | Measure-Object -Maximum).Maximum
                    ,@(($left / $decoder.PixelWidth), ($top / $decoder.PixelHeight),
                       ($right / $decoder.PixelWidth), ($bottom / $decoder.PixelHeight))
                })
            }
            [pscustomobject]@{
                number = [int]($image.BaseName -replace '^page-', '')
                lines = @($result.Lines | ForEach-Object { $_.Text })
                bounds = $bounds
            }
        } finally {
            $bitmap.Dispose()
        }
    } finally {
        $stream.Dispose()
    }
}

ConvertTo-Json -InputObject @($pages) -Compress -Depth 4
