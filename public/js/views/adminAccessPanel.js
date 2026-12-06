/**
 * public/js/views/adminAccessPanel.js
 * 开发者后台 · 编号与准入：
 *   1. 编号检测器（GET /api/admin/codes/check）
 *   2. 专属邀请码生成与邀请码列表（POST/GET /api/admin/invite-codes）
 *   3. 内测模式总开关（GET/POST /api/admin/settings、/settings/beta-mode）
 */
import { clear, formatDate } from '../utils/dom.js';
import { toastError, toastSuccess } from '../components/toast.js';
import {
  node, apiGet, apiPost, reportError, actionButton, chip, dataTable
} from './common.js';
import { panelCard, roleLabel, showSkeleton, showPanelError } from './adminShared.js';

/**
 * 复制文本到剪贴板。
 * Clipboard API 只在安全上下文（https / localhost）可用；走内网 IP 或 http 隧道时会缺失，
 * 此时回退到 execCommand('copy')，保证局域网 / 穿透环境下「复制邀请码」仍然可用。
 */
async function copyText(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 继续走回退方案 */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

/** 编号规范化：'1001' / 'SYZ-1001' → '1001'，非法返回 null */
function normalizeNumber(raw) {
  const value = String(raw || '').trim().replace(/^#\s*/, '');
  const match = value.match(/^(?:(?:DEV|SYZ)\s*[-_#]?\s*)?(\d{1,4})$/i);
  if (!match) return null;
  return match[1].padStart(4, '0');
}

export function buildAccessPanel() {
  const { card, body } = panelCard(
    '编号检测器 / 专属邀请码 / 内测模式',
    '检测编号占用情况、为指定编号生成专属邀请码，并控制全站内测开关'
  );
  body.appendChild(buildCodeChecker());
  body.appendChild(buildBetaSection());
  body.appendChild(buildInviteList());
  return card;
}

/* ------------------------------ 编号检测器 ------------------------------ */

function buildCodeChecker() {
  const wrap = node('div', { class: 'panel' });
  wrap.appendChild(node('div', { class: 'panel-title' }, '编号检测器'));

  const input = node('input', {
    class: 'input',
    type: 'text',
    placeholder: '输入 4 位编号，例如 1001',
    'aria-label': '待检测编号'
  });
  const result = node('div', { class: 'mt-2' });
  const checkButton = actionButton('检测占用', {
    variant: 'primary',
    onClick: () => checkNumber(input, result)
  });
  const createButton = actionButton('生成专属邀请码', {
    onClick: () => createInvite(input, result)
  });

  wrap.appendChild(node('div', { class: 'search-inline' }, [input, checkButton, createButton]));
  wrap.appendChild(result);
  return wrap;
}

async function checkNumber(input, result) {
  const number = normalizeNumber(input.value);
  if (!number) {
    toastError('请输入成员编号 1001 ~ 9999（开发者 0000 ~ 0004 已占用）');
    return;
  }
  clear(result);
  result.appendChild(node('div', { class: 'text-muted' }, '检测中…'));
  try {
    const data = await apiGet(`/api/admin/codes/check?number=${encodeURIComponent(number)}`);
    clear(result);
    if (data && data.occupied) {
      const user = data.user || {};
      result.appendChild(node('div', { class: 'card-body' }, [
        node('span', { class: 'badge badge-admin' }, '编号已占用'),
        node('div', { class: 'identity-line' }, [
          node('span', { class: 'identity-name' }, String(user.nickname || '未知用户')),
          node('span', { class: 'badge badge-code' }, String(user.code || number))
        ]),
        node('div', { class: 'text-muted' }, `角色：${roleLabel(user.role)}`)
      ]));
    } else {
      result.appendChild(node('div', { class: 'card-body' }, [
        node('span', { class: 'badge badge-custom' }, '编号可用'),
        node('div', { class: 'text-muted' }, `编号 ${number} 尚未被任何账号占用，可生成专属邀请码`)
      ]));
    }
  } catch (error) {
    showPanelError(result, '编号检测失败', error);
  }
}

async function createInvite(input, result) {
  const number = normalizeNumber(input.value);
  if (!number) {
    toastError('请输入成员编号 1001 ~ 9999（开发者 0000 ~ 0004 已占用）');
    return;
  }
  try {
    const data = await apiPost('/api/admin/invite-codes', { number });
    const invite = data && data.invite;
    if (!invite) {
      toastError('邀请码生成失败');
      return;
    }
    clear(result);
    const codeBadge = node('div', { class: 'badge badge-code' }, String(invite.code));
    const copyButton = actionButton('复制邀请码', {
      variant: 'soft',
      onClick: async () => {
        const copied = await copyText(String(invite.code));
        if (copied) toastSuccess('邀请码已复制');
        else toastError('复制失败，请手动选择文本复制');
      }
    });
    result.appendChild(node('div', { class: 'card-body' }, [
      node('div', { class: 'text-muted' }, `编号 ${invite.target_code_number} 的专属邀请码：`),
      node('div', { class: 'flex flex-wrap gap-2' }, [codeBadge, copyButton])
    ]));
    toastSuccess('专属邀请码已生成');
  } catch (error) {
    reportError(error, '邀请码生成失败');
  }
}

/* ------------------------------ 内测开关 ------------------------------ */

function buildBetaSection() {
  const wrap = node('div', { class: 'panel' });
  wrap.appendChild(node('div', { class: 'panel-title' }, '内测模式总开关'));

  const statusText = node('div', { class: 'text-muted' }, '读取中…');
  const toggle = node('button', {
    class: 'switch',
    type: 'button',
    role: 'switch',
    'aria-checked': 'false',
    'aria-label': '内测模式开关'
  }, '加载中');
  toggle.disabled = true;

  let enabled = false;
  function applyState() {
    toggle.className = enabled ? 'switch is-on' : 'switch';
    toggle.textContent = enabled ? '已开启' : '已关闭';
    toggle.setAttribute('aria-checked', enabled ? 'true' : 'false');
    statusText.textContent = enabled
      ? '内测模式：开启（注册必须填写专属邀请码）'
      : '内测模式：关闭（开放注册，按顺序自动分配编号）';
    toggle.disabled = false;
  }

  toggle.addEventListener('click', async () => {
    const next = !enabled;
    toggle.disabled = true;
    try {
      const data = await apiPost('/api/admin/settings/beta-mode', { enabled: next });
      enabled = Boolean(data && data.beta_mode);
      applyState();
      toastSuccess(enabled ? '内测模式已开启' : '内测模式已关闭');
    } catch (error) {
      toggle.disabled = false;
      reportError(error, '内测模式切换失败');
    }
  });

  wrap.appendChild(node('div', { class: 'flex flex-wrap gap-2' }, [statusText, toggle]));
  wrap.appendChild(node('div', { class: 'form-hint' }, '开启后新用户注册需要邀请码，邀请码可在下方列表生成与查看'));

  (async () => {
    try {
      const data = await apiGet('/api/admin/settings');
      const settings = (data && data.settings) || {};
      enabled = String(settings.beta_mode || '0') === '1';
      applyState();
    } catch (error) {
      statusText.textContent = '内测状态读取失败';
      toggle.disabled = true;
      reportError(error, '内测状态读取失败');
    }
  })();

  return wrap;
}

/* ------------------------------ 邀请码列表 ------------------------------ */

function buildInviteList() {
  const wrap = node('div', { class: 'panel' });
  wrap.appendChild(node('div', { class: 'panel-title' }, '邀请码列表'));

  const filterBar = node('div', { class: 'flex flex-wrap gap-1' });
  const tableSlot = node('div', { class: 'mt-2' });
  const filters = [
    { used: '0', label: '未使用' },
    { used: '1', label: '已使用' }
  ];
  let activeUsed = '0';

  async function load() {
    showSkeleton(tableSlot, 1);
    try {
      const data = await apiGet(`/api/admin/invite-codes?used=${activeUsed}`);
      const items = (data && data.items) || [];
      clear(tableSlot);
      tableSlot.appendChild(dataTable(
        ['邀请码', '绑定编号', '创建时间', '使用者', '使用时间'],
        items.map((invite) => [
          String(invite.code || ''),
          String(invite.target_code_number || ''),
          invite.created_at ? formatDate(invite.created_at) : '',
          invite.used_by ? String(invite.used_by) : '—',
          invite.used_at ? formatDate(invite.used_at) : '—'
        ]),
        activeUsed === '0' ? '暂无未使用的邀请码' : '暂无已使用的邀请码'
      ));
    } catch (error) {
      showPanelError(tableSlot, '邀请码列表加载失败', error);
    }
  }

  filters.forEach((filter, index) => {
    const button = chip(filter.label, filter.used === activeUsed, () => {
      activeUsed = filter.used;
      Array.from(filterBar.children).forEach((child, childIndex) => {
        child.classList.toggle('is-active', filters[childIndex] && filters[childIndex].used === activeUsed);
      });
      load();
    });
    filterBar.appendChild(button);
  });

  wrap.appendChild(filterBar);
  wrap.appendChild(tableSlot);
  load();
  return wrap;
}
