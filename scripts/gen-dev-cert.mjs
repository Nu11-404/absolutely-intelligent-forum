/**
 * scripts/gen-dev-cert.mjs
 * 生成本地开发用的**受信任** HTTPS 证书（解决浏览器「不安全」提示与内网穿透的证书告警）。
 *
 * 做法：
 *   1. 生成一个本地根证书（CA，10 年有效）；
 *   2. 用这个 CA 签发服务器证书（CN=localhost，SAN 覆盖本机所有 IP、localhost、
 *      以及常见内网穿透域名），有效期 397 天（浏览器对叶子证书的上限）；
 *   3. 把 CA 安装到「当前用户 → 受信任的根证书颁发机构」，浏览器即不再告警；
 *   4. 同时导出 ca.pem，方便手机 / 其它设备安装。
 *
 * 用法：
 *   npm run cert            # 生成（已存在则复用）
 *   npm run cert -- --force # 强制重新生成（并重新安装 CA）
 *   npm run cert -- --uninstall  # 从系统移除之前安装的 CA
 *
 * 产物：.local/certs/{ca.pem, ca-key.pem, dev-cert.pem, dev-key.pem}
 */
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import forge from 'node-forge';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const CERT_DIR = path.join(ROOT, '.local', 'certs');
const CA_CERT = path.join(CERT_DIR, 'ca.pem');
const CA_KEY = path.join(CERT_DIR, 'ca-key.pem');
const SRV_CERT = path.join(CERT_DIR, 'dev-cert.pem');
const SRV_KEY = path.join(CERT_DIR, 'dev-key.pem');
const CA_CN = 'Absolutely Intelligent Forum Dev CA';

const force = process.argv.includes('--force');
const uninstall = process.argv.includes('--uninstall');

/** 收集本机所有 IPv4 地址（含局域网） */
function localIps() {
  const ips = new Set(['127.0.0.1']);
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === 'IPv4' || item.family === 4) ips.add(item.address);
    }
  }
  return [...ips];
}

