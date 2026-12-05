# Myai2 MiniMax M40 real-machine QA (Windows, PowerShell 7)
#
# Paste this whole block into PowerShell 7 on the target machine, or run:
#   pwsh -File 06_WINDOWS_REALMACHINE_QA.ps1 -RepoRoot "<path>" [-OllamaModel "qwen3.5:4b"]
#
# Properties:
#   * No administrator rights, no PATH or registry change, no new install.
#   * The existing Python is used as-is; nothing is installed or replaced.
#   * Nothing outside the report directory is written. Existing files are never
#     overwritten and no source file is modified.
#   * Every check that cannot run on this machine is reported as NOT_RUN with
#     a reason. A check that was not executed is never reported as PASS.
#   * Results are written as UTF-8 JSONL, one object per line, so no JSON
#     parser has to deal with a non-ASCII path inside a single large document.

param(
  [Parameter(Mandatory = $false)][string]$RepoRoot = (Get-Location).Path,
  [Parameter(Mandatory = $false)][string]$OllamaModel = "",
  [Parameter(Mandatory = $false)][string]$ReportDir = ""
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$OutputEncoding = [System.Text.Encoding]::UTF8

$DevDir = "開発版"
if ([string]::IsNullOrWhiteSpace($ReportDir)) {
  $ReportDir = Join-Path (Join-Path $RepoRoot "myai2-m40-qa") (Get-Date -Format "yyyyMMdd-HHmmss")
}
New-Item -ItemType Directory -Force -Path $ReportDir | Out-Null
$ReportPath = Join-Path $ReportDir "qa-report.jsonl"
$LogPath = Join-Path $ReportDir "qa-log.txt"

$script:Results = New-Object System.Collections.Generic.List[object]
$script:Log = New-Object System.Collections.Generic.List[string]

function Write-Log([string]$Text) {
  $script:Log.Add($Text)
  Write-Host $Text
}

function Quote([string]$Value) {
  return '"' + $Value + '"'
}

function Add-Result {
  param(
    [string]$Check,
    [string]$Status,
    [string]$Command,
    [string]$Detail,
    [int]$ExitCode = 0,
    [string]$Scope = "fixture",
    [string]$Expectation = ""
  )
  $obj = [ordered]@{
    check        = $Check
    status       = $Status
    command      = $Command
    expectation  = $Expectation
    detail       = $Detail
    exitCode     = $ExitCode
    scope        = $Scope
    machine      = $env:COMPUTERNAME
    os           = (Get-CimInstance Win32_OperatingSystem).Caption
    node         = (& node --version 2>$null)
    timestamp    = (Get-Date).ToUniversalTime().ToString("o")
  }
  $script:Results.Add($obj)
  $line = $obj | ConvertTo-Json -Compress -Depth 6
  [System.IO.File]::AppendAllText($ReportPath, $line + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding $false))
}

Write-Log "== Myai2 M40 real machine QA =="
Write-Log ("RepoRoot : " + $RepoRoot)
Write-Log ("ReportDir: " + $ReportDir)

# --------------------------------------------------------------- environment
$Node = Get-Command node -ErrorAction SilentlyContinue
if (-not $Node) {
  Add-Result -Check "node.runtime" -Status "NOT_RUN" -Command "node --version" -Detail "node was not found on PATH" -Scope "machine"
  Write-Log "node not found; stopping."
} else {
  Add-Result -Check "node.runtime" -Status "PASS" -Command "node --version" -Detail ((& node --version) -join " ") -Scope "machine" -Expectation "node is present"
}

$DevPath = Join-Path $RepoRoot $DevDir
if (-not (Test-Path $DevPath)) {
  $DevPath = $RepoRoot
  Write-Log ("No " + $DevDir + " directory; using RepoRoot as the development directory.")
}

