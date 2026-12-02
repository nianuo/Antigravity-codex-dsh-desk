[CmdletBinding(DefaultParameterSetName = "Inline")]
param(
    [Parameter(Mandatory = $true, ParameterSetName = "File")]
    [string]$PromptFile,
    [Parameter(Mandatory = $true, ParameterSetName = "Inline")]
    [string]$Prompt,
    [string]$WorkDir = (Get-Location).Path,
    [ValidateSet("read-only", "workspace-write")]
    [string]$Mode,
    [ValidateNotNullOrEmpty()]
    [string]$Provider,
    [ValidateNotNullOrEmpty()]
    [string]$Model,
    [ValidateSet("off", "minimal", "low", "medium", "high", "xhigh", "max")]
    [string]$ReasoningEffort,
    [ValidateRange(1, 2147483647)]
    [int]$TimeoutSec,
    [string]$SessionId,
    [switch]$Json,
    [string]$OutputFile,
    [string]$SettingsPath = "",
    [string]$DshPath,
    [ValidateRange(0, 2147483647)]
    [int]$MaxTotalTimeoutSec = 0,
    [ValidateRange(-1, 2147483647)]
    [int]$MaxThinkingSec = -1
)

$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($SettingsPath)) {
    $SettingsPath = Join-Path (Split-Path -Parent $PSScriptRoot) "data\settings.json"
}
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = $utf8NoBom
try { [Console]::OutputEncoding = $utf8NoBom } catch {}

$desk = $null
if ($SettingsPath -and (Test-Path -LiteralPath $SettingsPath -PathType Leaf)) {
    try {
        $desk = (Get-Content -LiteralPath $SettingsPath -Raw -Encoding UTF8 | ConvertFrom-Json).dsh
    } catch {
        Write-Warning "读取子代理控制台配置失败，使用默认参数。"
    }
}
if ($desk.enabled -is [bool] -and -not $desk.enabled) {
    [Console]::Error.WriteLine("DSH（DeepSeek / Qwen）子代理已在子代理控制台中关闭（dsh.enabled=false）。")
    exit 42
}

$effectiveProvider = if ($PSBoundParameters.ContainsKey("Provider")) { $Provider } elseif ($desk.provider -is [string] -and $desk.provider.Trim()) { $desk.provider } else { "deepseek-official" }
$effectiveModel = if ($PSBoundParameters.ContainsKey("Model")) { $Model } elseif ($desk.model -is [string] -and $desk.model.Trim()) { $desk.model } else { "deepseek-flash" }
$effectiveMode = if ($Mode) { $Mode.ToLowerInvariant() } elseif ($desk.mode -cin @("read-only", "workspace-write")) { $desk.mode } else { "workspace-write" }
$effectiveTimeout = 240
if ($TimeoutSec) {
    $effectiveTimeout = $TimeoutSec
} elseif (($desk.timeoutSec -is [int] -or $desk.timeoutSec -is [long] -or $desk.timeoutSec -is [double]) -and
    $desk.timeoutSec -ge 30 -and $desk.timeoutSec -le 1800 -and $desk.timeoutSec -eq [Math]::Truncate($desk.timeoutSec)) {
    $effectiveTimeout = $desk.timeoutSec
}
$effectiveTotalTimeout = 1800
if ($MaxTotalTimeoutSec) {
    $effectiveTotalTimeout = $MaxTotalTimeoutSec
} elseif (($desk.maxTotalTimeoutSec -is [int] -or $desk.maxTotalTimeoutSec -is [long] -or $desk.maxTotalTimeoutSec -is [double]) -and
    $desk.maxTotalTimeoutSec -ge 60 -and $desk.maxTotalTimeoutSec -le 7200 -and $desk.maxTotalTimeoutSec -eq [Math]::Truncate($desk.maxTotalTimeoutSec)) {
    $effectiveTotalTimeout = $desk.maxTotalTimeoutSec
}
$effectiveTotalTimeout = [Math]::Max($effectiveTotalTimeout, $effectiveTimeout)
if (-not $effectiveProvider.Trim() -or -not $effectiveModel.Trim()) {
    throw "DSH 渠道和模型必须为非空字符串。"
}
$effectiveProvider = $effectiveProvider.Trim()
$effectiveModel = $effectiveModel.Trim()

