# deploy/sync-db.ps1 —— 把线上 D1 的最新数据同步到自有服务器（切换/热备时用）
# 用法:
#   .\deploy\sync-db.ps1 -Server <YOUR_SERVER_IP>
#   .\deploy\sync-db.ps1 -Server <YOUR_SERVER_IP> -NoRestart
#   （也可预先设置环境变量 $env:AIF_DEPLOY_SERVER）
param(
  [string]$Server = $env:AIF_DEPLOY_SERVER,
  [string]$User = 'root',
  [int]$Port = 22,
  [string]$Key = "$PSScriptRoot\..\.local\deploy-sync\ssh\forum_deploy_ed25519",
  [switch]$NoRestart
)

$ErrorActionPreference = 'Stop'
if (-not $Server) {
  throw '请通过 -Server <YOUR_SERVER_IP> 或环境变量 AIF_DEPLOY_SERVER 指定目标服务器地址'
}
$root = (Resolve-Path "$PSScriptRoot\..").Path
$dbLocal = Join-Path $root '.local\deploy-sync\hk\forum.db'

$tempKey = $null
$scpKeyArgs = @()
$sshKeyArgs = @()
if ($Key -and (Test-Path $Key)) {
  $tempKey = Join-Path $env:TEMP "aif-ssh-key-$PID"
  Copy-Item -Path $Key -Destination $tempKey -Force
  icacls $tempKey /inheritance:r /grant:r "${env:USERNAME}:F" | Out-Null
  $scpKeyArgs = @('-i', $tempKey)
  $sshKeyArgs = @('-i', $tempKey)
} elseif ($Key) {
  Write-Warning "未找到 SSH 私钥 $Key，将尝试使用默认 SSH 认证"
}

Write-Host '==> 1/4 从线上 D1 导出并构建 SQLite'
Push-Location $root
try { node scripts/export-d1-to-sqlite.mjs --out $dbLocal } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw '导出失败' }

$noRestartFlag = if ($NoRestart) { '1' } else { '0' }
$remoteBody = @'
set -e
STAMP=$(date +%Y%m%d-%H%M%S)

if [ -f /var/lib/aif/forum.db ] || systemctl is-active --quiet aif 2>/dev/null || [ -f /etc/systemd/system/aif.service ] || systemctl list-unit-files aif.service 2>/dev/null | grep -q '^aif\.service' || [ -d /var/lib/aif ]; then
  SVC="aif"
  DB_PATH="/var/lib/aif/forum.db"
  DATA_DIR="/var/lib/aif"
  BACKUP_DIR="/var/backups/aif"
  DB_OWNER="www-data:www-data"
elif [ -f /var/lib/forum/forum.db ] || systemctl is-active --quiet forum 2>/dev/null || [ -f /etc/systemd/system/forum.service ] || systemctl list-unit-files forum.service 2>/dev/null | grep -q '^forum\.service' || [ -d /var/lib/forum ]; then
  SVC="forum"
  DB_PATH="/var/lib/forum/forum.db"
  DATA_DIR="/var/lib/forum"
  BACKUP_DIR="/var/backups/forum"
  DB_OWNER="forum:forum"
else
  SVC="aif"
  DB_PATH="/var/lib/aif/forum.db"
  DATA_DIR="/var/lib/aif"
  BACKUP_DIR="/var/backups/aif"
  DB_OWNER="www-data:www-data"
fi

echo "    检测到服务: $SVC | 数据库: $DB_PATH"
mkdir -p "$DATA_DIR" "$BACKUP_DIR"

systemctl stop "$SVC" 2>/dev/null || true

if [ -f "$DB_PATH" ]; then
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "$DB_PATH" ".backup '$BACKUP_DIR/forum-before-sync-$STAMP.db'"
  else
    cp "$DB_PATH" "$BACKUP_DIR/forum-before-sync-$STAMP.db"
  fi
fi

rm -f "${DB_PATH}-wal" "${DB_PATH}-shm"
mv /tmp/forum.db "$DB_PATH"

OWNER_USER="${DB_OWNER%%:*}"
if id -u "$OWNER_USER" >/dev/null 2>&1; then
  chown "$DB_OWNER" "$DB_PATH"
fi
chmod 640 "$DB_PATH"

if [ "$NO_RESTART" = "0" ]; then
  echo "==> 4/4 启动 $SVC 并验证"
  systemctl start "$SVC"
  ok=0
  for i in 1 2 3 4 5; do
    sleep 2
    if curl -fsS http://127.0.0.1:8787/api/health; then
      ok=1
      echo ""
      break
    fi
  done
  if [ "$ok" -ne 1 ]; then
    echo "ERROR: 健康检查失败，查看日志: journalctl -u $SVC -n 50 --no-pager" >&2
    exit 1
  fi
  sqlite3 "$DB_PATH" 'select count(*) from users;'
fi
'@
$remote = ("NO_RESTART=$noRestartFlag`n" + $remoteBody) -replace "`r`n", "`n"
$remoteB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($remote))

try {
  Write-Host "==> 2/4 上传到服务器 ${User}@${Server}:/tmp/forum.db"
  & scp @scpKeyArgs -P $Port -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 "$dbLocal" "${User}@${Server}:/tmp/forum.db"
  if ($LASTEXITCODE -ne 0) { throw 'scp 失败' }

  Write-Host '==> 3/4 自动识别目标库（aif / forum）、备份旧库并替换'
  & ssh @sshKeyArgs -p $Port -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 "${User}@${Server}" "echo $remoteB64 | base64 -d | bash -s"
  if ($LASTEXITCODE -ne 0) { throw '替换数据库或启动验证失败' }
} finally {
  if ($tempKey -and (Test-Path $tempKey)) {
    Remove-Item $tempKey -Force -ErrorAction SilentlyContinue
  }
}
Write-Host '==> 完成'
