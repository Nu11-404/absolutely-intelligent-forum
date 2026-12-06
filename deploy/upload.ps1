# deploy/upload.ps1 —— 本地打包并上传到自有服务器（Windows PowerShell）
# 用法:
#   .\deploy\upload.ps1 -Server <YOUR_SERVER_IP>
#   .\deploy\upload.ps1 -PackOnly
#   .\deploy\upload.ps1 -Server <YOUR_SERVER_IP> -SkipRestart
#   （也可预先设置环境变量 $env:AIF_DEPLOY_SERVER）
param(
  [string]$Server = $env:AIF_DEPLOY_SERVER,
  [string]$User = 'root',
  [int]$Port = 22,
  [string]$Key = "$PSScriptRoot\..\.local\deploy-sync\ssh\forum_deploy_ed25519",
  [switch]$SkipRestart,
  [switch]$PackOnly
)

$ErrorActionPreference = 'Stop'
if (-not $PackOnly -and -not $Server) {
  throw '请通过 -Server <YOUR_SERVER_IP> 或环境变量 AIF_DEPLOY_SERVER 指定目标服务器地址'
}
$root = (Resolve-Path "$PSScriptRoot\..").Path
$pkgDir = Join-Path $root '.local\deploy-sync'
if (-not (Test-Path $pkgDir)) {
  New-Item -ItemType Directory -Force -Path $pkgDir | Out-Null
}
$pkgOut = Join-Path $pkgDir 'aif-deploy-latest.tar.gz'
$tmp = Join-Path $env:TEMP "forum-deploy-$(Get-Date -Format 'yyyyMMdd-HHmmss').tar.gz"

Write-Host "==> 打包 $root（排除 node_modules/.local/.wrangler/.git/docs/archive/public/ui-lab/deploy/.DS_Store）"
Push-Location $root
try {
  tar -czf $pkgOut --exclude=node_modules --exclude=.local --exclude=.wrangler --exclude=.git --exclude=docs/archive --exclude=public/ui-lab --exclude=deploy/.DS_Store .
  if ($LASTEXITCODE -ne 0) { throw "tar 打包失败（退出码 $LASTEXITCODE）" }
} finally { Pop-Location }

Copy-Item -Path $pkgOut -Destination $tmp -Force

$pkgItem = Get-Item $pkgOut
$sizeKB = [math]::Round($pkgItem.Length / 1KB, 1)
$sizeMB = [math]::Round($pkgItem.Length / 1MB, 2)
Write-Host "==> 归档路径: $pkgOut"
Write-Host "==> 包大小:   $sizeKB KB ($sizeMB MB)"
Write-Host "==> 临时副本: $tmp"

if ($PackOnly) {
  Write-Host ''
  Write-Host '==> PackOnly 模式完成（未运行 scp / ssh）。上传与部署指令：'
  Write-Host '  1) 一键上传并自动部署:'
  Write-Host "     .\deploy\upload.ps1 -Server $Server"
  Write-Host '  2) 手动 scp 上传并在服务器更新 /opt/aif:'
  Write-Host "     scp -i `"$Key`" -P $Port -o StrictHostKeyChecking=accept-new `"$pkgOut`" ${User}@${Server}:/tmp/forum-deploy.tar.gz"
  Write-Host "     ssh -i `"$Key`" -p $Port -o StrictHostKeyChecking=accept-new ${User}@${Server} `"if [ -d /opt/aif ]; then rm -rf /opt/aif.bak && cp -a /opt/aif /opt/aif.bak; fi && mkdir -p /opt/aif && tar xzf /tmp/forum-deploy.tar.gz -C /opt/aif && rm -f /tmp/forum-deploy.tar.gz && chown -R www-data:www-data /opt/aif && systemctl restart aif && sleep 2 && curl -fsS http://127.0.0.1:8787/api/health`""
  exit 0
}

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
  Write-Warning "未找到 SSH 私钥 $Key，将使用默认 SSH 认证"
}

$doRestart = if ($SkipRestart) { '0' } else { '1' }
$remoteBody = @'
set -e
HAS_AIF=0
HAS_FORUM=0

if [ -d /opt/aif ] || [ -f /etc/systemd/system/aif.service ] || systemctl list-unit-files aif.service 2>/dev/null | grep -q '^aif\.service'; then
  HAS_AIF=1
