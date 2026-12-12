/**
 * public/js/components/appearanceModal.js
 * 全局外观与自定义 CSS（Obsidian 风格片段）设置弹窗。
 * 复用 modalCore.js，自动适配 V5 纸墨专栏与经典蓝白双主题；访客与登录用户均可使用。
 */

import { el, clear, debounce } from '../utils/dom.js';
import { api } from '../api/client.js';
import { compressImageFile } from '../utils/media.js';
import { openModal } from './modalCore.js';
import { toastSuccess, toastError } from './toast.js';
import {
  COLOR_SCHEMES, CSS_SNIPPET_TEMPLATES, getColorScheme, setColorScheme,
  loadCustomAppearance, saveCustomAppearance, defaultCustomAppearance, isSafeMode
} from '../utils/appearance.js';

function makeSnippetId() {
  return 'snip_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
}

/** 打开「外观与自定义 CSS」弹窗 */
export function openAppearanceModal({ isLoggedIn = false } = {}) {
  let cfg = loadCustomAppearance();
  let activeScheme = getColorScheme();
  let activeSnippetId = cfg.snippets.length ? cfg.snippets[0].id : null;

  const root = el('div', { class: 'aif-appear-studio' });

  const persistNow = () => {
    cfg = saveCustomAppearance(cfg);
  };
  const persistDebounced = debounce(persistNow, 200);

  // 1. 安全模式提示条
  if (isSafeMode()) {
    root.appendChild(el('div', { class: 'aif-appear-safe-banner' },
      '🛡 当前处于安全模式（?safemode=1），自定义 CSS 已暂时停用。你可以在下方排查或关闭有问题的片段。'));
  }

  // 2. 配色方案（基础方案）
  const schemeGrid = el('div', { class: 'aif-scheme-grid' });
  const renderSchemes = () => {
    clear(schemeGrid);
    COLOR_SCHEMES.forEach((sc) => {
      const btn = el('button', {
        type: 'button',
        class: 'aif-scheme-card' + (activeScheme === sc.id ? ' is-active' : ''),
        'aria-pressed': String(activeScheme === sc.id),
        dataset: { schemeId: sc.id },
        onClick: () => {
          activeScheme = sc.id;
          setColorScheme(sc.id);
          renderSchemes();
          toastSuccess('已切换为「' + sc.label + '」');
        }
      }, [
        el('span', { class: 'aif-scheme-swatch', dataset: { swatch: sc.id } }, sc.icon),
        el('span', { class: 'aif-scheme-meta' }, [
          el('strong', { class: 'aif-scheme-name' }, sc.label),
          el('span', { class: 'aif-scheme-desc' }, sc.desc)
        ])
      ]);
      schemeGrid.appendChild(btn);
    });
  };
  renderSchemes();

  root.appendChild(el('section', { class: 'aif-appear-section' }, [
    el('h4', { class: 'aif-appear-heading' }, '🎨 配色与护眼模式'),
    schemeGrid
  ]));

  // 3. 快捷视觉自定义（背景色 / 背景图 / 字号 / 对比度）
  const customMasterCheck = el('input', { type: 'checkbox', id: 'aif-custom-enabled' });
  customMasterCheck.checked = Boolean(cfg.enabled);
  customMasterCheck.addEventListener('change', () => {
    cfg.enabled = customMasterCheck.checked;
    persistNow();
    toastSuccess(cfg.enabled ? '已启用自定义外观与 CSS' : '已暂停所有自定义外观与 CSS');
  });

  const bgColorText = el('input', {
    class: 'input',
    type: 'text',
    id: 'aif-custom-bgcolor',
    placeholder: '留空使用主题默认，如 #161b22',
    value: cfg.bgColor || ''
  });
  const bgColorPicker = el('input', {
    type: 'color',
    class: 'aif-color-swatch-input',
    'aria-label': '选择全局背景色',
    value: /^#[0-9a-fA-F]{6}$/.test(cfg.bgColor) ? cfg.bgColor : '#161b22'
  });
  bgColorPicker.addEventListener('input', () => {
    bgColorText.value = bgColorPicker.value;
    cfg.bgColor = bgColorPicker.value;
    persistDebounced();
  });
  bgColorText.addEventListener('input', () => {
    cfg.bgColor = bgColorText.value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(cfg.bgColor)) bgColorPicker.value = cfg.bgColor;
    persistDebounced();
  });
  const bgColorClear = el('button', {
    type: 'button',
    class: 'btn btn-ghost btn-sm',
    onClick: () => {
      bgColorText.value = '';
      cfg.bgColor = '';
      persistNow();
    }
  }, '清除');

  const bgImgInput = el('input', {
    class: 'input',
    type: 'text',
    id: 'aif-custom-bgimage',
    placeholder: '粘贴图片 URL 或点击上传作为全站背景图',
    value: cfg.bgImage || ''
  });
  bgImgInput.addEventListener('input', () => {
    cfg.bgImage = bgImgInput.value.trim();
    persistDebounced();
  });

  const bgImgFile = el('input', { type: 'file', accept: 'image/*', class: 'hidden' });
  const bgImgUploadBtn = el('button', {
    type: 'button',
    class: 'btn btn-soft btn-sm',
    title: isLoggedIn ? '上传本地图片作为背景' : '登录后支持直接上传图片',
    onClick: () => {
      if (!isLoggedIn) {
        toastError('请先登录后再上传本地背景图，或直接粘贴图片链接');
        return;
      }
      bgImgFile.click();
    }
  }, '上传背景图');
  bgImgFile.addEventListener('change', async () => {
    const file = (bgImgFile.files || [])[0];
    bgImgFile.value = '';
    if (!file) return;
    bgImgUploadBtn.disabled = true;
    bgImgUploadBtn.textContent = '上传中…';
    try {
      const comp = await compressImageFile(file, { maxSize: 1920, quality: 0.82, maxBytes: 1024 * 1024 });
      const fd = new FormData();
      fd.append('file', comp.file);
      const data = await api.upload('/api/upload/photo', fd);
      if (data && data.url) {
        bgImgInput.value = data.url;
        cfg.bgImage = data.url;
        persistNow();
        toastSuccess('全站背景图已应用');
      }
    } catch (err) {
      toastError((err && err.message) || '背景图上传失败');
    } finally {
      bgImgUploadBtn.disabled = false;
      bgImgUploadBtn.textContent = '上传背景图';
    }
  });
  const bgImgClear = el('button', {
    type: 'button',
    class: 'btn btn-ghost btn-sm',
    onClick: () => {
      bgImgInput.value = '';
      cfg.bgImage = '';
      persistNow();
    }
  }, '清除');

  const overlayLabel = el('span', { class: 'aif-appear-val' }, Math.round(cfg.bgOverlay * 100) + '%');
  const overlayRange = el('input', {
    type: 'range', min: '0', max: '95', step: '5',
    value: String(Math.round(cfg.bgOverlay * 100))
  });
  overlayRange.addEventListener('input', () => {
    cfg.bgOverlay = Number(overlayRange.value) / 100;
    overlayLabel.textContent = overlayRange.value + '%';
    persistDebounced();
  });

  const fontLabel = el('span', { class: 'aif-appear-val' }, cfg.fontScale + '%');
  const fontRange = el('input', {
    type: 'range', min: '85', max: '125', step: '5',
    value: String(cfg.fontScale)
  });
  fontRange.addEventListener('input', () => {
    cfg.fontScale = Number(fontRange.value);
    fontLabel.textContent = cfg.fontScale + '%';
    persistDebounced();
  });

  const contrastSelect = el('select', { class: 'select', id: 'aif-custom-contrast' }, [
    el('option', { value: 'soft', selected: cfg.contrast === 'soft' }, '柔和护眼'),
    el('option', { value: 'normal', selected: cfg.contrast === 'normal' }, '标准对比度'),
    el('option', { value: 'high', selected: cfg.contrast === 'high' }, '高对比清晰')
  ]);
  contrastSelect.addEventListener('change', () => {
    cfg.contrast = contrastSelect.value;
    persistNow();
  });

  root.appendChild(el('section', { class: 'aif-appear-section' }, [
    el('div', { class: 'aif-appear-row-between' }, [
      el('h4', { class: 'aif-appear-heading', style: 'margin:0' }, '🎛 自定义背景与文字对比度'),
      el('label', { class: 'aif-appear-toggle' }, [customMasterCheck, el('span', null, '启用自定义外观')])
    ]),
    el('div', { class: 'aif-appear-grid' }, [
      el('div', { class: 'aif-appear-field' }, [
        el('label', { class: 'form-label' }, '全局背景色'),
        el('div', { class: 'aif-appear-inline' }, [bgColorPicker, bgColorText, bgColorClear])
      ]),
      el('div', { class: 'aif-appear-field' }, [
        el('label', { class: 'form-label' }, '字体对比度'),
        contrastSelect
      ]),
      el('div', { class: 'aif-appear-field aif-appear-full' }, [
        el('label', { class: 'form-label' }, '全局背景图'),
        el('div', { class: 'aif-appear-inline' }, [bgImgInput, bgImgFile, bgImgUploadBtn, bgImgClear])
      ]),
      el('div', { class: 'aif-appear-field' }, [
        el('div', { class: 'aif-appear-row-between' }, [
          el('label', { class: 'form-label', style: 'margin:0' }, '背景遮罩浓度（防文字看不清）'),
          overlayLabel
        ]),
        overlayRange
      ]),
      el('div', { class: 'aif-appear-field' }, [
        el('div', { class: 'aif-appear-row-between' }, [
          el('label', { class: 'form-label', style: 'margin:0' }, '全站字号缩放'),
          fontLabel
        ]),
        fontRange
      ])
    ])
  ]));

  // 4. Obsidian 风格 CSS 片段编辑器
  const snippetListEl = el('div', { class: 'aif-snippet-list' });
  const snippetNameInput = el('input', {
    class: 'input', type: 'text', id: 'aif-snippet-name', placeholder: '片段名称（如：暗夜护眼增强）', maxlength: '40'
  });
  const snippetCodeInput = el('textarea', {
    class: 'textarea aif-css-editor',
    id: 'aif-snippet-code',
    rows: '7',
    spellcheck: 'false',
    placeholder: '/* 输入自定义 CSS，修改实时生效，仅作用于本地浏览器。\n   如样式异常，可在网址后加 ?safemode=1 临时关闭 */\nbody {\n  \n}'
  });
  const snippetEditorWrap = el('div', { class: 'aif-snippet-editor' });
  const snippetHint = el('div', { class: 'form-hint' },
    '提示：类似 Obsidian CSS 片段，支持创建多个片段并单独开关；如误写导致界面错乱，可随时访问 ?safemode=1 恢复。');

  const getActiveSnippet = () => cfg.snippets.find((s) => s.id === activeSnippetId) || null;

  const renderSnippets = () => {
    clear(snippetListEl);
    if (!cfg.snippets.length) {
      snippetListEl.appendChild(el('div', { class: 'aif-snippet-empty' }, '暂无 CSS 片段，可点击「＋ 新建片段」或下方示例模板快速开始'));
    } else {
      cfg.snippets.forEach((snip) => {
        const chk = el('input', { type: 'checkbox', 'aria-label': '启用 ' + snip.name });
        chk.checked = Boolean(snip.enabled);
        chk.addEventListener('click', (e) => e.stopPropagation());
        chk.addEventListener('change', () => {
          snip.enabled = chk.checked;
          persistNow();
        });
        const delBtn = el('button', {
          type: 'button',
          class: 'btn btn-ghost btn-xs',
          'aria-label': '删除片段',
          onClick: (e) => {
            e.stopPropagation();
            cfg.snippets = cfg.snippets.filter((x) => x.id !== snip.id);
            if (activeSnippetId === snip.id) activeSnippetId = cfg.snippets[0] ? cfg.snippets[0].id : null;
            persistNow();
            renderSnippets();
          }
        }, '删除');
        const row = el('div', {
          class: 'aif-snippet-item' + (snip.id === activeSnippetId ? ' is-selected' : ''),
          onClick: () => {
            activeSnippetId = snip.id;
            renderSnippets();
          }
        }, [
          el('label', { class: 'aif-snippet-check' }, [chk]),
          el('span', { class: 'aif-snippet-title' }, snip.name || '未命名片段'),
          delBtn
        ]);
        snippetListEl.appendChild(row);
      });
    }
    const active = getActiveSnippet();
    snippetEditorWrap.hidden = !active;
    if (active) {
      snippetNameInput.value = active.name || '';
      snippetCodeInput.value = active.code || '';
    }
  };

  snippetNameInput.addEventListener('input', () => {
    const active = getActiveSnippet();
    if (!active) return;
    active.name = snippetNameInput.value.slice(0, 40);
    const titleEl = snippetListEl.querySelector('.aif-snippet-item.is-selected .aif-snippet-title');
    if (titleEl) titleEl.textContent = active.name || '未命名片段';
    persistDebounced();
  });

  snippetCodeInput.addEventListener('input', () => {
    const active = getActiveSnippet();
    if (!active) return;
    active.code = snippetCodeInput.value.slice(0, 20000);
    persistDebounced();
  });

  const addSnippet = (name = '', code = '') => {
    const snip = {
      id: makeSnippetId(),
      name: name || ('CSS 片段 ' + (cfg.snippets.length + 1)),
      enabled: true,
      code: code || ''
    };
    cfg.snippets.push(snip);
    activeSnippetId = snip.id;
    cfg.enabled = true;
    customMasterCheck.checked = true;
    persistNow();
    renderSnippets();
    snippetCodeInput.focus();
  };

  snippetEditorWrap.appendChild(el('div', { class: 'aif-appear-field' }, [
    el('label', { class: 'form-label' }, '片段名称'),
    snippetNameInput
  ]));
  snippetEditorWrap.appendChild(el('div', { class: 'aif-appear-field' }, [
    el('label', { class: 'form-label' }, 'CSS 代码（实时注入）'),
    snippetCodeInput
  ]));

  const templateRow = el('div', { class: 'aif-appear-templates' }, [
    el('span', { class: 'form-hint' }, '示例模板：'),
    ...CSS_SNIPPET_TEMPLATES.map((tpl) => el('button', {
      type: 'button',
      class: 'btn btn-ghost btn-xs',
      onClick: () => {
        addSnippet(tpl.name, tpl.code);
        toastSuccess('已添加示例片段「' + tpl.name + '」');
      }
    }, '＋ ' + tpl.name))
  ]);

  root.appendChild(el('section', { class: 'aif-appear-section' }, [
    el('div', { class: 'aif-appear-row-between' }, [
      el('h4', { class: 'aif-appear-heading', style: 'margin:0' }, '🧩 自定义 CSS 片段（Custom CSS）'),
      el('button', {
        type: 'button',
        class: 'btn btn-primary btn-xs',
        id: 'aif-add-snippet-btn',
        onClick: () => addSnippet()
      }, '＋ 新建片段')
    ]),
    templateRow,
    snippetListEl,
    snippetEditorWrap,
    snippetHint
  ]));

  renderSnippets();

  let handle = null;
  const resetAllBtn = el('button', {
    type: 'button',
    class: 'btn btn-ghost btn-sm',
    id: 'aif-reset-appearance-btn',
    onClick: () => {
      activeScheme = 'light';
      setColorScheme('light');
      cfg = saveCustomAppearance(defaultCustomAppearance());
      activeSnippetId = null;
      customMasterCheck.checked = true;
      bgColorText.value = '';
      bgImgInput.value = '';
      overlayRange.value = '72';
      overlayLabel.textContent = '72%';
      fontRange.value = '100';
      fontLabel.textContent = '100%';
      contrastSelect.value = 'normal';
      renderSchemes();
      renderSnippets();
      toastSuccess('已恢复默认浅色外观并清空自定义样式');
    }
  }, '↺ 恢复默认外观');

  const doneBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary btn-sm',
    onClick: () => {
      persistNow();
      if (handle) handle.close();
    }
  }, '完成');

  handle = openModal({
    title: '外观、深色模式与自定义 CSS',
    body: root,
    footer: el('div', { class: 'aif-appear-foot' }, [resetAllBtn, doneBtn]),
    size: 'lg',
    onClose: () => persistNow()
  });
  return handle;
}
