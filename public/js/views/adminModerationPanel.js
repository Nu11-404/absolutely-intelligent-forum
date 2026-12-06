/**
 * public/js/views/adminModerationPanel.js
 * 开发者后台 · AI 审核：模型配置（OpenAI / Anthropic / 自定义）、密钥管理、连接测试、
 * 调用用量（今日 + 近 7 日）与待审队列（通过 / 拒绝）。
 *
 * 接口：GET/PUT /api/moderation/settings、POST /api/moderation/test、
 *       GET /api/moderation/queue、POST /api/moderation/queue/:id/{approve,reject}、
 *       GET /api/moderation/usage?days=7。
 * 后端未就绪时：配置表单照常可填，数据区显示「审核服务未配置」空态，不抛错。
 */
import { el, clear } from '../utils/dom.js';
import { navigate } from '../app.js';
import { api } from '../api/client.js';
import { toastError, toastSuccess, toastWarn } from '../components/toast.js';
import { confirmDialog } from '../components/modal.js';
import {
  node, apiGet, reportError, actionButton, formField, emptyState, skeletonCards
} from './common.js';
import { panelCard, showPanelError, notifyAdminTodoChanged } from './adminShared.js';
import { setTabCount } from './devAdminView.js';

/** 请求格式选项 */
const API_FORMATS = [
  { value: 'openai', label: 'OpenAI 兼容' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'custom', label: '自定义' }
];
/** 思考强度选项 */
const REASONING_LEVELS = [
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' }
];
/** 队列状态 chip */
const QUEUE_STATUS = [
  { value: 'pending', label: '待处理' },
  { value: 'approved', label: '已通过' },
  { value: 'rejected', label: '已拒绝' }
];
const TARGET_LABELS = { post: '帖子', comment: '评论', nickname: '昵称', avatar: '头像' };

function targetLabel(type) {
  return TARGET_LABELS[String(type || '')] || '内容';
}

/** 风险分颜色：≥0.8 红 / ≥0.6 橙 / 其余灰 */
function riskColor(score) {
  const value = Number(score) || 0;
  if (value >= 0.8) return 'var(--c-danger)';
  if (value >= 0.6) return 'var(--c-warning)';
  return 'var(--c-text-muted)';
}

/** 金额展示：至少 4 位、最多 6 位小数（费用可能极小，别四舍五入成 0.00） */
function formatMoney(value) {
  const num = Number(value) || 0;
  let text = num.toFixed(6);
  const dot = text.indexOf('.');
  while (text.length - dot - 1 > 4 && text.endsWith('0')) text = text.slice(0, -1);
  return text;
}

function riskText(score) {
  const value = Number(score);
  return Number.isFinite(value) ? value.toFixed(1) : '—';
}

function cell(label, value) {
  return node('div', { class: 'stat-card' }, [
    node('div', { class: 'stat-value' }, String(value)),
    node('div', { class: 'stat-label' }, label)
  ]);
}

