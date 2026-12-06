#!/usr/bin/env bash
# deploy/backup.sh —— SQLite 在线备份（不停服），保留 7 天
# crontab: 0 * * * * /opt/forum/deploy/backup.sh >> /var/log/forum-backup.log 2>&1
set -euo pipefail

DATA_DIR="${DATA_DIR:-/var/lib/forum}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/forum}"
STAMP=$(date +%Y%m%d-%H%M%S)

mkdir -p "$BACKUP_DIR"
chown forum:forum "$BACKUP_DIR" 2>/dev/null || true

# .backup 是 SQLite 官方的在线备份方式：一致性快照，不阻塞读写
sqlite3 "$DATA_DIR/forum.db" ".backup '$BACKUP_DIR/forum-$STAMP.db'"
gzip -9 -f "$BACKUP_DIR/forum-$STAMP.db"

# 媒体文件也一起打包（体积大，改成每周一次可自行调整）
if [ -d "$DATA_DIR/media" ] && [ "$(date +%u)" = "7" ]; then
  tar -czf "$BACKUP_DIR/media-$STAMP.tar.gz" -C "$DATA_DIR" media
fi

# 保留最近 7 天
find "$BACKUP_DIR" -name 'forum-*.db.gz' -mtime +7 -delete
find "$BACKUP_DIR" -name 'media-*.tar.gz' -mtime +30 -delete

echo "[$(date -Iseconds)] backup ok: $BACKUP_DIR/forum-$STAMP.db.gz ($(du -h "$BACKUP_DIR/forum-$STAMP.db.gz" | cut -f1))"
