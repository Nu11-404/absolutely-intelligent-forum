#!/usr/bin/env bash
# deploy/provision.sh —— 香港服务器初始化（Ubuntu 22.04/24.04/26.04，root 执行一次）
# 用法: bash provision.sh
set -euo pipefail

SWAP_MB="${SWAP_MB:-2048}"
DOMAIN="${DOMAIN:-forum.example.com}"
APP_DIR=/opt/forum
DATA_DIR=/var/lib/forum
ENV_DIR=/etc/forum

echo "==> 1/8 系统更新与基础包"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl ca-certificates gnupg lsb-release ufw sqlite3 jq vim htop tar

echo "==> 2/8 时区 / swap"
timedatectl set-timezone Asia/Shanghai
if ! swapon --show | grep -q /swapfile; then
  fallocate -l "${SWAP_MB}M" /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo 'vm.swappiness=10' > /etc/sysctl.d/99-swap.conf
  sysctl -p /etc/sysctl.d/99-swap.conf >/dev/null
fi

echo "==> 3/8 安装 Node 24"
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -c2-3)" != "24" ]; then
  if curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource.sh 2>/dev/null; then
    bash /tmp/nodesource.sh >/dev/null
    apt-get install -y nodejs
  else
    # 发行版源不可用时的兜底：官方二进制
    mkdir -p /opt/node
    curl -fsSL https://nodejs.org/dist/latest-v24.x/node-v24.11.0-linux-x64.tar.xz -o /tmp/node.tar.xz
    tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1
    ln -sf /opt/node/bin/node /usr/local/bin/node
    ln -sf /opt/node/bin/npm /usr/local/bin/npm
  fi
fi
node -v

echo "==> 4/8 安装 Caddy"
if ! command -v caddy >/dev/null 2>&1; then
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy || true
fi

echo "==> 5/8 创建运行用户与目录"
id -u forum >/dev/null 2>&1 || useradd --system --create-home --home-dir "$DATA_DIR" --shell /usr/sbin/nologin forum
mkdir -p "$APP_DIR" "$DATA_DIR/media" "$ENV_DIR"
chown -R forum:forum "$DATA_DIR"
chmod 750 "$DATA_DIR"

echo "==> 6/8 防火墙"
ufw allow 22/tcp >/dev/null
ufw allow 80,443/tcp >/dev/null
ufw --force enable >/dev/null
ufw status | head -5

echo "==> 7/8 环境变量文件"
if [ ! -f "$ENV_DIR/env" ]; then
cat > "$ENV_DIR/env" <<'EOF'
PORT=8787
HOST=127.0.0.1
DATA_DIR=/var/lib/forum
ENVIRONMENT=production
SITE_NAME=Absolutely Intelligent Forum
MAX_PHOTO_BYTES=1048576
MAX_VIDEO_BYTES=31457280
LOG_SLOW_MS=500
NODE_ENV=production
EOF
chmod 640 "$ENV_DIR/env"
fi

echo "==> 8/8 完成"
echo "    APP_DIR=$APP_DIR  DATA_DIR=$DATA_DIR  DOMAIN=$DOMAIN"
echo "    下一步：上传代码到 $APP_DIR，然后 systemctl enable --now forum"
