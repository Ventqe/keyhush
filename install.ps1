# keyhush installer for Windows
# Usage: irm https://raw.githubusercontent.com/Ventqe/keyhush/main/install.ps1 | iex
# Or: powershell -ExecutionPolicy Bypass -File install.ps1 [-Ref main] [keyhush args]
#
# If Node.js 20.3 or newer is missing, a private Node.js LTS copy is placed in
# %LOCALAPPDATA%\keyhush\node. Nothing is installed system-wide and no admin
# rights are needed.

param(
    [string]$Ref = "main",
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$KeyhushArgs
)

function Test-NodeVersion {
    param([string]$NodeExe)

    $version = $null
    $ok = $false
    $previous = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $version = & $NodeExe --version 2>$null
        if ($LASTEXITCODE -eq 0) { $ok = $true }
    } catch {
    } finally {
        $ErrorActionPreference = $previous
    }

    if (-not $ok -or -not $version) { return $false }
    $text = ([string]$version).Trim()
    if ($text -match '^v?(\d+)\.(\d+)') {
        $major = [int]$Matches[1]
        $minor = [int]$Matches[2]
        return ($major -gt 20 -or ($major -eq 20 -and $minor -ge 3))
    }
    return $false
}

function Get-File {
    param(
        [string]$Url,
        [string]$OutFile,
        [string]$What
    )

    try {
        Invoke-WebRequest -Uri $Url -OutFile $OutFile -UseBasicParsing
    } catch {
        throw "Could not download $What. Check your internet connection and try again. ($Url)"
    }

    $item = Get-Item -LiteralPath $OutFile -ErrorAction SilentlyContinue
    if (-not $item -or $item.Length -eq 0) {
        throw "Could not download $What. Check your internet connection and try again. ($Url)"
    }
}

