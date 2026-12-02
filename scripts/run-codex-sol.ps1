[CmdletBinding()]
param(
    [string]$PromptFile,
    [string]$Prompt,
    [string]$WorkDir = (Get-Location).Path,
    [ValidateSet("read-only", "workspace-write")]
    [string]$Mode = "read-only",
    [string]$Model,
    [ValidateSet("", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra")]
    [string]$ReasoningEffort = "",
    [ValidateRange(0, 2147483647)]
    [int]$TimeoutSec = 0,
    [string]$OutputFile,
    [switch]$ResumeLast,
    [string]$SessionId,
    [switch]$Json,
    [switch]$SkipGitRepoCheck,
    [switch]$EnableNodeRepl,
    [string]$CodexPath,
    [string]$SettingsPath = "",
    [ValidateRange(0, 2147483647)]
    [int]$MaxTotalTimeoutSec = 0,
    [switch]$FastMode,
    [switch]$StandardSpeed
)

$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($SettingsPath)) {
    $SettingsPath = Join-Path (Split-Path -Parent $PSScriptRoot) "data\settings.json"
}

# Ensure UTF-8 (no BOM) when piping Chinese/Unicode text to codex on Windows PowerShell 5.1+
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = $utf8NoBom
try { [Console]::OutputEncoding = $utf8NoBom } catch {}

# Load persisted settings from Codex Sol Desk panel if present
$deskEnabled = $true
$deskModel = "gpt-6.2-sol"
$deskEffort = ""
$deskTimeout = 300
$deskTotalTimeout = 1800
$deskDisableNodeRepl = $true
$deskFastMode = $false
$allowedEfforts = @("none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra")

if (-not [string]::IsNullOrWhiteSpace($SettingsPath) -and (Test-Path -LiteralPath $SettingsPath -PathType Leaf)) {
    try {
        $rawCfg = [System.IO.File]::ReadAllText($SettingsPath, $utf8NoBom) | ConvertFrom-Json
        if ($null -ne $rawCfg.enabled) { $deskEnabled = [bool]$rawCfg.enabled }
        if (-not [string]::IsNullOrWhiteSpace([string]$rawCfg.model)) { $deskModel = [string]$rawCfg.model }
        $configuredEffort = ([string]$rawCfg.reasoningEffort).Trim()
        if ($configuredEffort -cin $allowedEfforts) { $deskEffort = $configuredEffort }
        if (($rawCfg.timeoutSec -is [int] -or $rawCfg.timeoutSec -is [long] -or $rawCfg.timeoutSec -is [double]) -and
            $rawCfg.timeoutSec -ge 30 -and $rawCfg.timeoutSec -le 1800 -and $rawCfg.timeoutSec -eq [Math]::Truncate($rawCfg.timeoutSec)) {
            $deskTimeout = $rawCfg.timeoutSec
        }
        if (($rawCfg.maxTotalTimeoutSec -is [int] -or $rawCfg.maxTotalTimeoutSec -is [long] -or $rawCfg.maxTotalTimeoutSec -is [double]) -and
            $rawCfg.maxTotalTimeoutSec -ge 60 -and $rawCfg.maxTotalTimeoutSec -le 7200 -and $rawCfg.maxTotalTimeoutSec -eq [Math]::Truncate($rawCfg.maxTotalTimeoutSec)) {
            $deskTotalTimeout = $rawCfg.maxTotalTimeoutSec
        }
        if ($null -ne $rawCfg.disableNodeRepl) { $deskDisableNodeRepl = [bool]$rawCfg.disableNodeRepl }
        if ($rawCfg.fastMode -is [bool]) { $deskFastMode = $rawCfg.fastMode }
    } catch {
        Write-Warning "读取子代理控制台配置失败，使用默认参数。"
    }
}

if (-not $deskEnabled) {
    [Console]::Error.WriteLine("Codex 子代理已在子代理控制台中关闭（enabled=false）。请重新开启后再调用。")
    exit 42
}

$effectiveModel = if ([string]::IsNullOrWhiteSpace($Model)) { $deskModel } else { $Model }
$effectiveEffort = if ([string]::IsNullOrWhiteSpace($ReasoningEffort)) { $deskEffort } else { $ReasoningEffort }
$effectiveTimeout = if ($TimeoutSec -gt 0) { $TimeoutSec } else { $deskTimeout }
$effectiveTotalTimeout = if ($MaxTotalTimeoutSec -gt 0) { $MaxTotalTimeoutSec } else { $deskTotalTimeout }
$effectiveTotalTimeout = [Math]::Max($effectiveTotalTimeout, $effectiveTimeout)
$effectiveDisableNodeRepl = if ($EnableNodeRepl) { $false } else { $deskDisableNodeRepl }
$effectiveFastMode = if ($StandardSpeed) { $false } elseif ($FastMode) { $true } else { $deskFastMode }

# Resolve Codex from an explicit override, environment, PATH, MSIX, or npm.
$codexExe = $null
foreach ($candidate in @($CodexPath, $env:CODEX_BIN)) {
    if (-not [string]::IsNullOrWhiteSpace($candidate) -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
        $codexExe = (Resolve-Path -LiteralPath $candidate).ProviderPath
        break
    }
}

if (-not $codexExe) {
    $cmd = Get-Command codex -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { $codexExe = $cmd.Source }
}

if (-not $codexExe -and $IsMacOS) {
    foreach ($root in @((Join-Path $HOME 'Applications'), '/Applications')) {
        foreach ($relative in @('ChatGPT.app/Contents/Resources/codex-cli/bin/codex', 'Codex.app/Contents/Resources/codex')) {
            $cmd = Get-Command (Join-Path $root $relative) -CommandType Application -ErrorAction SilentlyContinue
            if ($cmd) { $codexExe = $cmd.Source; break }
        }
        if ($codexExe) { break }
    }
}
if (-not $codexExe -and -not $IsMacOS) {
    try {
        $pkg = Get-AppxPackage -Name "OpenAI.Codex" -ErrorAction SilentlyContinue |
            Sort-Object Version -Descending |
            Select-Object -First 1
        if ($pkg -and $pkg.InstallLocation) {
            $candidate = Join-Path $pkg.InstallLocation "app\resources\codex.exe"
            if (Test-Path -LiteralPath $candidate -PathType Leaf) {
                $codexExe = $candidate
            }
        }
    } catch {}
}

if (-not $codexExe -and $env:APPDATA) {
    $candidate = Join-Path (Join-Path $env:APPDATA "npm") "codex.cmd"
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        $codexExe = $candidate
    }
}

