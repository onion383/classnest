param(
  [string]$Python = 'python',
  [string]$FFmpeg = 'ffmpeg',
  [string]$Video = 'tmp/film-base.mp4',
  [string]$Output,
  [switch]$MixOnly
)
$ErrorActionPreference = 'Stop'
$previous = $env:FFMPEG_PATH
Push-Location "$PSScriptRoot/.."
try {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
  $run = "out/builds/$stamp"
  if (!$Output) { $Output = "out/ClassNest-Pace-$stamp.mp4" }
  if (!$MixOnly -and (Test-Path -LiteralPath $Output)) {
    throw "Output already exists: $Output"
  }
  $env:FFMPEG_PATH = (Get-Command $FFmpeg).Source
  New-Item -ItemType Directory -Path $run | Out-Null
  Copy-Item -LiteralPath audio,compositions,index.html -Destination $run -Recurse
  $files = @('film-actions.json','film-samples.json','film-sfx.cues.json','score-edits.json','film-sfx.wav','score.wav','film-mix.wav')
  $prior = New-Item -ItemType Directory -Path "$run/before"
  foreach ($name in $files) {
    if (Test-Path -LiteralPath "tmp/$name") { Copy-Item -LiteralPath "tmp/$name" -Destination $prior.FullName }
  }
  node audio/events.js
  if ($LASTEXITCODE) { throw 'Timeline extraction failed' }
  & $Python -B -X utf8 "$HOME/.codex/skills/shouzhuo-sfx/scripts/render_sfx.py" tmp/film-actions.json --out tmp/film-sfx.wav
  if ($LASTEXITCODE) { throw 'SFX render failed' }
  node audio/mix.js
  if ($LASTEXITCODE) { throw 'Mix failed' }
  foreach ($name in $files) { Copy-Item -LiteralPath "tmp/$name" -Destination $run }
  Write-Output "Mix saved in $run"
  if (!$MixOnly) {
    New-Item -Type Directory -Force out | Out-Null
    $seconds = (Get-Content tmp/film-actions.json -Raw -Encoding utf8 | ConvertFrom-Json).duration_sec
    & $env:FFMPEG_PATH -v error -n -i $Video -i "$run/film-mix.wav" -map 0:v:0 -map 1:a:0 -c:v copy -c:a aac -b:a 256k -movflags +faststart -t $seconds $Output
    if ($LASTEXITCODE) { throw 'Video mux failed' }
    Write-Output "Video saved as $Output"
  }
} finally {
  $env:FFMPEG_PATH = $previous
  Pop-Location
}

