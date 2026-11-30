<#
.SYNOPSIS
  Optional helper: a project-local PostgreSQL cluster for development on Windows (no Docker).

.DESCRIPTION
  Creates/starts/stops a dedicated PostgreSQL cluster under .local/pgdata (git-ignored) on
  port 5433, so it never touches another PostgreSQL installation on the machine.
  Requires PostgreSQL server binaries (initdb, pg_ctl, psql) — e.g. the EDB installer or
  `scoop install postgresql`. Set $env:PG_BIN to their folder if they are not on PATH.

  init   - create the cluster with a random password, create find_dev + find_test,
           and write DATABASE_URL / TEST_DATABASE_URL into .env (only if .env has none).
  start  - start the cluster
  stop   - stop the cluster
  status - show status

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/local-db.ps1 init
#>
param([ValidateSet("init", "start", "stop", "status")][string]$Command = "status")

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Data = Join-Path $Root ".local\pgdata"
$Log = Join-Path $Root ".local\postgres.log"
$Port = 5433

function Find-PgBin([string]$exe) {
  if ($env:PG_BIN) { return Join-Path $env:PG_BIN "$exe.exe" }
  $cmd = Get-Command $exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidate = Get-ChildItem "C:\Program Files\PostgreSQL\*\bin\$exe.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
  if ($candidate) { return $candidate.FullName }
  throw "$exe not found. Install PostgreSQL server binaries or set `$env:PG_BIN."
}

$PgCtl = Find-PgBin "pg_ctl"

switch ($Command) {
  "init" {
    if (Test-Path $Data) { throw "Cluster already exists at $Data" }
    New-Item -ItemType Directory -Force (Join-Path $Root ".local") | Out-Null
    $bytes = New-Object byte[] 18; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $Password = -join ($bytes | ForEach-Object { $_.ToString("x2") })
    $PwFile = Join-Path $Root ".local\pwfile"
    [IO.File]::WriteAllText($PwFile, $Password)
    try {
      & (Find-PgBin "initdb") -D $Data -U find --auth=scram-sha-256 "--pwfile=$PwFile" -E UTF8 --no-locale | Out-Null
    } finally { Remove-Item $PwFile -Force }
    $conf = Join-Path $Data "postgresql.conf"
    (Get-Content $conf) -replace "^#port = 5432", "port = $Port" -replace "^#listen_addresses = .*", "listen_addresses = 'localhost'" | Set-Content -Encoding utf8 $conf
    & $PgCtl -D $Data -l $Log start | Out-Null
    $env:PGPASSWORD = $Password
    & (Find-PgBin "psql") -h localhost -p $Port -U find -d postgres -c "CREATE DATABASE find_dev" -c "CREATE DATABASE find_test" | Out-Null
    Remove-Item Env:PGPASSWORD
    $EnvFile = Join-Path $Root ".env"
    if (-not (Test-Path $EnvFile)) { Copy-Item (Join-Path $Root ".env.example") $EnvFile }
    $content = Get-Content $EnvFile -Raw
    $content = $content -replace '(?m)^DATABASE_URL=.*$', "DATABASE_URL=`"postgresql://find:$Password@localhost:$Port/find_dev?schema=public`""
    $content = $content -replace '(?m)^TEST_DATABASE_URL=.*$', "TEST_DATABASE_URL=`"postgresql://find:$Password@localhost:$Port/find_test?schema=public`""
    [IO.File]::WriteAllText($EnvFile, $content)
    Write-Output "Cluster created on port $Port; DATABASE_URL and TEST_DATABASE_URL written to .env (password not printed)."
  }
  "start" { & $PgCtl -D $Data -l $Log start }
  "stop" { & $PgCtl -D $Data stop }
  "status" { & $PgCtl -D $Data status }
}