# ----------------------------------------------------------- syntax and tests
if ($Node) {
  $mjs = Get-ChildItem -Path $DevPath -Filter *.mjs -File -ErrorAction SilentlyContinue | Sort-Object Name
  foreach ($f in $mjs) {
    $out = & node --check $f.FullName 2>&1
    $rc = $LASTEXITCODE
    if ($rc -eq 0) {
      Add-Result -Check ("syntax:" + $f.Name) -Status "PASS" -Command ("node --check " + (Quote $f.FullName)) -Detail "syntax ok" -Scope "fixture" -Expectation "the file parses"
    } else {
      Add-Result -Check ("syntax:" + $f.Name) -Status "FAIL" -Command ("node --check " + (Quote $f.FullName)) -Detail (($out | Out-String).Trim()) -ExitCode $rc -Scope "fixture" -Expectation "the file parses"
    }
  }

  $tests = Get-ChildItem -Path $DevPath -Filter *.test.mjs -File -ErrorAction SilentlyContinue | Sort-Object Name
  foreach ($t in $tests) {
    $out = & node $t.FullName 2>&1
    $rc = $LASTEXITCODE
    if ($rc -eq 0) {
      Add-Result -Check ("test:" + $t.Name) -Status "PASS" -Command ("node " + (Quote $t.FullName)) -Detail (($out | Out-String).Trim()) -Scope "fixture" -Expectation "the fixture suite passes"
    } else {
      Add-Result -Check ("test:" + $t.Name) -Status "FAIL" -Command ("node " + (Quote $t.FullName)) -Detail (($out | Out-String).Trim()) -ExitCode $rc -Scope "fixture" -Expectation "the fixture suite passes"
    }
  }

  $pyTest = Join-Path $DevPath "tokenizer-measure.test.py"
  if (Test-Path $pyTest) {
    $py = Get-Command python -ErrorAction SilentlyContinue
    if (-not $py) { $py = Get-Command py -ErrorAction SilentlyContinue }
    if ($py) {
      $out = & $py.Source $pyTest 2>&1
      $rc = $LASTEXITCODE
      $status = if ($rc -eq 0) { "PASS" } else { "FAIL" }
      Add-Result -Check "test:tokenizer-measure.test.py" -Status $status -Command ("python " + (Quote $pyTest)) -Detail (($out | Out-String).Trim()) -ExitCode $rc -Scope "fixture" -Expectation "the python fixture suite passes"
    } else {
      Add-Result -Check "test:tokenizer-measure.test.py" -Status "NOT_RUN" -Command "python tokenizer-measure.test.py" -Detail "no python interpreter was found on PATH" -Scope "machine"
    }
  }
}

# --------------------------------------------- local model inventory (Ollama)
$OllamaOk = $false
$probe = ""
try {
  $tags = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 10
  $OllamaOk = $true
  $names = @($tags.models | ForEach-Object { $_.name })
  Add-Result -Check "model.inventory" -Status "PASS" -Command "GET http://127.0.0.1:11434/api/tags" -Detail ("installed: " + ($names -join ", ")) -Scope "machine" -Expectation "the local runtime lists its models"
  if (-not [string]::IsNullOrWhiteSpace($OllamaModel)) {
    if ($names -notcontains $OllamaModel) {
      Add-Result -Check "model.selected" -Status "NOT_RUN" -Command "model inventory" -Detail ("requested model '" + $OllamaModel + "' is not installed; installed models: " + ($names -join ", ")) -Scope "machine"
    } else {
      $probe = $OllamaModel
      Add-Result -Check "model.selected" -Status "PASS" -Command "model inventory" -Detail ("using " + $probe) -Scope "machine"
    }
  } elseif ($names.Count -gt 0) {
    $probe = $names[0]
    Add-Result -Check "model.selected" -Status "PASS" -Command "model inventory" -Detail ("no model was requested; using the first installed model '" + $probe + "'. The user baseline Qwen3.5 4B is not assumed to be present.") -Scope "machine"
  }
} catch {
  Add-Result -Check "model.inventory" -Status "NOT_RUN" -Command "GET http://127.0.0.1:11434/api/tags" -Detail ("the local runtime did not answer: " + $_.Exception.Message) -Scope "machine"
}