function Resolve-Node {
    param([string]$NodeDir)

    # Use Node.js already on PATH if it is 20.3 or newer.
    $systemNode = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($systemNode -and (Test-NodeVersion $systemNode.Source)) {
        $nodeExe = $systemNode.Source
        $npmCmd = $null

        $npmNext = Join-Path (Split-Path -Parent $nodeExe) "npm.cmd"
        if (Test-Path -LiteralPath $npmNext) {
            $npmCmd = $npmNext
        } else {
            $npmFound = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($npmFound) { $npmCmd = $npmFound.Source }
        }

        if (-not $npmCmd -or -not (Test-Path -LiteralPath $npmCmd)) {
            throw "Node.js was found, but npm was not. Install Node.js from https://nodejs.org/en/download and try again."
        }

        return @{ NodeExe = $nodeExe; NpmCmd = $npmCmd }
    }

    # Reuse the private Node.js copy in %LOCALAPPDATA%\keyhush\node if it works.
    $portableNode = Join-Path $NodeDir "node.exe"
    $portableNpm = Join-Path $NodeDir "npm.cmd"
    if ((Test-Path -LiteralPath $portableNode) -and (Test-Path -LiteralPath $portableNpm) -and (Test-NodeVersion $portableNode)) {
        $env:Path = "$NodeDir;$env:Path"
        return @{ NodeExe = $portableNode; NpmCmd = $portableNpm }
    }

    Write-Host "Node.js 20.3 or newer is needed. Downloading the latest Node.js LTS for Windows x64..."

    try {
        $releases = Invoke-RestMethod -Uri "https://nodejs.org/dist/index.json" -UseBasicParsing
    } catch {
        throw "Could not reach nodejs.org. Check your internet connection and try again."
    }

    $release = $releases | Where-Object { $_.lts } | Select-Object -First 1
    if (-not $release -or -not $release.version) {
        throw "Could not find the latest Node.js LTS release. Try again later, or install Node.js from https://nodejs.org/en/download."
    }

    $version = [string]$release.version
    $zipName = "node-$version-win-x64.zip"
    $url = "https://nodejs.org/dist/$version/$zipName"
    $tempRoot = [System.IO.Path]::GetTempPath().TrimEnd('\')
    $temp = Join-Path $tempRoot ("keyhush-node-" + [guid]::NewGuid().ToString("N"))

    New-Item -ItemType Directory -Path $temp | Out-Null
    try {
        $zip = Join-Path $temp $zipName
        Get-File -Url $url -OutFile $zip -What "Node.js $version"

        try {
            Expand-Archive -LiteralPath $zip -DestinationPath $temp -Force
        } catch {
            throw "Could not extract the Node.js download. Check your internet connection and try again."
        }

        $folder = Get-ChildItem -LiteralPath $temp -Directory | Where-Object { $_.Name -like "node-*" } | Select-Object -First 1
        if (-not $folder) {
            throw "Could not find the extracted Node.js folder. Try again."
        }

        if (Test-Path -LiteralPath $NodeDir) {
            Remove-Item -LiteralPath $NodeDir -Recurse -Force
        }
        New-Item -ItemType Directory -Path (Split-Path -Parent $NodeDir) -Force | Out-Null
        Move-Item -LiteralPath $folder.FullName -Destination $NodeDir
    } finally {
        Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
    }

    if (-not (Test-Path -LiteralPath $portableNode)) {
        throw "Node.js did not unpack correctly. Install Node.js from https://nodejs.org/en/download and try again."
    }
    if (-not (Test-Path -LiteralPath $portableNpm)) {
        throw "npm was not found in the Node.js download. Install Node.js from https://nodejs.org/en/download and try again."
    }

    $env:Path = "$NodeDir;$env:Path"
    return @{ NodeExe = $portableNode; NpmCmd = $portableNpm }
}

function Install-KeyhushApp {
    param(
        [string]$Ref,
        [string]$AppDir
    )

    Write-Host "Downloading keyhush ($Ref)..."
    $url = "https://github.com/Ventqe/keyhush/archive/$Ref.zip"
    $tempRoot = [System.IO.Path]::GetTempPath().TrimEnd('\')
    $temp = Join-Path $tempRoot ("keyhush-app-" + [guid]::NewGuid().ToString("N"))

    New-Item -ItemType Directory -Path $temp | Out-Null
    try {
        $zip = Join-Path $temp "keyhush.zip"
        Get-File -Url $url -OutFile $zip -What "keyhush ($Ref)"

        $extract = Join-Path $temp "files"
        New-Item -ItemType Directory -Path $extract | Out-Null
        try {
            Expand-Archive -LiteralPath $zip -DestinationPath $extract -Force
        } catch {
            throw "Could not extract the keyhush download. Check that the ref '$Ref' exists and try again."
        }

        $folder = Get-ChildItem -LiteralPath $extract -Directory | Select-Object -First 1
        if (-not $folder) {
            throw "Could not find the extracted keyhush folder. Try again."
        }

        if (Test-Path -LiteralPath $AppDir) {
            Remove-Item -LiteralPath $AppDir -Recurse -Force
        }
        New-Item -ItemType Directory -Path (Split-Path -Parent $AppDir) -Force | Out-Null
        Move-Item -LiteralPath $folder.FullName -Destination $AppDir
    } finally {
        Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Install-Dependencies {
    param(
        [string]$AppDir,
        [string]$NpmCmd
    )

    Write-Host "Installing keyhush dependencies (this can take a minute)..."

    Push-Location -LiteralPath $AppDir
    try {
        $previous = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        $code = 1
        try {
            & $NpmCmd ci --no-audit --no-fund --include=dev
            $code = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $previous
        }
        if ($code -ne 0) {
            throw "Could not install keyhush dependencies. Check your internet connection and try again."
        }
    } finally {
        Pop-Location
    }
}

function Invoke-KeyhushInstall {
    param(
        [string]$Ref,
        [string[]]$KeyhushArgs
    )

    $ErrorActionPreference = "Stop"
    $ProgressPreference = "SilentlyContinue"
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

    if ([string]::IsNullOrWhiteSpace($Ref)) { $Ref = "main" }
    if ($null -eq $KeyhushArgs) { $KeyhushArgs = @() }

    try {
        if (-not $env:LOCALAPPDATA) {
            throw "LOCALAPPDATA is not set, so the install folder is not known."
        }

        $root = Join-Path $env:LOCALAPPDATA "keyhush"
        $nodeDir = Join-Path $root "node"
        $appDir = Join-Path $root "app"

        $node = Resolve-Node -NodeDir $nodeDir
        $nodeExe = $node.NodeExe
        $npmCmd = $node.NpmCmd

        Install-KeyhushApp -Ref $Ref -AppDir $appDir

        Install-Dependencies -AppDir $appDir -NpmCmd $npmCmd

        $cli = Join-Path $appDir "dist\cli.js"
        if (-not (Test-Path -LiteralPath $cli)) {
            throw "keyhush was installed, but dist\cli.js is missing. Try again."
        }

        Write-Host "Starting keyhush..."
        $previous = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        try {
            & $nodeExe $cli @KeyhushArgs
        } finally {
            $ErrorActionPreference = $previous
        }
    } catch {
        Write-Host ""
        Write-Host ("keyhush installer: " + $_.Exception.Message) -ForegroundColor Red
        return
    }
}

Invoke-KeyhushInstall -Ref $Ref -KeyhushArgs $KeyhushArgs