$officialProviders = @("deepseek-official", "deepseek-account")
$officialEfforts = @("off", "low", "high", "max")
$isOfficial = $effectiveProvider -cin $officialProviders
$allowedEfforts = if ($isOfficial) { $officialEfforts } else { @("off", "minimal", "low", "medium", "high", "xhigh", "max") }
$emitReasoningEffort = "off"
if ($PSBoundParameters.ContainsKey("ReasoningEffort")) {
    $emitReasoningEffort = $ReasoningEffort.ToLowerInvariant()
    if ($emitReasoningEffort -cnotin $allowedEfforts) {
        throw "DeepSeek 官方渠道的推理强度仅支持 off、low、high、max，收到：$ReasoningEffort。"
    }
} elseif ($desk.reasoningEffort -is [string] -and $desk.reasoningEffort.Trim() -cin $allowedEfforts) {
    $emitReasoningEffort = $desk.reasoningEffort.Trim()
}

$effectiveMaxThinkingSec = 60
if ($MaxThinkingSec -ge 0) {
    $effectiveMaxThinkingSec = $MaxThinkingSec
} elseif (($desk.maxThinkingSec -is [int] -or $desk.maxThinkingSec -is [long] -or $desk.maxThinkingSec -is [double]) -and
    ($desk.maxThinkingSec -eq 0 -or ($desk.maxThinkingSec -ge 15 -and $desk.maxThinkingSec -le 600)) -and
    $desk.maxThinkingSec -eq [Math]::Truncate($desk.maxThinkingSec)) {
    $effectiveMaxThinkingSec = $desk.maxThinkingSec
}

function Write-DshOverlay([string]$FilePath, [string]$LlmYaml) {
    $inputJson = ConvertTo-Json -InputObject @{
        llmYaml = $LlmYaml
        provider = $effectiveProvider
        model = $effectiveModel
        reasoningEffort = $emitReasoningEffort
    } -Compress
    $base64 = [Convert]::ToBase64String($utf8NoBom.GetBytes($inputJson))
    $backendPath = Join-Path (Split-Path -Parent $PSScriptRoot) "src\backend.mjs"
    $base64 | & node --input-type=module -e '
        import fs from ''node:fs'';
        import { pathToFileURL } from ''node:url'';
        const [backendPath, overlayPath] = process.argv.slice(1);
        const { buildDshOverlayYaml } = await import(pathToFileURL(backendPath));
        const input = Buffer.from(fs.readFileSync(0, ''utf8''), ''base64'').toString(''utf8'');
        const yaml = buildDshOverlayYaml({ ...JSON.parse(input), macDesktopAccount: process.platform === ''darwin'' });
        fs.writeFileSync(overlayPath, yaml, { encoding: ''utf8'', mode: 0o600, flag: ''wx'' });
    ' -- $backendPath $FilePath
    if ($LASTEXITCODE -ne 0) { throw "生成 DSH 临时配置失败。" }
}

function Find-DshCli {
    if ($env:DSH_CLI_PATH -and (Test-Path -LiteralPath $env:DSH_CLI_PATH -PathType Leaf -ErrorAction SilentlyContinue)) {
        return $env:DSH_CLI_PATH
    }

    $command = Get-Command dsh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) { return $command.Source }

    if ($IsMacOS) {
        foreach ($root in @((Join-Path $HOME 'Applications'), '/Applications')) {
            $cmd = Get-Command (Join-Path $root 'DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh') -CommandType Application -ErrorAction SilentlyContinue
            if ($cmd) { return $cmd.Source }
        }
        return
    }

    $uninstallPaths = @(
        "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*"
        "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*"
        "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*"
    )
    $cliPath = "resources\runtime\cli\bin\dsh.cmd"
    $installs = Get-ItemProperty -Path $uninstallPaths -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -like "*DeepSeek*" }
    foreach ($install in $installs) {
        $location = [Environment]::ExpandEnvironmentVariables(([string]$install.InstallLocation).Trim().Trim('"'))
        # DisplayIcon may be a quoted path followed by an icon index.
        $icon = ([string]$install.DisplayIcon).Trim() -replace ',\s*-?\d+\s*$', ''
        $iconPath = [Environment]::ExpandEnvironmentVariables($icon.Trim().Trim('"'))
        $iconDir = if ($iconPath) {
            try { [System.IO.Path]::GetDirectoryName($iconPath) } catch { $null }
        }
        foreach ($dir in @($location, $iconDir)) {
            if (-not $dir) { continue }
            $candidate = Join-Path $dir $cliPath -ErrorAction SilentlyContinue
            if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf -ErrorAction SilentlyContinue)) {
                return $candidate
            }
        }
    }

    $defaultRoots = @(
        if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "Programs" }
        if ($env:ProgramFiles) { $env:ProgramFiles }
        if ($env:ProgramW6432 -and $env:ProgramW6432 -ne $env:ProgramFiles) { $env:ProgramW6432 }
    )
    foreach ($dir in $defaultRoots) {
        $candidate = Join-Path (Join-Path $dir "DeepSeek Harness") $cliPath
        if (Test-Path -LiteralPath $candidate -PathType Leaf -ErrorAction SilentlyContinue) {
            return $candidate
        }
    }
}