if (-not $codexExe) {
    [Console]::Error.WriteLine("未找到 Codex CLI。请通过 -CodexPath 或 CODEX_BIN 指定路径，或安装 Codex CLI。")
    exit 127
}

if ([string]::IsNullOrWhiteSpace($PromptFile) -and [string]::IsNullOrWhiteSpace($Prompt)) {
    Write-Error "必须提供 -PromptFile 或 -Prompt 参数之一。"
    exit 2
}

if (-not [string]::IsNullOrWhiteSpace($PromptFile) -and -not [string]::IsNullOrWhiteSpace($Prompt)) {
    Write-Error "请只提供 -PromptFile 或 -Prompt 其中一个，不要同时传入。"
    exit 2
}

if ($ResumeLast -and -not [string]::IsNullOrWhiteSpace($SessionId)) {
    Write-Error "请只提供 -ResumeLast 或 -SessionId 其中一个。"
    exit 2
}

$resolvedWorkDir = [System.IO.Path]::GetFullPath($WorkDir)
if (-not (Test-Path -LiteralPath $resolvedWorkDir -PathType Container)) {
    Write-Error "工作目录不存在: $resolvedWorkDir"
    exit 2
}

$promptText = $Prompt
if (-not [string]::IsNullOrWhiteSpace($PromptFile)) {
    $resolvedPromptFile = [System.IO.Path]::GetFullPath($PromptFile)
    if (-not (Test-Path -LiteralPath $resolvedPromptFile -PathType Leaf)) {
        Write-Error "Prompt 文件不存在: $resolvedPromptFile"
        exit 2
    }
    $promptText = [System.IO.File]::ReadAllText($resolvedPromptFile, $utf8NoBom)
}

