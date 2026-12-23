param([Parameter(Mandatory=$true)][string]$Config)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$cfg = Get-Content -LiteralPath $Config -Raw | ConvertFrom-Json -AsHashtable
$root = Split-Path -Parent $Config
$script = Join-Path $root 'hotline.mjs'
$node = $cfg.node
$storage = Join-Path $root 'evidence'
$encFile = Join-Path $root 'api-key.dpapi'
$secure = $null
$key = $null
try {
    if (-not (Test-Path -LiteralPath $script -PathType Leaf)) { throw 'Hotline program missing' }
    $bytes = [IO.File]::ReadAllBytes($script)
    $actual = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
    if ($actual -ne '215b4d938a3cc848df9b819720aa1c353cff3014de12fa38c1de9a5f7184255a') { throw 'Hotline program hash mismatch' }

    Write-Host '1: ChatGPTからの依頼を受信（1件処理後終了）'
    Write-Host '2: AnythingLLMからChatGPTへ新規連絡'
    Write-Host '3: ChatGPTからの成果を表示'
    Write-Host '4: 投稿失敗した送信を再開'
    Write-Host '5: 保存候補と投稿先を確認してGitHubへ投稿'
    $choice = Read-Host '番号'
    if ($choice -notin @('1','2','3','4','5')) { return }
    $mode = if ($choice -eq '1') {'receive'} elseif ($choice -eq '3') {'read'} elseif ($choice -eq '5') {'publish'} else {'send'}
    $data = @{repo=$cfg.repo;pr=$cfg.pr;gh=$cfg.gh;storage=$storage;base=$cfg.base;workspaceName=$cfg.workspaceName;mode=$mode;waitSeconds=600}
    if ($choice -eq '2') {
        $data.text = Read-Host 'AnythingLLMに渡す依頼'
        if (-not $data.text.Trim()) { return }
        $data.newRequest = $true
    }
    if ($choice -eq '4') {
        $pending = Join-Path $storage 'outgoing.json'
        if (-not (Test-Path -LiteralPath $pending)) { throw '保存済み送信がありません' }
        $data.text = (Get-Content -LiteralPath $pending -Raw | ConvertFrom-Json).userText
        $data.newRequest = $false
    }
    if ($mode -eq 'publish') {
        Get-ChildItem -LiteralPath $storage -File | Where-Object Name -Match '^(outgoing|result-[1-9][0-9]*)\.json$' | Select-Object -ExpandProperty Name
        $file = Read-Host '投稿する保存候補のファイル名'
        if ($file -cnotmatch '^(outgoing|result-[1-9][0-9]*)\.json$') { throw '保存候補名が不正です' }
        $candidate = [IO.File]::ReadAllBytes((Join-Path $storage $file))
        $settings = [Text.UTF8Encoding]::new($false,$true)
        Write-Host ('GitHub投稿先: ' + $cfg.repo + ' PR #' + $cfg.pr)
        Write-Host ($settings.GetString($candidate))
        if ((Read-Host 'この内容を指定先へ投稿する場合は publish と入力') -cne 'publish') { return }
        $data.file = $file
        $data.approvedPublication = @{repo=$cfg.repo;pr=$cfg.pr;sha256=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($candidate)).ToLowerInvariant()}
    }
    if ($mode -in @('send','receive')) {
        if (Test-Path -LiteralPath $encFile) {
            try {
                $encrypted = [IO.File]::ReadAllText($encFile).Trim()
                if ([string]::IsNullOrWhiteSpace($encrypted)) {
                    throw 'Empty encrypted key'
                }
                $secure = ConvertTo-SecureString -String $encrypted -ErrorAction Stop
                if ($secure.Length -eq 0) { throw 'Empty decrypted key' }
            } catch {
                if ($secure) { $secure.Dispose() }
                $secure = $null
                Write-Host '保存済みAPIキーを復号できないため再入力します。元の保存ファイルは維持します。' -ForegroundColor Yellow
            }
        }
        if (-not $secure) {
            $secure = Read-Host 'AnythingLLM APIキー' -AsSecureString
            if ($secure.Length -eq 0) { throw 'APIキーが空です' }
            if ((Read-Host 'このWindowsユーザー専用に暗号化保存する場合 Y（省略可）') -ceq 'Y') {
                $temp = $encFile + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
                $roundTrip = $null
                try {
                    $encrypted = ConvertFrom-SecureString -SecureString $secure -ErrorAction Stop
                    [IO.File]::WriteAllText($temp, $encrypted, [Text.Encoding]::ASCII)
                    $roundTrip = ConvertTo-SecureString -String ([IO.File]::ReadAllText($temp).Trim()) -ErrorAction Stop
                    if ([Net.NetworkCredential]::new('', $roundTrip).Password -cne [Net.NetworkCredential]::new('', $secure).Password) {
                        throw 'Encrypted key round-trip mismatch'
                    }
                    if (Test-Path -LiteralPath $encFile) {
                        $backup = $encFile + '.' + [Guid]::NewGuid().ToString('N') + '.bak'
                        [IO.File]::Replace($temp, $encFile, $backup)
                    } else {
                        [IO.File]::Move($temp, $encFile)
                    }
                    Write-Host 'PASS: APIキー暗号化保存・復号照合'
                } catch {
                    Write-Host 'APIキーの保存に失敗しました。今回の通信は入力済みキーで続行します。' -ForegroundColor Yellow
                } finally {
                    if ($roundTrip) { $roundTrip.Dispose() }
                    if (Test-Path -LiteralPath $temp) {
                        Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
                    }
                }
            }
        }
        $key = [Net.NetworkCredential]::new('', $secure).Password
        $data.apiKey = $key
    }
    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $node
    $psi.ArgumentList.Add($script)
    $psi.UseShellExecute = $false
    foreach ($name in @($psi.Environment.Keys)) {
        if ($name -notmatch '^(PATH|PATHEXT|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|XDG_CONFIG_HOME|SystemRoot|WINDIR|COMSPEC|LANG|LC_[A-Z_]+|TEMP|TMP|GH_CONFIG_DIR|GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)$') {
            [void]$psi.Environment.Remove($name)
        }
    }
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $utf8 = [Text.UTF8Encoding]::new($false)
    $psi.StandardInputEncoding = $utf8
    $psi.StandardOutputEncoding = $utf8
    $psi.StandardErrorEncoding = $utf8
    $p = [Diagnostics.Process]::Start($psi)
    try {
        $err = $p.StandardError.ReadToEndAsync()
        $p.StandardInput.WriteLine(($data | ConvertTo-Json -Depth 10 -Compress))
        $p.StandardInput.Close()
        $data.Clear()
        $key = $null
        while ($null -ne ($line = $p.StandardOutput.ReadLine())) { Write-Host $line }
        $p.WaitForExit()
        $e = $err.GetAwaiter().GetResult()
        if ($e) { Write-Host $e }
        if ($p.ExitCode -ne 0) { throw 'Hotline processing failed; see output' }
    } finally {
        if (-not $p.HasExited) { $p.Kill($true) }
        $p.Dispose()
    }
} finally {
    if ($data) { $data.Clear() }
    $key = $null
    if ($secure) { $secure.Dispose() }
}