if ([string]::IsNullOrWhiteSpace($DshPath)) { $DshPath = Find-DshCli }
if (-not $DshPath -or -not (Test-Path -LiteralPath $DshPath -PathType Leaf -ErrorAction SilentlyContinue)) {
    [Console]::Error.WriteLine("未找到 DSH CLI。请通过 -DshPath 或 DSH_CLI_PATH 指定路径，或安装 DeepSeek Harness。")
    exit 127
}
$resolvedDshPath = (Resolve-Path -LiteralPath $DshPath).ProviderPath
$resolvedWorkDir = (Resolve-Path -LiteralPath $WorkDir).ProviderPath
if (-not (Test-Path -LiteralPath $resolvedWorkDir -PathType Container)) {
    throw "工作目录不存在：$resolvedWorkDir"
}
$promptText = if ($PSCmdlet.ParameterSetName -eq "File") {
    [System.IO.File]::ReadAllText((Resolve-Path -LiteralPath $PromptFile).ProviderPath, $utf8NoBom)
} else { $Prompt }
if ([string]::IsNullOrWhiteSpace($promptText)) {
    throw "任务内容不能为空。"
}

$dshHomePath = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path ([Environment]::GetFolderPath("UserProfile")) ".dsh" }
$desktopPatch = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath((Join-Path $dshHomePath "profiles\desktop\cordis.patch.yml"))

# Preserve the complete desktop item, including provider configuration and environment references.
$llmYaml = ""
if (Test-Path -LiteralPath $desktopPatch -PathType Leaf) {
    $desktopYaml = [System.IO.File]::ReadAllText($desktopPatch, $utf8NoBom)
    $topLevel = [regex]::Match($desktopYaml, '(?m)^(?<indent> *)-(?:[ \t]|\r?$)')
    if ($topLevel.Success) {
        $indent = $topLevel.Groups["indent"].Value
        $items = [regex]::Split($desktopYaml, "(?m)(?=^$indent-(?:[ \t]|\r?$))")
        foreach ($item in $items) {
            $normalized = $item -replace "(?m)^$indent", ""
            $normalized = $normalized -replace '(?ms)^ *(?:---|\.\.\.)[ \t]*(?:\r?\n|$).*', ''
            if ($normalized -match '(?m)^-[ \t]+id:[ \t]+(?:llm-pi-ai|"llm-pi-ai"|''llm-pi-ai'')[ \t]*(?:#.*)?\r?$') {
                $llmYaml = $normalized
                break
            }
        }
    }
}

function Write-Utf8File([string]$FilePath, [string]$Content) {
    $base64 = [Convert]::ToBase64String($utf8NoBom.GetBytes($Content))
    $base64 | & node -e 'const fs = require(''node:fs''); fs.writeFileSync(process.argv[1], Buffer.from(fs.readFileSync(0, ''utf8''), ''base64''));' -- $FilePath
    if ($LASTEXITCODE -ne 0) { throw "写入文件失败：$FilePath" }
}

function Format-WinArg([string]$Argument) {
    $escaped = $Argument -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1'
    return '"' + $escaped + '"'
}

$dataDir = Join-Path (Split-Path -Parent $PSScriptRoot) "data"
[void][System.IO.Directory]::CreateDirectory($dataDir)
$overlayPath = Join-Path $dataDir "tmp-dsh-patch-$([Guid]::NewGuid().ToString('N')).yml"
$resolvedOutputFile = if ($OutputFile) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputFile) }
if ($resolvedOutputFile -and $resolvedOutputFile -eq $desktopPatch) {
    throw "输出文件不能是 DSH 桌面配置文件。"
}