$resolvedOutputFile = $null
if (-not [string]::IsNullOrWhiteSpace($OutputFile)) {
    $resolvedOutputFile = [System.IO.Path]::GetFullPath($OutputFile)
    $outParent = Split-Path -Parent $resolvedOutputFile
    if ($outParent -and -not (Test-Path -LiteralPath $outParent)) {
        New-Item -ItemType Directory -Path $outParent -Force | Out-Null
    }
}

# Auto-detect whether WorkDir is inside a git repo
$inGitRepo = $false
$probeDir = $resolvedWorkDir
while ($probeDir) {
    if (Test-Path -LiteralPath (Join-Path $probeDir ".git")) {
        $inGitRepo = $true
        break
    }
    $parentDir = Split-Path -Parent $probeDir
    if (-not $parentDir -or $parentDir -eq $probeDir) { break }
    $probeDir = $parentDir
}

$codexArgs = @("exec")
if ($ResumeLast -or -not [string]::IsNullOrWhiteSpace($SessionId)) {
    $codexArgs += "resume"
    if ($ResumeLast) {
        $codexArgs += "--last"
    } else {
        $codexArgs += $SessionId
    }
    if (-not [string]::IsNullOrWhiteSpace($effectiveEffort)) {
        $codexArgs += @("-c", "model_reasoning_effort=`"$effectiveEffort`"")
    }
    if ($effectiveDisableNodeRepl) {
        $codexArgs += @("-c", "mcp_servers.node_repl.enabled=false")
    }
    if (-not $IsMacOS) { $codexArgs += @("-c", 'windows.sandbox="unelevated"') }
    if ($SkipGitRepoCheck -or -not $inGitRepo) {
        $codexArgs += "--skip-git-repo-check"
    }
    if ($Json) {
        $codexArgs += "--json"
    }
    if ($resolvedOutputFile) {
        $codexArgs += @("-o", $resolvedOutputFile)
    }
} else {
    $codexArgs += @(
        "-m", $effectiveModel,
        "-s", $Mode,
        "-C", $resolvedWorkDir
    )
    if (-not [string]::IsNullOrWhiteSpace($effectiveEffort)) {
        $codexArgs += @("-c", "model_reasoning_effort=`"$effectiveEffort`"")
    }
    if ($effectiveDisableNodeRepl) {
        $codexArgs += @("-c", "mcp_servers.node_repl.enabled=false")
    }
    if (-not $IsMacOS) { $codexArgs += @("-c", 'windows.sandbox="unelevated"') }
    if ($SkipGitRepoCheck -or -not $inGitRepo) {
        $codexArgs += "--skip-git-repo-check"
    }
    if ($Json) {
        $codexArgs += "--json"
    }
    if ($resolvedOutputFile) {
        $codexArgs += @("-o", $resolvedOutputFile)
    }
}

$serviceTier = if ($effectiveFastMode) { 'service_tier="priority"' } else { 'service_tier="default"' }
$codexArgs += @("-c", $serviceTier, "-")

function Format-WinArg([string]$arg) {
    $escaped = $arg -replace '(\\*)"', '$1$1\"'
    $escaped = $escaped -replace '(\\+)$', '$1$1'
    return "`"$escaped`""
}

$psi = [System.Diagnostics.ProcessStartInfo]::new()
$argumentLine = ($codexArgs | ForEach-Object { Format-WinArg $_ }) -join " "
if ([System.IO.Path]::GetExtension($codexExe) -in @(".cmd", ".bat")) {
    # CMD does not treat backslashes as quote escapes. Keep user-supplied values
    # inside quoted arguments and expand the command line once with /v:off.
    foreach ($value in @($effectiveModel, $SessionId)) {
        if ($value -match '["\x00-\x1f]') {
            throw "使用 Codex 批处理启动器时，模型和会话 ID 不能包含引号或控制字符。"
        }
    }
    $psi.FileName = $env:ComSpec
    $psi.EnvironmentVariables["CODEX_SOL_COMMAND"] = $codexExe
    $psi.EnvironmentVariables["CODEX_SOL_ARGUMENTS"] = $argumentLine
    $psi.Arguments = '/d /v:off /s /c ""%CODEX_SOL_COMMAND%" %CODEX_SOL_ARGUMENTS%"'
} else {
    $psi.FileName = $codexExe
    if ($IsMacOS) { foreach ($arg in $codexArgs) { $psi.ArgumentList.Add($arg) } }
    else { $psi.Arguments = $argumentLine }
}
$psi.WorkingDirectory = $resolvedWorkDir
$psi.UseShellExecute = $false
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.StandardOutputEncoding = $utf8NoBom
$psi.StandardErrorEncoding = $utf8NoBom
$psi.CreateNoWindow = $true

# Inherit Windows system proxy for Rust reqwest when explicit proxy env vars are absent
if (-not $IsMacOS -and [string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["HTTPS_PROXY"]) -and
    [string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["https_proxy"]) -and
    [string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["HTTP_PROXY"]) -and
    [string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["http_proxy"]) -and
    [string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["ALL_PROXY"]) -and
    [string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["all_proxy"])) {
    try {
        $inet = Get-ItemProperty -LiteralPath "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings" -ErrorAction SilentlyContinue
        if ($inet -and $inet.ProxyEnable -eq 1 -and -not [string]::IsNullOrWhiteSpace([string]$inet.ProxyServer)) {
            $rawProxy = ([string]$inet.ProxyServer).Trim()
            $httpProxy = $null
            $httpsProxy = $null
            if ($rawProxy.Contains("=")) {
                foreach ($seg in $rawProxy.Split(";")) {
                    $idx = $seg.IndexOf("=")
                    if ($idx -le 0) { continue }
                    $proto = $seg.Substring(0, $idx).Trim().ToLowerInvariant()
                    $addr = $seg.Substring($idx + 1).Trim()
                    if (-not $addr) { continue }
                    if ($proto -eq "http") { $httpProxy = if ($addr -match '^[a-zA-Z]+://') { $addr } else { "http://$addr" } }
                    elseif ($proto -eq "https") { $httpsProxy = if ($addr -match '^[a-zA-Z]+://') { $addr } else { "http://$addr" } }
                    elseif (($proto -eq "socks" -or $proto -eq "socks5") -and -not $httpsProxy) { $httpsProxy = if ($addr -match '^[a-zA-Z]+://') { $addr } else { "socks5://$addr" } }
                }
            } else {
                $unified = if ($rawProxy -match '^[a-zA-Z]+://') { $rawProxy } else { "http://$rawProxy" }
                $httpProxy = $unified
                $httpsProxy = $unified
            }
            if (-not $httpsProxy) { $httpsProxy = $httpProxy }
            if (-not $httpProxy) { $httpProxy = $httpsProxy }
            if ($httpProxy) {
                $psi.EnvironmentVariables["HTTP_PROXY"] = $httpProxy
                $psi.EnvironmentVariables["http_proxy"] = $httpProxy
            }
            if ($httpsProxy) {
                $psi.EnvironmentVariables["HTTPS_PROXY"] = $httpsProxy
                $psi.EnvironmentVariables["https_proxy"] = $httpsProxy
            }
            if ([string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["NO_PROXY"])) {
                $psi.EnvironmentVariables["NO_PROXY"] = "localhost,127.0.0.1,::1"
                $psi.EnvironmentVariables["no_proxy"] = "localhost,127.0.0.1,::1"
            }
        }
    } catch {}
}

$proc = [System.Diagnostics.Process]::new()
$proc.StartInfo = $psi

$started = $false
$timedOut = $false
try {
    $started = $proc.Start()
    if (-not $started) { throw "无法启动 Codex CLI。" }
    $totalSw = [System.Diagnostics.Stopwatch]::StartNew()
    $idleSw = [System.Diagnostics.Stopwatch]::StartNew()
    $stdout = $proc.StandardOutput
    $stderr = $proc.StandardError
    $outBuffer = New-Object char[] 4096
    $errBuffer = New-Object char[] 4096
    $outRead = $stdout.ReadAsync($outBuffer, 0, $outBuffer.Length)
    $errRead = $stderr.ReadAsync($errBuffer, 0, $errBuffer.Length)
    $stdin = $proc.StandardInput.BaseStream
    $promptBytes = $utf8NoBom.GetBytes($promptText)
    $write = $stdin.WriteAsync($promptBytes, 0, $promptBytes.Length)
    $inputClosed = $false

    while ($true) {
        if ($null -ne $outRead -and $outRead.IsCompleted) {
            $n = $outRead.GetAwaiter().GetResult()
            if ($n -gt 0) {
                $chunk = [string]::new($outBuffer, 0, $n)
                [Console]::Out.Write($chunk)
                $idleSw.Restart()
                $outRead = $stdout.ReadAsync($outBuffer, 0, $outBuffer.Length)
            } else {
                $outRead = $null
            }
        }
        if ($null -ne $errRead -and $errRead.IsCompleted) {
            $n = $errRead.GetAwaiter().GetResult()
            if ($n -gt 0) {
                [Console]::Error.Write([string]::new($errBuffer, 0, $n))
                $idleSw.Restart()
                $errRead = $stderr.ReadAsync($errBuffer, 0, $errBuffer.Length)
            } else {
                $errRead = $null
            }
        }
        if (-not $inputClosed -and $write.IsCompleted) {
            $stdin.Close()
            $inputClosed = $true
        }

        if ($idleSw.Elapsed.TotalSeconds -ge $effectiveTimeout) {
            $timedOut = $true
            $elapsed = '{0:F1}' -f $totalSw.Elapsed.TotalSeconds
            [Console]::Error.WriteLine("Codex 触发无输出静默超时（阈值 $($effectiveTimeout)s，已运行 $($elapsed)s），正在终止进程树。")
            exit 124
        }
        if ($totalSw.Elapsed.TotalSeconds -ge $effectiveTotalTimeout) {
            $timedOut = $true
            [Console]::Error.WriteLine("Codex 触发总时长兜底超时（上限 $($effectiveTotalTimeout)s），正在终止进程树。")
            exit 124
        }
        if ($proc.HasExited -and $null -eq $outRead -and $null -eq $errRead -and $inputClosed) {
            break
        }
        if (-not (($null -ne $outRead -and $outRead.IsCompleted) -or
                ($null -ne $errRead -and $errRead.IsCompleted) -or
                (-not $inputClosed -and $write.IsCompleted))) {
            Start-Sleep -Milliseconds 50
        }
    }

    $exitCode = $proc.ExitCode
    if ($exitCode -eq 0) { [void]$write.GetAwaiter().GetResult() }
    exit $exitCode
} finally {
    if ($started -and ($timedOut -or -not $proc.HasExited)) {
        try {
            if ($IsMacOS) { $proc.Kill($true) }
            else { & taskkill.exe /T /F /PID $proc.Id 2>&1 | Out-Null }
        } catch {}
        try { if (-not $proc.HasExited) { $proc.Kill() } } catch {}
    }
    $proc.Dispose()
}