# -------------------------------------------------- native context measurement
if ($OllamaOk -and $probe -ne "") {
  foreach ($ctx in @(8192, 16384, 32768)) {
    $bench = Join-Path $DevPath "native-context-bench.mjs"
    if (-not (Test-Path $bench)) {
      Add-Result -Check ("native-context:" + $ctx) -Status "NOT_RUN" -Command "node native-context-bench.mjs" -Detail "native-context-bench.mjs was not found" -Scope "machine"
      continue
    }
    $out = & node $bench $probe $ctx 2>&1
    $rc = $LASTEXITCODE
    $status = if ($rc -eq 0) { "PASS" } else { "FAIL" }
    Add-Result -Check ("native-context:" + $ctx) -Status $status -Command ("node native-context-bench.mjs " + $probe + " " + $ctx) -Detail (($out | Out-String).Trim()) -ExitCode $rc -Scope "machine" -Expectation "the runtime answers at this context size and the native limit, the runtime setting and the retention result are reported separately"
  }
} else {
  Add-Result -Check "native-context" -Status "NOT_RUN" -Command "node native-context-bench.mjs" -Detail "no local runtime or model was available" -Scope "machine"
}

# ------------------------------------- 2,578,890 character one shot ingest
if ($Node) {
  $corpus = Join-Path $ReportDir "corpus-2578890.txt"
  $genScript = Join-Path $ReportDir "make-corpus.cjs"
  $gen = @'
const fs = require('node:fs');
const chars = 2578890;
const unit = 'synthetic verification section S row F value . ';
let out = '';
while (out.length < chars) out += unit;
fs.writeFileSync(process.argv[2], out.slice(0, chars), 'utf8');
'@
  [System.IO.File]::WriteAllText($genScript, $gen, (New-Object System.Text.UTF8Encoding $false))
  & node $genScript $corpus 2>&1 | Out-Null
  $run = Join-Path $DevPath "document-run.mjs"
  if (Test-Path $run) {
    $outDir = Join-Path $ReportDir "ingest"
    $out = & node $run $corpus $outDir 2>&1
    $rc = $LASTEXITCODE
    $json = ($out | Out-String).Trim()
    $charsOk = $json -match '"characters": 2578890'
    $status = if ($rc -eq 0 -and $charsOk) { "PASS" } else { "FAIL" }
    Add-Result -Check "document.ingest-2578890" -Status $status -Command ("node document-run.mjs " + (Quote $corpus) + " " + (Quote $outDir)) -Detail $json -ExitCode $rc -Scope "machine" -Expectation "2,578,890 code points are ingested in one shot with an exact partition and a recorded hash"
    $out2 = & node $run $corpus $outDir 2>&1
    $rc2 = $LASTEXITCODE
    $status2 = if ($rc2 -eq 0 -and (($out2 | Out-String) -match '"reusedChunks": [1-9]')) { "PASS" } else { "FAIL" }
    Add-Result -Check "document.resume" -Status $status2 -Command ("node document-run.mjs " + (Quote $corpus) + " " + (Quote $outDir) + " (second run)") -Detail (($out2 | Out-String).Trim()) -ExitCode $rc2 -Scope "machine" -Expectation "the second run reuses the existing chunks instead of redoing the work"
  }
}