/** 额外的主机名（内网穿透 / 本地别名），可用 CERT_HOSTS 环境变量追加（逗号分隔） */
function extraHosts() {
  const base = [
    'localhost',
    '*.local',
    '*.natfrp.cloud',
    '*.natfrp.com',
    '*.loca.lt',
    '*.trycloudflare.com',
    '*.ngrok-free.app',
    '*.ngrok.io',
    '*.cpolar.cn',
    '*.cpolar.top',
    '*.frp.run'
  ];
  const extra = (process.env.CERT_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return [...new Set([...base, ...extra])];
}

async function exists(file) {
  try { await access(file); return true; } catch { return false; }
}

function installCa() {
  try {
    if (process.platform === 'win32') {
      execFileSync('certutil', ['-user', '-addstore', 'Root', CA_CERT], { stdio: 'pipe' });
      return '已加入 Windows「当前用户 → 受信任的根证书颁发机构」';
    }
    if (process.platform === 'darwin') {
      execFileSync('security', ['add-trusted-cert', '-d', '-r', 'trustRoot', '-k',
        path.join(process.env.HOME, 'Library/Keychains/login.keychain-db'), CA_CERT], { stdio: 'pipe' });
      return '已加入 macOS 登录钥匙串并设为信任';
    }
    console.log('Linux 请手动信任：sudo cp ' + CA_CERT + ' /usr/local/share/ca-certificates/aimf-dev-ca.crt && sudo update-ca-certificates');
    return '需手动信任（已打印命令）';
  } catch (error) {
    return '自动安装失败（可手动双击 .local/certs/ca.pem 安装到「受信任的根证书颁发机构」）：' + error.message;
  }
}

function uninstallCa() {
  try {
    if (process.platform === 'win32') execFileSync('certutil', ['-user', '-delstore', 'Root', CA_CN], { stdio: 'pipe' });
    else if (process.platform === 'darwin') execFileSync('security', ['delete-certificate', '-c', CA_CN], { stdio: 'pipe' });
    console.log('[cert] 已从系统信任库移除 CA');
  } catch (error) {
    console.log('[cert] 移除失败（可能本来就没装）：' + error.message);
  }
}

async function generate() {
  await mkdir(CERT_DIR, { recursive: true });

  // 1) CA
  console.log('[cert] 生成根证书（CA）…');
  const caKeys = forge.pki.rsa.generateKeyPair(2048);
  const caCert = forge.pki.createCertificate();
  caCert.publicKey = caKeys.publicKey;
  caCert.serialNumber = '01' + forge.util.bytesToHex(forge.random.getBytesSync(8));
  caCert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000);
  caCert.validity.notAfter = new Date(Date.now() + 3650 * 24 * 3600 * 1000);
  const caSubject = [{ name: 'commonName', value: CA_CN }, { name: 'organizationName', value: 'Absolutely Intelligent Forum' }];
  caCert.setSubject(caSubject);
  caCert.setIssuer(caSubject);
  caCert.setExtensions([
    { name: 'basicConstraints', cA: true, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' }
  ]);
  caCert.sign(caKeys.privateKey, forge.md.sha256.create());

  // 2) 服务器证书
  console.log('[cert] 签发服务器证书（SAN 覆盖本机 IP 与常见穿透域名）…');
  const srvKeys = forge.pki.rsa.generateKeyPair(2048);
  const srvCert = forge.pki.createCertificate();
  srvCert.publicKey = srvKeys.publicKey;
  srvCert.serialNumber = '02' + forge.util.bytesToHex(forge.random.getBytesSync(8));
  srvCert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000);
  srvCert.validity.notAfter = new Date(Date.now() + 397 * 24 * 3600 * 1000);
  srvCert.setSubject([{ name: 'commonName', value: 'localhost' }, { name: 'organizationName', value: 'Absolutely Intelligent Forum Dev' }]);
  srvCert.setIssuer(caSubject);

  const altNames = [
    ...localIps().map((ip) => ({ type: 7, ip })),
    ...extraHosts().map((value) => ({ type: 2, value }))
  ];
  srvCert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true, clientAuth: true },
    { name: 'subjectAltName', altNames },
    { name: 'subjectKeyIdentifier' }
  ]);
  srvCert.sign(caKeys.privateKey, forge.md.sha256.create());

  await writeFile(CA_CERT, forge.pki.certificateToPem(caCert), 'utf-8');
  await writeFile(CA_KEY, forge.pki.privateKeyToPem(caKeys.privateKey), 'utf-8');
  await writeFile(SRV_CERT, forge.pki.certificateToPem(srvCert), 'utf-8');
  await writeFile(SRV_KEY, forge.pki.privateKeyToPem(srvKeys.privateKey), 'utf-8');

  console.log('[cert] 服务器证书 CN=localhost，SAN：');
  console.log('       IP  : ' + localIps().join(', '));
  console.log('       域名: ' + extraHosts().join(', '));
  console.log('[cert] 已写入 .local/certs/（ca.pem / dev-cert.pem / dev-key.pem）');
}

async function main() {
  if (uninstall) { uninstallCa(); return; }
  const ready = await exists(CA_CERT) && await exists(SRV_CERT) && await exists(SRV_KEY);
  if (ready && !force) {
    console.log('[cert] 证书已存在，复用现有文件（重新生成请加 --force）');
  } else {
    await generate();
  }
  console.log('[cert] ' + installCa());
  console.log('[cert] 完成。重启本地服务（node scripts/local-server.mjs）后，HTTPS 8443 将不再提示不安全。');
  console.log('[cert] 手机 / 其它设备：把 .local/certs/ca.pem 传到设备并安装为受信任证书即可。');
}

main().catch((error) => {
  console.error('[cert] 失败：', error.message);
  process.exit(1);
});