export async function buildModerationPanel() {
  const { card, body } = panelCard(
    'AI 审核',
    '接入第三方 LLM 对帖子 / 评论 / 昵称做风险判定；未配置时不拦截任何内容'
  );

  /* ---------------- 配置表单 ---------------- */

  const state = {
    config: null,
    usage: null,
    queue: { status: 'pending', items: [], total: 0 },
    keyEditing: false
  };

  // 开启 = 绿色实心，关闭 = 灰色实心（语义色，不再用 danger/warning）
  const ENABLE_ON_STYLE = 'background:var(--c-success);color:#fff;border-color:var(--c-success)';
  const ENABLE_OFF_STYLE = 'background:var(--c-border-strong);color:#fff;border-color:var(--c-border-strong)';
  // 用 .btn 而非 .switch：.switch 的 ::after 滑块是红色（accent），与「开启=绿」语义冲突
  const enableButton = node('button', {
    class: 'btn btn-sm',
    type: 'button',
    role: 'switch',
    'aria-checked': 'false',
    style: ENABLE_OFF_STYLE
  }, '未启用');
  const apiUrlInput = node('input', { class: 'input', type: 'text', placeholder: 'https://api.deepseek.com/v1', 'aria-label': 'API 地址' });
  const formatSelect = node('select', { class: 'select', 'aria-label': '请求格式' }, API_FORMATS.map((item) => node('option', { value: item.value }, item.label)));
  const modelInput = node('input', { class: 'input', type: 'text', placeholder: 'gpt-4o-mini', 'aria-label': '模型名' });
  const reasoningSelect = node('select', { class: 'select', 'aria-label': '思考强度' }, REASONING_LEVELS.map((item) => node('option', { value: item.value }, item.label)));
  const priceInInput = node('input', { class: 'input', type: 'number', step: '0.01', min: '0', placeholder: '2', 'aria-label': '输入单价' });
  const priceOutInput = node('input', { class: 'input', type: 'number', step: '0.01', min: '0', placeholder: '8', 'aria-label': '输出单价' });
  const priceCacheInput = node('input', { class: 'input', type: 'number', step: '0.01', min: '0', placeholder: '0.5', 'aria-label': '缓存输入单价' });
  const systemPromptInput = node('textarea', {
    class: 'textarea',
    rows: '8',
    placeholder: '留空则使用内置默认提示词；可用 {{content}} 占位符表示待审内容',
    'aria-label': '系统提示词'
  });
  const systemPromptCount = node('span', { class: 'text-muted' }, '0 / 4000');
  const restorePromptButton = node('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, '恢复默认');
  restorePromptButton.addEventListener('click', () => {
    const defaults = state.config && state.config.default_system_prompt;
    systemPromptInput.value = typeof defaults === 'string' ? defaults : '';
    syncPromptCount();
    toastSuccess(defaults ? '已填入默认提示词（记得保存）' : '后端未返回默认提示词');
  });
  systemPromptInput.addEventListener('input', () => syncPromptCount());

  function syncPromptCount() {
    systemPromptCount.textContent = String(systemPromptInput.value || '').length + ' / 4000';
  }
  const templateInput = node('textarea', {
    class: 'textarea',
    rows: '4',
    placeholder: '{"model":"{{model}}","messages":[{"role":"user","content":"{{content}}"}]}',
    'aria-label': '自定义请求体模板'
  });
  const templateField = node('div', null, [
    node('div', { class: 'form-label' }, '自定义请求体模板'),
    templateInput,
    node('div', { class: 'form-hint' }, '仅「自定义」格式使用；用 {{content}} 代表待审内容，{{model}} 代表模型名')
  ]);

  const keyMasked = node('div', { class: 'text-muted' }, '未设置');
  const keyInput = node('input', { class: 'input', type: 'password', placeholder: '输入新的 API Key（留空表示不修改）', 'aria-label': 'API Key' });
  const keyToggle = node('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, '显示');
  keyToggle.addEventListener('click', () => {
    const reveal = keyInput.type === 'password';
    keyInput.type = reveal ? 'text' : 'password';
    keyToggle.textContent = reveal ? '隐藏' : '显示';
  });
  const keyEditBox = node('div', { class: 'flex gap-2' }, [keyInput, keyToggle]);
  keyEditBox.hidden = true;
  const changeKeyButton = node('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, '更换密钥');
  changeKeyButton.addEventListener('click', () => {
    state.keyEditing = !state.keyEditing;
    keyEditBox.hidden = !state.keyEditing;
    changeKeyButton.textContent = state.keyEditing ? '收起' : '更换密钥';
  });
  const clearKeyButton = node('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, '清空密钥');
  let clearKeyFlag = false;
  clearKeyButton.addEventListener('click', () => {
    clearKeyFlag = true;
    keyMasked.textContent = '保存后将清空密钥';
    toastSuccess('已标记清空，记得点「保存配置」生效');
  });

  const testResultLine = node('div', { class: 'form-hint' }, '');
  const saveButton = actionButton('保存配置', { variant: 'primary', onClick: () => { void saveSettings(); } });
  const testButton = actionButton('测试连接', { variant: 'ghost', onClick: () => { void testConnection(); } });

  /** 通用开关：与「启用 AI 审核」同一视觉（开=绿 / 关=灰） */
  function buildToggle(initial = false) {
    let on = Boolean(initial);
    const button = node('button', { class: 'btn btn-sm', type: 'button', role: 'switch', 'aria-checked': 'false' }, '未启用');
    const paint = () => {
      button.textContent = on ? '已启用' : '未启用';
      button.setAttribute('style', on ? ENABLE_ON_STYLE : ENABLE_OFF_STYLE);
      button.setAttribute('aria-checked', on ? 'true' : 'false');
    };
    button.addEventListener('click', () => {
      on = !on;
      paint();
    });
    paint();
    return { element: button, isOn: () => on, set: (value) => { on = Boolean(value); paint(); } };
  }
  const visionToggle = buildToggle(false);
  const autoReviewToggle = buildToggle(false);

  /** 默认提示词：一行截断 + 展开全文 */
  const defaultPromptPreview = node('div', { class: 'flex flex-wrap gap-2' }, [
    node('span', { class: 'form-hint' }, '默认提示词：'),
    node('span', { class: 'text-muted', style: 'font-size:12px;word-break:break-word' }, '加载中…'),
    node('button', { class: 'btn btn-ghost btn-sm', type: 'button', style: 'margin-left:auto' }, '展开')
  ]);
  const defaultPromptText = defaultPromptPreview.children[1];
  const defaultPromptToggle = defaultPromptPreview.children[2];
  const defaultPromptFull = node('div', { class: 'card mt-2' }, [
    node('div', {
      class: 'card-body',
      style: 'font-family:var(--font-mono);font-size:12px;line-height:1.7;white-space:pre-wrap;word-break:break-word;user-select:all;max-height:220px;overflow:auto'
    }, '')
  ]);
  defaultPromptFull.hidden = true;
  defaultPromptToggle.addEventListener('click', () => {
    const expand = defaultPromptFull.hidden;
    defaultPromptFull.hidden = !expand;
    defaultPromptToggle.textContent = expand ? '收起' : '展开';
  });

  function paintDefaultPrompt(prompt) {
    const value = String(prompt || '').trim();
    const body = defaultPromptFull.querySelector('.card-body');
    if (body) body.textContent = value || '（后端未返回默认提示词）';
    defaultPromptText.textContent = value ? (value.length > 80 ? value.slice(0, 80) + '…' : value) : '加载中…';
  }

  /** 全站重扫：启动 / 进度 / 取消 */
  const rescanButton = actionButton('立即全站内容审核', { variant: 'ghost', onClick: () => { void startRescan(); } });
  const rescanCancelButton = actionButton('取消', { variant: 'ghost', onClick: () => { void cancelRescan(); } });
  rescanCancelButton.hidden = true;
  const rescanProgressText = node('span', { class: 'text-muted', style: 'font-size:12px' }, '');
  const rescanBarOuter = node('div', {
    style: 'display:none;height:8px;margin-top:6px;border:1px solid var(--c-border-strong);border-radius:var(--radius-sm);overflow:hidden'
  });
  const rescanBarInner = node('div', { style: 'width:0%;height:100%;background:var(--c-primary);transition:width .3s' });
  rescanBarOuter.appendChild(rescanBarInner);
  const rescanRow = node('div', null, [
    node('div', { class: 'action-group mt-2' }, [rescanButton, rescanCancelButton, rescanProgressText]),
    rescanBarOuter
  ]);
  let rescanTimer = null;

  function stopRescanPolling() {
    if (rescanTimer) {
      clearInterval(rescanTimer);
      rescanTimer = null;
    }
    rescanCancelButton.hidden = true;
    rescanButton.disabled = false;
  }

  function paintRescan(progress) {
    const scanned = Number(progress && progress.scanned) || 0;
    const total = Number(progress && progress.total) || 0;
    const flagged = Number(progress && progress.flagged) || 0;
    rescanProgressText.textContent = '已扫描 ' + scanned + ' / ' + total + ' · 命中 ' + flagged;
    rescanBarOuter.style.display = 'block';
    rescanBarInner.style.width = (total > 0 ? Math.min(100, Math.round((scanned / total) * 100)) : 0) + '%';
    const running = Boolean(progress && progress.running) && !(progress && progress.done);
    rescanCancelButton.hidden = !running;
    rescanButton.disabled = running;
  }

  async function pollRescanStep() {
    try {
      const data = await api.post('/api/moderation/rescan/step', {});
      paintRescan(data);
      if (data && data.done) {
        stopRescanPolling();
        toastSuccess('全站审核完成：扫描 ' + (Number(data.scanned) || 0) + ' 篇，命中 ' + (Number(data.flagged) || 0) + ' 篇');
      }
    } catch (error) {
      stopRescanPolling();
      toastError(error && error.message ? String(error.message) : '获取审核进度失败');
    }
  }

  function startRescanPolling() {
    if (rescanTimer) return;
    rescanTimer = setInterval(() => {
      if (!rescanBarOuter.isConnected) {   // 面板已切走 → 自动停止
        stopRescanPolling();
        return;
      }
      void pollRescanStep();
    }, 1500);
    if (rescanTimer && typeof rescanTimer.unref === 'function') rescanTimer.unref();
  }

  async function startRescan() {
    let total = 0;
    try {
      const current = await api.get('/api/moderation/rescan');
      total = Number(current && current.total) || 0;
    } catch (error) {
      total = 0;
    }
    const message = total > 0
      ? '将对现有 ' + total + ' 篇帖子逐条调用模型，会消耗 token，确定开始？'
      : '将对现有全部帖子逐条调用模型，会消耗 token，确定开始？';
    const confirmed = await confirmDialog({
      title: '立即全站内容审核',
      message,
      confirmText: '开始审核',
      danger: true
    });
    if (!confirmed) return;
    try {
      const data = await api.post('/api/moderation/rescan', {});
      paintRescan({ running: true, scanned: 0, flagged: 0, total: Number(data && data.total) || total, done: false });
      startRescanPolling();
      toastSuccess('已开始全站审核');
    } catch (error) {
      const status = Number(error && error.status) || 0;
      if (status === 409) {
        paintRescan({ running: true, scanned: 0, flagged: 0, total, done: false });
        startRescanPolling();
        toastError('已有审核任务正在运行，已接上进度');
        return;
      }
      toastError(error && error.message ? String(error.message) : '启动全站审核失败');
    }
  }

  async function cancelRescan() {
    try {
      await api.post('/api/moderation/rescan/cancel', {});
      stopRescanPolling();
      rescanProgressText.textContent = '已取消';
      rescanBarOuter.style.display = 'none';
      toastSuccess('已取消全站审核');
    } catch (error) {
      toastError(error && error.message ? String(error.message) : '取消失败');
    }
  }

  const configCard = node('div', { class: 'panel' });
  const configSlot = node('div');
  configCard.appendChild(node('div', { class: 'panel-title' }, '模型配置'));
  configCard.appendChild(configSlot);

  function renderConfigForm(unavailable) {
    clear(configSlot);
    if (unavailable) {
      configSlot.appendChild(emptyState('审核服务未配置', { icon: '🛡' }));
      configSlot.appendChild(node('div', { class: 'form-hint' }, '下方表单可先填写，后端就绪后点「保存配置」即可生效'));
    }
    configSlot.appendChild(node('div', { class: 'flex flex-wrap gap-2' }, [
      node('span', { class: 'form-label' }, '启用 AI 审核'),
      enableButton,
      node('span', { class: 'form-label', style: 'margin-left:var(--space-3)' }, '图片审核（需多模态模型）'),
      visionToggle.element,
      node('span', { class: 'form-label', style: 'margin-left:var(--space-3)' }, '对新内容自动审核'),
      autoReviewToggle.element
    ]));
    configSlot.appendChild(node('div', { class: 'form-row' }, [
      formField('API 地址', apiUrlInput, '可只填 base URL（如 https://api.deepseek.com/v1），会自动补 /chat/completions'),
      formField('请求格式', formatSelect, '按服务商选择请求体结构')
    ]));
    configSlot.appendChild(node('div', { class: 'form-row' }, [
      formField('模型名', modelInput),
      formField('思考强度', reasoningSelect, '越高越严格，也越慢越贵')
    ]));
    configSlot.appendChild(node('div', { class: 'form-row' }, [
      formField('输入单价（元 / 百万 TOKEN）', priceInInput),
      formField('输出单价（元 / 百万 TOKEN）', priceOutInput),
      formField('缓存输入单价（元 / 百万 TOKEN）', priceCacheInput,
        '命中缓存的输入 token 按此价计费；留 0 则按普通输入价')
    ]));
    configSlot.appendChild(templateField);
    configSlot.appendChild(node('div', { class: 'form-field' }, [
      node('div', { class: 'form-label' }, '系统提示词'),
      systemPromptInput,
      node('div', { class: 'flex flex-wrap gap-2' }, [
        node('span', { class: 'form-hint' }, '留空则使用内置默认提示词；可用 {{content}} 占位符表示待审内容'),
        systemPromptCount,
        restorePromptButton
      ]),
      defaultPromptPreview,
      defaultPromptFull
    ]));
    configSlot.appendChild(node('div', { class: 'form-field' }, [
      node('div', { class: 'form-label' }, 'API 密钥'),
      node('div', { class: 'flex gap-2' }, [keyMasked]),
      node('div', { class: 'flex gap-2 mt-2' }, [changeKeyButton, clearKeyButton]),
      keyEditBox,
      node('div', { class: 'form-hint' }, '密钥仅用于服务端调用，前端只显示掩码')
    ]));
    configSlot.appendChild(node('div', { class: 'action-group mt-2' }, [saveButton, testButton]));
    configSlot.appendChild(testResultLine);
    configSlot.appendChild(rescanRow);
    syncFormatVisibility();
  }

  function syncFormatVisibility() {
    templateField.hidden = formatSelect.value !== 'custom';
  }
  formatSelect.addEventListener('change', () => syncFormatVisibility());

  function paintConfig(config) {
    state.config = config;
    const enabled = Boolean(config && config.enabled);
    enableButton.className = 'btn btn-sm';
    enableButton.textContent = enabled ? '已启用' : '未启用';
    enableButton.setAttribute('style', enabled ? ENABLE_ON_STYLE : ENABLE_OFF_STYLE);
    enableButton.setAttribute('aria-checked', enabled ? 'true' : 'false');
    visionToggle.set(Boolean(config && config.vision_enabled));
    autoReviewToggle.set(Boolean(config && config.auto_review_new));
    paintDefaultPrompt(config && config.default_system_prompt);
    apiUrlInput.value = (config && config.api_url) || '';
    formatSelect.value = (config && config.api_format) || 'openai';
    modelInput.value = (config && config.model) || '';
    reasoningSelect.value = (config && config.reasoning_effort) || 'medium';
    priceInInput.value = config && config.price_in !== undefined && config.price_in !== null ? String(config.price_in) : '';
    priceOutInput.value = config && config.price_out !== undefined && config.price_out !== null ? String(config.price_out) : '';
    priceCacheInput.value = config && config.price_cache !== undefined && config.price_cache !== null ? String(config.price_cache) : '0';
    templateInput.value = (config && (config.request_template || config.template)) || '';
    systemPromptInput.value = typeof (config && config.system_prompt) === 'string' ? config.system_prompt : '';
    syncPromptCount();
    const masked = String((config && config.api_key_masked) || '').trim();
    keyMasked.textContent = masked || '未设置';
    clearKeyFlag = false;
    syncFormatVisibility();
  }

  enableButton.addEventListener('click', () => {
    const next = !(state.config && state.config.enabled);
    state.config = Object.assign({}, state.config || {}, { enabled: next });
    paintConfig(state.config);
  });

  /** 组装 PUT body：api_key 留空 = 不改，清空标记 = null */
  function collectSettings() {
    const payload = {
      enabled: Boolean(state.config && state.config.enabled),
      api_url: apiUrlInput.value.trim(),
      api_format: formatSelect.value,
      model: modelInput.value.trim(),
      reasoning_effort: reasoningSelect.value,
      price_in: Number(priceInInput.value) || 0,
      price_out: Number(priceOutInput.value) || 0,
      price_cache: Number(priceCacheInput.value) || 0,
      request_template: templateInput.value,
      system_prompt: systemPromptInput.value,
      vision_enabled: visionToggle.isOn(),
      auto_review_new: autoReviewToggle.isOn()
    };
    const key = String(keyInput.value || '').trim();
    if (clearKeyFlag) payload.api_key = null;
    else if (key) payload.api_key = key;
    return payload;
  }

  async function saveSettings() {
    saveButton.disabled = true;
    try {
      const data = await api.put('/api/moderation/settings', collectSettings());
      // 后端 PUT 返回 { settings }，必须解包，否则 paintConfig 拿不到 api_key_masked → 永远显示「未设置」
      paintConfig((data && data.settings) || data || collectSettings());
      keyInput.value = '';
      state.keyEditing = false;
      keyEditBox.hidden = true;
      changeKeyButton.textContent = '更换密钥';
      toastSuccess('审核配置已保存');
    } catch (error) {
      reportError(error, '保存审核配置失败');
    } finally {
      saveButton.disabled = false;
    }
  }

  async function testConnection() {
    testResultLine.textContent = '正在测试…';
    testButton.disabled = true;
    try {
      const data = await api.post('/api/moderation/test', {});
      const latency = Number(data && data.latencyMs);
      const verdict = data && data.verdict ? String(data.verdict) : '—';
      const tokens = data && data.tokens ? Number(data.tokens) : 0;
      const skipped = Boolean(data && (data.skipped || verdict === 'skipped'));
      const failed = data && data.ok === false;

      if (skipped) {
        // 没启用/没配置时后端不会真的发请求，不能提示「连接正常」
        const skipReason = (data && data.skipReason) || '';
        const tip = skipReason === 'disabled'
          ? 'AI 审核当前是「未启用」状态，先点上面的启用按钮再测试'
          : '未配置 API 地址或密钥，请填写后点「保存配置」再测试';
        testResultLine.textContent = '未执行测试：' + tip;
        toastWarn(skipReason === 'disabled' ? 'AI 审核未启用，测试已跳过' : '未配置 API，测试已跳过');
      } else if (failed) {
        const reason = data && data.reason ? String(data.reason) : '请检查地址、密钥与模型名';
        testResultLine.textContent = '测试失败：' + reason;
        toastError('测试失败：' + reason);
      } else {
        testResultLine.textContent = '连接正常 · 耗时 ' + (Number.isFinite(latency) ? Math.round(latency) + ' ms' : '—')
          + ' · 判定 ' + verdict + (tokens ? ' · tokens ' + tokens : '');
        toastSuccess('连接正常 · 判定 ' + verdict);
      }
    } catch (error) {
      testResultLine.textContent = '测试失败：' + (error && error.message ? String(error.message) : '未知错误');
      toastError(error && error.message ? String(error.message) : '测试失败');
    } finally {
      testButton.disabled = false;
    }
  }

  /* ---------------- 用量卡 ---------------- */

  const usageSlot = node('div');
  const usageCard = node('div', { class: 'panel' }, [
    node('div', { class: 'panel-title' }, '调用用量'),
    usageSlot
  ]);

  function paintUsage(usage) {
    state.usage = usage;
    clear(usageSlot);
    if (!usage) {
      usageSlot.appendChild(emptyState('审核服务未配置', { icon: '🛡' }));
      return;
    }
    const today = usage.today || {};
    const grid = node('div', { class: 'admin-grid' }, [
      cell('今日调用', Number(today.calls) || 0),
      cell('输入 tokens', Number(today.tokens_in) || 0),
      cell('缓存命中 tokens', Number(today.tokens_cached) || 0),
      cell('输出 tokens', Number(today.tokens_out) || 0),
      cell('估算费用（元）', formatMoney(today.cost)),
      cell('失败次数', Number(today.errors) || 0)
    ]);
    usageSlot.appendChild(grid);
    const daily = Array.isArray(usage.daily) ? usage.daily : [];
    const max = daily.reduce((acc, item) => Math.max(acc, Number(item.calls) || 0), 0) || 1;
    const bars = node('div', { class: 'mod-bar', style: 'margin-top:var(--space-3)' });
    daily.forEach((item) => {
      const calls = Number(item.calls) || 0;
      const height = Math.max(4, Math.round((calls / max) * 64));
      bars.appendChild(node('div', { class: 'flex-wrap', style: 'flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:center;gap:4px' }, [
        node('div', {
          style: 'width:100%;max-width:28px;height:' + height + 'px;background:var(--c-primary);border-radius:var(--radius-xs) 2px 0 0',
          title: String(item.day || '') + ' · ' + calls + ' 次 · 缓存 ' + (Number(item.tokens_cached) || 0) + ' tokens · ' + formatMoney(item.cost) + ' 元'
        }),
        node('div', { class: 'text-muted', style: 'font-size:10px;white-space:nowrap' }, String(item.day || '').slice(5))
      ]));
    });
    usageSlot.appendChild(bars);
    const totalCalls = daily.reduce((acc, item) => acc + (Number(item.calls) || 0), 0);
    const totalCost = daily.reduce((acc, item) => acc + (Number(item.cost) || 0), 0);
    const totalCached = daily.reduce((acc, item) => acc + (Number(item.tokens_cached) || 0), 0);
    usageSlot.appendChild(node('div', { class: 'form-hint' },
      '最近 7 天合计：' + totalCalls + ' 次 · 缓存命中 ' + totalCached + ' tokens · ' + formatMoney(totalCost) + ' 元'));
  }

  /* ---------------- 待审队列 ---------------- */

  const queueSlot = node('div');
  const queueCard = node('div', { class: 'panel' }, [
    node('div', { class: 'panel-title' }, '待审队列'),
    queueSlot
  ]);

  function buildQueueRow(item) {
    const score = Number(item.score) || 0;
    const expanded = node('div', { class: 'text-muted', style: 'display:none;margin-top:6px;white-space:pre-wrap;word-break:break-word' }, String(item.content || '（无内容）'));
    const row = node('div', { class: 'card mt-2' }, [
      node('div', { class: 'card-body' }, [
        node('div', { class: 'flex flex-wrap gap-1' }, [
          node('span', { class: 'badge badge-code' }, targetLabel(item.target_type)),
          node('span', { class: 'text-muted', style: 'font-size:12px' }, String(item.user && item.user.code || '') + ' ' + String(item.user && item.user.nickname || '')),
          node('span', { style: 'margin-left:auto;font-weight:700;font-size:12px;color:' + riskColor(score) }, '风险 ' + riskText(score))
        ]),
        node('div', { class: 'text-muted', style: 'margin-top:4px;font-size:12px' }, String(item.reason || '（无原因）')),
        expanded
      ])
    ]);
    row.style.cursor = 'pointer';
    row.addEventListener('click', (event) => {
      if (event.target.closest('button')) return;
      expanded.style.display = expanded.style.display === 'none' ? 'block' : 'none';
    });
    // 跳转入口：帖子/评论 → 原帖；昵称/头像 → 该用户主页
    const jumpTarget = (() => {
      const type = String(item.target_type || '');
      const postId = item.post_id || (type === 'post' ? item.target_id : null);
      if ((type === 'post' || type === 'comment') && postId) return { label: '查看原帖', href: '/post/' + postId };
      const code = String(item.user && item.user.code || '');
      if (code) return { label: '查看用户主页', href: '/u/' + encodeURIComponent(code) };
      return null;
    })();

    const actions = node('div', { class: 'action-group', style: 'margin-top:8px' }, [
      jumpTarget ? actionButton(jumpTarget.label, {
        variant: 'ghost',
        onClick: () => navigate(jumpTarget.href)
      }) : null,
      actionButton('通过', { onClick: () => { void reviewQueue(item, 'approve'); } }),
      actionButton('拒绝', { variant: 'danger', onClick: () => { void reviewQueue(item, 'reject'); } })
    ].filter(Boolean));
    row.querySelector('.card-body').appendChild(actions);
    return row;
  }

  function paintQueue() {
    clear(queueSlot);
    const chips = node('div', { class: 'flex flex-wrap gap-1' });
    QUEUE_STATUS.forEach((status) => {
      const active = status.value === state.queue.status;
      const chipButton = node('button', { class: 'chip' + (active ? ' is-active' : ''), type: 'button' }, status.label);
      chipButton.addEventListener('click', () => {
        if (state.queue.status === status.value) return;
        state.queue.status = status.value;
        void loadQueue();
      });
      chips.appendChild(chipButton);
    });
    queueSlot.appendChild(chips);
    if (!state.queue.ready) {
      queueSlot.appendChild(emptyState('审核服务未配置', { icon: '🛡' }));
      return;
    }
    const items = state.queue.items || [];
    queueSlot.appendChild(node('div', { class: 'form-hint' }, '共 ' + (Number(state.queue.total) || items.length) + ' 条'));
    if (!items.length) {
      queueSlot.appendChild(emptyState('该状态下没有待审内容', { icon: '✓' }));
      return;
    }
    items.forEach((item) => queueSlot.appendChild(buildQueueRow(item)));
  }

  async function reviewQueue(item, action) {
    try {
      await api.post('/api/moderation/queue/' + item.id + '/' + action, {});
      toastSuccess(action === 'approve' ? '已通过' : '已拒绝');
      notifyAdminTodoChanged({ refresh: true });
      await loadQueue();
    } catch (error) {
      reportError(error, action === 'approve' ? '通过失败' : '拒绝失败');
    }
  }

  async function loadQueue() {
    const requestedStatus = state.queue.status;
    clear(queueSlot);
    queueSlot.appendChild(skeletonCards(1));
    try {
      const data = await apiGet('/api/moderation/queue?status=' + encodeURIComponent(requestedStatus) + '&page=1&pageSize=20');
      if (requestedStatus !== state.queue.status) return;
      state.queue.items = (data && data.items) || [];
      state.queue.total = Number(data && data.total) || state.queue.items.length;
      state.queue.ready = true;
    } catch (error) {
      if (requestedStatus !== state.queue.status) return;
      state.queue.items = [];
      state.queue.total = 0;
      state.queue.ready = false;
    }
    paintQueue();
    // 仅在「待处理」列表时同步红点计数（避免把已通过/已拒绝数量误写到待办红点）
    if (requestedStatus === 'pending') {
      try {
        setTabCount('moderation', state.queue.total);
      } catch (error) {
        /* 标签页不在 DOM 时忽略 */
      }
    }
  }

  /* ---------------- 组装 ---------------- */

  body.appendChild(configCard);
  body.appendChild(usageCard);
  body.appendChild(queueCard);

  const [settings, usage] = await Promise.all([
    apiGet('/api/moderation/settings').catch(() => null),
    apiGet('/api/moderation/usage?days=7').catch(() => null)
  ]);
  // 后端 GET 返回 { settings: {...} }，需解包后再回填，否则所有字段都读不到
  const settingsData = settings && settings.settings ? settings.settings : settings;
  renderConfigForm(!settingsData);
  if (settingsData) paintConfig(settingsData);
  else paintConfig({ enabled: false, api_format: 'openai', reasoning_effort: 'medium' });
  paintUsage(usage);
  queueSlot.appendChild(skeletonCards(1));
  await loadQueue();
  return card;
}
