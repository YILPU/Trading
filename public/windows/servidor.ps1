# Outliners Charts - servidor local de la app de Windows (usa PowerShell de Windows, no instala nada).
#
# Sirve la app en http://localhost:5173/Trading/ (la misma ruta que GitHub Pages) y la mantiene
# al dia: cuando la app pregunta en /Trading/api/actualizar, revisa en segundo plano si GitHub
# Pages tiene una version nueva, descarga solo los archivos que cambiaron a "app.new" y, ya
# completa y verificada, la cambia por "app". La app muestra entonces el aviso para recargar.
# Este archivo viaja dentro de la app (windows/servidor.ps1), asi que tambien se actualiza solo.
#
# Tambien hace de paso a los datos publicos de BingX (el navegador no puede leerlos desde la pagina).
param(
    [int]$Port = 5173,
    [string]$Root = ''
)
$ErrorActionPreference = 'Stop'
if (-not $Root) { $Root = Join-Path $PSScriptRoot 'app' }
$Root = [IO.Path]::GetFullPath($Root).TrimEnd('\')
$Remote = 'https://yilpu.github.io/Trading/'
$Base = '/Trading'
$prefix = "http://localhost:$Port/"
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)
try {
    $listener.Start()
} catch {
    Write-Host "No se pudo abrir el puerto $Port. Puede que la app ya este abierta." -ForegroundColor Yellow
    exit 1
}
$host.UI.RawUI.WindowTitle = 'Outliners Charts - servidor (no cierres esta ventana)'
Write-Host ''
Write-Host "  Outliners Charts esta corriendo en $prefix" -ForegroundColor Cyan
Write-Host '  Deja esta ventana abierta (puede quedar minimizada). Para salir, cierrala.'
Write-Host ''

$mime = @{
    '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'; '.mjs' = 'text/javascript; charset=utf-8'
    '.css' = 'text/css; charset=utf-8'; '.json' = 'application/json; charset=utf-8'; '.svg' = 'image/svg+xml'
    '.png' = 'image/png'; '.ico' = 'image/x-icon'; '.woff2' = 'font/woff2'; '.woff' = 'font/woff'; '.ttf' = 'font/ttf'
    '.wasm' = 'application/wasm'; '.webmanifest' = 'application/manifest+json'; '.txt' = 'text/plain; charset=utf-8'
    '.ps1' = 'text/plain; charset=utf-8'
}

# ---------------------------------------------------------------- actualizacion automatica
$updateJob = $null
$lastCheck = [DateTime]::MinValue
$updateState = 'al dia'