fi
if [ -d /opt/forum ] || [ -f /etc/systemd/system/forum.service ] || systemctl list-unit-files forum.service 2>/dev/null | grep -q '^forum\.service'; then
  HAS_FORUM=1
fi
if [ "$HAS_AIF" -eq 0 ] && [ "$HAS_FORUM" -eq 0 ]; then
  HAS_AIF=1
fi

if [ "$HAS_AIF" -eq 1 ]; then
  echo "==> 检测到 AIF 环境，更新 /opt/aif"
  if [ -d /opt/aif ]; then
    rm -rf /opt/aif.bak
    cp -a /opt/aif /opt/aif.bak
  fi
  mkdir -p /opt/aif /var/lib/aif /var/backups/aif
  if [ -f /var/lib/aif/forum.db ] && command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 /var/lib/aif/forum.db ".backup '/var/backups/aif/forum-before-deploy-$(date +%Y%m%d-%H%M%S).db'"
  fi
  tar xzf /tmp/forum-deploy.tar.gz -C /opt/aif
  rm -rf /opt/aif/public/ui-lab
  find /opt/aif/public -type f -name '*.gz' -delete 2>/dev/null || true
  find /opt/aif/public -type f \( -name '*.js' -o -name '*.css' -o -name '*.svg' -o -name '*.json' \) -size +256c -exec sh -c 'for f; do gzip -9 -n -c "$f" > "$f.gz" && touch -r "$f" "$f.gz"; done' _ {} + 2>/dev/null || true
  chmod +x /opt/aif/deploy/*.sh 2>/dev/null || true
  if id -u www-data >/dev/null 2>&1; then
    chown -R www-data:www-data /opt/aif
  fi
fi

if [ "$HAS_FORUM" -eq 1 ]; then
  echo "==> 检测到 legacy forum 环境，更新 /opt/forum"
  if [ -d /opt/forum ]; then
    rm -rf /opt/forum.bak
    cp -a /opt/forum /opt/forum.bak
  fi
  mkdir -p /opt/forum /var/lib/forum /etc/forum
  tar xzf /tmp/forum-deploy.tar.gz -C /opt/forum
  chmod +x /opt/forum/deploy/*.sh 2>/dev/null || true
  if id -u forum >/dev/null 2>&1; then
    chown -R forum:forum /opt/forum
  fi
fi

rm -f /tmp/forum-deploy.tar.gz

if [ "$DO_RESTART" = "1" ]; then
  SVC=""
  if systemctl is-active --quiet aif 2>/dev/null; then
    SVC="aif"
  elif systemctl is-active --quiet forum 2>/dev/null; then
    SVC="forum"
  elif systemctl list-unit-files aif.service 2>/dev/null | grep -q '^aif\.service' || [ -f /etc/systemd/system/aif.service ]; then
    SVC="aif"
  elif systemctl list-unit-files forum.service 2>/dev/null | grep -q '^forum\.service' || [ -f /etc/systemd/system/forum.service ]; then
    SVC="forum"
  fi
  if [ -z "$SVC" ]; then
    echo "ERROR: 未找到 aif.service 或 forum.service，请先配置服务" >&2
    exit 1
  fi
  echo "==> 重启服务: $SVC 并做健康检查"
  systemctl restart "$SVC"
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
fi
'@
$remote = ("DO_RESTART=$doRestart`n" + $remoteBody) -replace "`r`n", "`n"
$remoteB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($remote))

try {
  Write-Host "==> 上传到 ${User}@${Server}:${Port}"
  & scp @scpKeyArgs -P $Port -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 "$tmp" "${User}@${Server}:/tmp/forum-deploy.tar.gz"
  if ($LASTEXITCODE -ne 0) { throw "scp 失败（检查密钥与网络）" }

  Write-Host "==> 远程解包并部署"
  & ssh @sshKeyArgs -p $Port -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 "${User}@${Server}" "echo $remoteB64 | base64 -d | bash -s"
  if ($LASTEXITCODE -ne 0) { throw "远程部署或健康检查失败，查看: journalctl -u aif -n 50 (或 forum)" }
} finally {
  if ($tempKey -and (Test-Path $tempKey)) {
    Remove-Item $tempKey -Force -ErrorAction SilentlyContinue
  }
}
Write-Host "==> 完成"