$psi = [System.Diagnostics.ProcessStartInfo]::new()
$flags = @()
if ($Json) { $flags += "--json" }
if ($SessionId) { $flags += @("--session-id", (Format-WinArg $SessionId)) }
$fixedArgs = ($flags + "-") -join " "
if ([System.IO.Path]::GetExtension($resolvedDshPath) -in @(".cmd", ".bat")) {
    # Use one cmd.exe expansion pass with quoted arguments and delayed expansion disabled.
    if ($SessionId -match '["\x00-\x1f]') { throw "会话 ID 不能包含引号或控制字符。" }
    $psi.FileName = $env:ComSpec
    $psi.EnvironmentVariables["AGENT_DESK_DSH_COMMAND"] = $resolvedDshPath
    $psi.EnvironmentVariables["AGENT_DESK_DSH_PATCH"] = $overlayPath
    $cmdFlags = if ($Json) { " --json" } else { "" }
    if ($SessionId) {
        $psi.EnvironmentVariables["AGENT_DESK_DSH_SESSION"] = Format-WinArg $SessionId
        $cmdFlags += ' --session-id %AGENT_DESK_DSH_SESSION%'
    }
    $psi.Arguments = '/d /v:off /s /c ""%AGENT_DESK_DSH_COMMAND%" --profile headless --patch "%AGENT_DESK_DSH_PATCH%"' + $cmdFlags + ' -"'
} else {
    $psi.FileName = $resolvedDshPath
    if ($IsMacOS) {
        foreach ($arg in @('--profile', 'headless', '--patch', $overlayPath)) { $psi.ArgumentList.Add($arg) }
        if ($Json) { $psi.ArgumentList.Add('--json') }
        if ($SessionId) { $psi.ArgumentList.Add('--session-id'); $psi.ArgumentList.Add($SessionId) }
        $psi.ArgumentList.Add('-')
    } else {
        $psi.Arguments = "--profile headless --patch $(Format-WinArg $overlayPath) $fixedArgs"
    }
}
$psi.WorkingDirectory = $resolvedWorkDir
$psi.UseShellExecute = $false
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.StandardOutputEncoding = $utf8NoBom
$psi.StandardErrorEncoding = $utf8NoBom
$psi.CreateNoWindow = $true
$psi.EnvironmentVariables["DSH_PERMISSION_MODE"] = $effectiveMode

# Silently inject credential refs (e.g. QWEN_API_KEY) from ~/.dsh/.credentials.yaml for headless profile
$credFile = Join-Path $dshHomePath ".credentials.yaml"
if (Test-Path -LiteralPath $credFile -PathType Leaf) {
    $inRefs = $false
    foreach ($line in [System.IO.File]::ReadAllLines($credFile, $utf8NoBom)) {
        if ($line -match '^refs:\s*$') { $inRefs = $true; continue }
        if ($inRefs) {
            if ($line -match '^\S') { break }
            if ($line -match '^\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+?)\s*$') {
                $k = $Matches[1]
                $v = $Matches[2].Trim()
                if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) {
                    $v = $v.Substring(1, $v.Length - 2)
                }
                if (-not [string]::IsNullOrWhiteSpace($v) -and [string]::IsNullOrWhiteSpace($psi.EnvironmentVariables[$k])) {
                    $psi.EnvironmentVariables[$k] = $v
                }
            }
        }
    }
}