$downloadNew = {
    param($root, $remote)
    $ErrorActionPreference = 'Stop'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $log = Join-Path (Split-Path $root) 'actualizacion.log'
    function Log($m) { try { Add-Content -LiteralPath $log -Value ("{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $m) -Encoding UTF8 } catch {} }
    function HashOf($path) { (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.Substring(0, 16).ToLower() }
    # Descarga con tiempo limite y reintentos (una red lenta o un corte no deja la descarga colgada).
    function Fetch($url, $dst) {
        for ($try = 1; $try -le 4; $try++) {
            try {
                $req = [System.Net.HttpWebRequest]::Create($url)
                $req.UserAgent = 'OutlinersCharts'
                $req.Timeout = 30000
                $req.ReadWriteTimeout = 30000
                $req.Proxy = [System.Net.WebRequest]::DefaultWebProxy
                $resp = $req.GetResponse()
                try {
                    $in = $resp.GetResponseStream()
                    $out = [System.IO.File]::Create($dst)
                    try { $in.CopyTo($out) } finally { $out.Close(); $in.Close() }
                } finally { $resp.Close() }
                return
            } catch {
                if ($try -eq 4) { throw }
                Start-Sleep -Seconds (2 * $try)
            }
        }
    }
    function FetchText($url) {
        $tmp = [IO.Path]::GetTempFileName()
        try { Fetch $url $tmp; return [IO.File]::ReadAllText($tmp, [Text.Encoding]::UTF8) } finally { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    }
    $t = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $listText = FetchText "${remote}files.json?t=$t"
    $list = $listText | ConvertFrom-Json
    $localBuild = ''
    try { $localBuild = (Get-Content -LiteralPath (Join-Path $root 'version.json') -Raw | ConvertFrom-Json).build } catch {}
    if (-not $list.build -or $list.build -eq $localBuild) { return 'igual' }

    $have = @{}
    try { foreach ($f in (Get-Content -LiteralPath (Join-Path $root 'files.json') -Raw | ConvertFrom-Json).files) { $have[$f.p] = $f.h } } catch {}
    # app.new se conserva entre intentos: lo que ya bajo bien no se vuelve a bajar.
    $stage = "$root.new"
    New-Item -ItemType Directory -Path $stage -Force | Out-Null
    Log "Actualizando a $($list.build) ($($list.files.Count) archivos)"
    $downloaded = 0
    foreach ($f in $list.files) {
        $rel = $f.p.Replace('/', '\')
        if ($rel.Contains('..')) { throw "Ruta no valida: $($f.p)" }
        $dst = Join-Path $stage $rel
        New-Item -ItemType Directory -Path (Split-Path $dst) -Force | Out-Null
        if ((Test-Path -LiteralPath $dst -PathType Leaf) -and (HashOf $dst) -eq $f.h) { continue }
        $src = Join-Path $root $rel
        if ($have[$f.p] -eq $f.h -and (Test-Path -LiteralPath $src -PathType Leaf)) {
            Copy-Item -LiteralPath $src -Destination $dst -Force
        } else {
            try { Fetch "$remote$($f.p)?v=$($f.h)" $dst } catch { Log "Error bajando $($f.p): $($_.Exception.Message)"; throw }
            $downloaded++
        }
        if ((HashOf $dst) -ne $f.h) { Remove-Item -LiteralPath $dst -Force; Log "Archivo incompleto: $($f.p)"; throw "Archivo incompleto: $($f.p)" }
    }
    # Archivos de la version anterior que ya no existen en la nueva.
    $keep = @{}; foreach ($f in $list.files) { $keep[$f.p.Replace('/', '\').ToLower()] = $true }
    Get-ChildItem -LiteralPath $stage -Recurse -File | ForEach-Object {
        $r = $_.FullName.Substring($stage.Length + 1).ToLower()
        if ($r -ne 'files.json' -and -not $keep[$r]) { Remove-Item -LiteralPath $_.FullName -Force }
    }
    Log "Descarga completa ($downloaded archivos nuevos)"
    [IO.File]::WriteAllText((Join-Path $stage 'files.json'), $listText, (New-Object Text.UTF8Encoding $false))
    return 'lista'
}

function Write-UpdateLog($m) {
    try { Add-Content -LiteralPath (Join-Path (Split-Path $Root) 'actualizacion.log') -Value ("{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $m) -Encoding UTF8 } catch {}
}

function Invoke-UpdateCheck {
    # Called on every /api/actualizar request: finishes a download that ended, installs it,
    # or starts a new check (at most every 10 minutes).
    if ($script:updateJob) {
        $state = $script:updateJob.State
        if ($state -eq 'Running' -or $state -eq 'NotStarted') {
            if (((Get-Date) - $script:lastCheck).TotalMinutes -lt 6) { return 'descargando' }
            # Lleva demasiado: se detiene y el siguiente intento sigue donde quedo.
            Write-UpdateLog 'La descarga tardo demasiado; se reintenta'
            Stop-Job -Job $script:updateJob -ErrorAction SilentlyContinue
            Remove-Job -Job $script:updateJob -Force -ErrorAction SilentlyContinue
            $script:updateJob = $null
            $script:lastCheck = (Get-Date).AddMinutes(-9)
            return 'error'
        }
        $result = $null
        try { $result = Receive-Job -Job $script:updateJob -ErrorAction Stop | Select-Object -Last 1 } catch { $result = 'error'; Write-UpdateLog "Fallo la actualizacion: $($_.Exception.Message)" }
        Remove-Job -Job $script:updateJob -Force -ErrorAction SilentlyContinue
        $script:updateJob = $null
        if ($state -eq 'Completed' -and $result -eq 'lista') {
            $old = "$Root.old"
            try {
                if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
                Rename-Item -LiteralPath $Root -NewName (Split-Path $old -Leaf)
                Rename-Item -LiteralPath "$Root.new" -NewName (Split-Path $Root -Leaf)
                Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue
                $script:updateState = 'actualizada'
                Write-UpdateLog 'Version nueva instalada'
                Write-Host "  App actualizada $(Get-Date -Format 'HH:mm')." -ForegroundColor Green
            } catch {
                if (-not (Test-Path -LiteralPath $Root) -and (Test-Path -LiteralPath $old)) { Rename-Item -LiteralPath $old -NewName (Split-Path $Root -Leaf) }
                $script:updateState = 'error'
                Write-UpdateLog "No se pudo cambiar la carpeta app: $($_.Exception.Message)"
                $script:lastCheck = (Get-Date).AddMinutes(-8)
            }
            return $script:updateState
        }
        $script:updateState = if ($result -eq 'igual') { 'al dia' } else { 'error' }
        if ($script:updateState -eq 'error') { $script:lastCheck = (Get-Date).AddMinutes(-8) }   # reintenta en ~2 min
        return $script:updateState
    }
    if (((Get-Date) - $script:lastCheck).TotalMinutes -ge 10) {
        $script:lastCheck = Get-Date
        $script:updateJob = Start-Job -ScriptBlock $downloadNew -ArgumentList $Root, $Remote
        return 'descargando'
    }
    return $script:updateState
}

function Send-Bytes($res, [byte[]]$bytes, [string]$type, [string]$cache) {
    $res.ContentType = $type
    if ($cache) { $res.Headers.Add('Cache-Control', $cache) }
    $res.ContentLength64 = $bytes.Length
    $res.OutputStream.Write($bytes, 0, $bytes.Length)
}

# ---------------------------------------------------------------- servidor
while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    $res = $ctx.Response
    try {
        $rawPath = $ctx.Request.Url.AbsolutePath
        if ($rawPath -eq '/' -or $rawPath -eq $Base) {
            $res.StatusCode = 302
            $res.RedirectLocation = "$Base/"
            continue
        }
        if ($rawPath.StartsWith("$Base/")) { $rawPath = $rawPath.Substring($Base.Length) }

        if ($rawPath -eq '/api/actualizar') {
            $estado = Invoke-UpdateCheck
            Send-Bytes $res ([Text.Encoding]::UTF8.GetBytes('{"estado":"' + $estado + '"}')) 'application/json; charset=utf-8' 'no-store'
            continue
        }

        if ($rawPath.StartsWith('/api/bingx/openApi/swap/') -and $ctx.Request.HttpMethod -eq 'GET') {
            $target = 'https://open-api.bingx.com' + $rawPath.Substring(10) + $ctx.Request.Url.Query
            $wc = New-Object System.Net.WebClient
            $wc.Headers.Add('User-Agent', 'OutlinersCharts')
            try {
                $bytes = $wc.DownloadData($target)
                $res.StatusCode = 200
            } catch [System.Net.WebException] {
                $code = 502
                if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
                $res.StatusCode = $code
                $bytes = [Text.Encoding]::UTF8.GetBytes('{"code":' + $code + ',"msg":"BingX no respondio"}')
            }
            Send-Bytes $res $bytes 'application/json; charset=utf-8' 'no-store'
            continue
        }

        $path = [Uri]::UnescapeDataString($rawPath)
        if ($path -eq '/') { $path = '/index.html' }
        $file = [IO.Path]::GetFullPath((Join-Path $Root $path.TrimStart('/')))
        if (-not $file.StartsWith($Root, [StringComparison]::OrdinalIgnoreCase)) {
            $res.StatusCode = 403
        } elseif (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            $res.StatusCode = 404
        } else {
            $ext = [IO.Path]::GetExtension($file).ToLower()
            $type = $mime[$ext]
            if (-not $type) { $type = 'application/octet-stream' }
            $cache = if ($ext -eq '.html' -or $ext -eq '.json' -or $ext -eq '.webmanifest') { 'no-cache' } else { 'public, max-age=31536000, immutable' }
            Send-Bytes $res ([IO.File]::ReadAllBytes($file)) $type $cache
        }
    } catch {
        try { $res.StatusCode = 500 } catch {}
    } finally {
        try { $res.Close() } catch {}
    }
}