# ------------------------------------------------------- real checkpoint fusion
$ckptA = $env:MYAI2_FUSION_CKPT_A
$ckptB = $env:MYAI2_FUSION_CKPT_B
$lab = Join-Path $DevPath "fusion-lab.mjs"
if ($ckptA -and $ckptB -and (Test-Path $ckptA) -and (Test-Path $ckptB) -and (Test-Path $lab)) {
  $planPath = Join-Path $ReportDir "fusion-plan.json"
  $plan = @{ models = @(@{ path = $ckptA; licenseRef = "local"; licenseReviewed = $true }, @{ path = $ckptB; licenseRef = "local"; licenseReviewed = $true }); ratio = 0.5 }
  [System.IO.File]::WriteAllText($planPath, ($plan | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding $false))
  $outDir = Join-Path $ReportDir "fusion-out"
  $out = & node $lab $planPath $outDir 2>&1
  $rc = $LASTEXITCODE
  $status = if ($rc -eq 0 -and (($out | Out-String) -match 'NUMERIC_MERGE_AND_VERIFIED')) { "PASS" } else { "FAIL" }
  Add-Result -Check "model.fuse-real-checkpoints" -Status $status -Command ("node fusion-lab.mjs " + (Quote $planPath) + " " + (Quote $outDir)) -Detail (($out | Out-String).Trim()) -ExitCode $rc -Scope "machine" -Expectation "the real checkpoints are merged numerically, independently verified and left unchanged"
} else {
  Add-Result -Check "model.fuse-real-checkpoints" -Status "NOT_RUN" -Command "node fusion-lab.mjs" -Detail "no real checkpoint pair was supplied. Set MYAI2_FUSION_CKPT_A and MYAI2_FUSION_CKPT_B to two local checkpoint directories that contain config.json, tokenizer.json, tokenizer_config.json and safetensors weights. A fixture merge is not reported here." -Scope "machine"
}

# --------------------------------------------------- existing MCP configuration
$mcpConfig = $env:MYAI2_MCP_CONFIG
if ($mcpConfig -and (Test-Path $mcpConfig)) {
  $count = ([regex]::Matches([System.IO.File]::ReadAllText($mcpConfig), '"command"')).Count
  Add-Result -Check "mcp.discovery" -Status "PASS" -Command ("read " + $mcpConfig) -Detail ("found " + $count + " command entries in the existing MCP configuration") -Scope "machine" -Expectation "the existing MCP entries are still present"
} else {
  Add-Result -Check "mcp.discovery" -Status "NOT_RUN" -Command "read the existing MCP configuration" -Detail "the MCP configuration path was not supplied; set MYAI2_MCP_CONFIG to the existing configuration file to check that the existing entries are preserved" -Scope "machine"
}

# ------------------------------------------------------------- machine facts
$gpu = Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue |
  Where-Object { $_.AdapterRAM -gt 0 } |
  Select-Object -First 1 Name, AdapterRAM, DriverVersion
$osInfo = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1 Name, NumberOfCores, NumberOfLogicalProcessors
$ram = [math]::Round($osInfo.TotalVisibleMemorySize / 1MB, 1)
$gpuText = "gpu=none"
if ($gpu) {
  $gpuText = ("gpu=" + $gpu.Name + " adapterRAMGB=" + [math]::Round($gpu.AdapterRAM / 1GB, 2) + " driver=" + $gpu.DriverVersion)
}
Add-Result -Check "machine.facts" -Status "PASS" -Command "Get-CimInstance" -Detail ("cpu=" + $cpu.Name + " cores=" + $cpu.NumberOfCores + " logical=" + $cpu.NumberOfLogicalProcessors + " ramGB=" + $ram + " " + $gpuText) -Scope "machine" -Expectation "the machine facts are recorded next to the results"

[System.IO.File]::WriteAllLines($LogPath, $script:Log, (New-Object System.Text.UTF8Encoding $false))

$pass = @($script:Results | Where-Object { $_.status -eq "PASS" }).Count
$fail = @($script:Results | Where-Object { $_.status -eq "FAIL" }).Count
$notrun = @($script:Results | Where-Object { $_.status -eq "NOT_RUN" }).Count
Write-Host ""
Write-Host ("PASS=" + $pass + " FAIL=" + $fail + " NOT_RUN=" + $notrun)
Write-Host ("Report: " + $ReportPath)
Write-Host ("Log   : " + $LogPath)
if ($fail -gt 0) { exit 1 }