$proc = [System.Diagnostics.Process]::new()
$proc.StartInfo = $psi
$started = $false
$timedOut = $false
try {
    Write-DshOverlay $overlayPath $llmYaml
    $started = $proc.Start()
    if (-not $started) { throw "无法启动 DSH CLI。" }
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
    $outText = if ($resolvedOutputFile) { [System.Text.StringBuilder]::new() }

    $thinkingActive = $false
    $thinkingSw = [System.Diagnostics.Stopwatch]::new()
    $lastThinkingActivitySw = [System.Diagnostics.Stopwatch]::new()
    $errLineCarry = ""
    $outLineCarry = ""
    $thinkingGraceSec = [Math]::Min(8.0, [Math]::Max(1.5, $effectiveMaxThinkingSec * 0.5))

    while ($true) {
        $thinkingActivityReceived = $false
        if ($null -ne $errRead -and $errRead.IsCompleted) {
            $n = $errRead.GetAwaiter().GetResult()
            if ($n -gt 0) {
                $chunk = [string]::new($errBuffer, 0, $n)
                [Console]::Error.Write($chunk)
                $idleSw.Restart()
                $errRead = $stderr.ReadAsync($errBuffer, 0, $errBuffer.Length)
                if ($effectiveMaxThinkingSec -gt 0 -and -not $Json) {
                    $lines = ($errLineCarry + $chunk) -split "\r?\n"
                    $errLineCarry = $lines[-1]
                    # Only retain unfinished lines that can start a reasoning marker.
                    if (-not ($errLineCarry.StartsWith("dsh:") -or "dsh:".StartsWith($errLineCarry))) {
                        $errLineCarry = " "
                    }
                    for ($i = 0; $i -lt $lines.Length - 1; $i++) {
                        if ($lines[$i] -cmatch '^dsh:\s*reasoning:\s*$') {
                            $thinkingActive = $true
                            $thinkingSw.Restart()
                            $lastThinkingActivitySw.Restart()
                            $thinkingActivityReceived = $true
                        }
                    }
                    if ($thinkingActive -and -not [string]::IsNullOrWhiteSpace($chunk)) {
                        $lastThinkingActivitySw.Restart()
                        $thinkingActivityReceived = $true
                    }
                }
            } else {
                $errRead = $null
            }
        }
        if ($null -ne $outRead -and $outRead.IsCompleted) {
            $n = $outRead.GetAwaiter().GetResult()
            if ($n -gt 0) {
                $chunk = [string]::new($outBuffer, 0, $n)
                [Console]::Out.Write($chunk)
                $idleSw.Restart()
                if ($null -ne $outText) { [void]$outText.Append($chunk) }
                $outRead = $stdout.ReadAsync($outBuffer, 0, $outBuffer.Length)
                if ($effectiveMaxThinkingSec -gt 0) {
                    if ($Json) {
                        $lines = ($outLineCarry + $chunk) -split "\r?\n"
                        $outLineCarry = $lines[-1]
                        for ($i = 0; $i -lt $lines.Length - 1; $i++) {
                            if ([string]::IsNullOrWhiteSpace($lines[$i])) { continue }
                            try { $event = ConvertFrom-Json -InputObject $lines[$i] -ErrorAction Stop } catch { continue }
                            if ($event.type -isnot [string]) { continue }
                            if ($event.type -ceq "thinking") {
                                if (-not $thinkingActive) {
                                    $thinkingActive = $true
                                    $thinkingSw.Restart()
                                }
                                $lastThinkingActivitySw.Restart()
                                $thinkingActivityReceived = $true
                            } else {
                                $thinkingActive = $false
                                $thinkingSw.Stop()
                            }
                        }
                    } else {
                        $thinkingActive = $false
                        $thinkingSw.Stop()
                    }
                }
            } else {
                $outRead = $null
            }
        }
        if (-not $inputClosed -and $write.IsCompleted) {
            $stdin.Close()
            $inputClosed = $true
        }

        if ($thinkingActive) {
            if ($lastThinkingActivitySw.Elapsed.TotalSeconds -gt $thinkingGraceSec) {
                $thinkingActive = $false
                $thinkingSw.Stop()
            } elseif ($thinkingActivityReceived -and $thinkingSw.Elapsed.TotalSeconds -ge $effectiveMaxThinkingSec) {
                # Confirm the overrun with fresh reasoning output before killing a quiet process.
                $timedOut = $true
                $elapsed = '{0:F1}' -f $totalSw.Elapsed.TotalSeconds
                [Console]::Error.WriteLine("DSH 触发思考超时熔断（阈值 $($effectiveMaxThinkingSec) 秒，已运行 $($elapsed) 秒），正在终止进程树。请切回 off 或拆小任务后重试。")
                exit 125
            }
        }

        if ($idleSw.Elapsed.TotalSeconds -ge $effectiveTimeout) {
            $timedOut = $true
            $elapsed = '{0:F1}' -f $totalSw.Elapsed.TotalSeconds
            [Console]::Error.WriteLine("DSH 触发无输出静默超时（阈值 $($effectiveTimeout)s，已运行 $($elapsed)s），正在终止进程树。")
            exit 124
        }
        if ($totalSw.Elapsed.TotalSeconds -ge $effectiveTotalTimeout) {
            $timedOut = $true
            [Console]::Error.WriteLine("DSH 触发总时长兜底超时（上限 $($effectiveTotalTimeout)s），正在终止进程树。")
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
    if ($resolvedOutputFile) {
        [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $resolvedOutputFile))
        Write-Utf8File $resolvedOutputFile ($outText.ToString())
    }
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
    if (Test-Path -LiteralPath $overlayPath -PathType Leaf) {
        Remove-Item -LiteralPath $overlayPath -Force
    }
}
