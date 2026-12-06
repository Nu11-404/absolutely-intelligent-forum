/**
 * public/js/api/client.js
 * 统一接口客户端：fetch / XHR 封装、ApiError、顶部进度条联动。
 * 约定：
 *   - 自动携带 Cookie（credentials: 'include'）
 *   - 成功响应统一解包 payload.data 后返回
 *   - 非 2xx → 抛 ApiError（含 status / code / details）
 *   - 网络异常 → ApiError(status=0, message='网络异常，请检查连接')
 *   - 不做自动跳转 / 自动提示，由调用方决定（视图内使用 toastError）
 */

/** 接口异常 */
export class ApiError extends Error {
  constructor(message, options = {}) {
    super(message || '请求失败');
    this.name = 'ApiError';
    this.status = typeof options.status === 'number' ? options.status : 0;
    this.code = options.code || 'ERROR';
    this.details = options.details === undefined ? null : options.details;
  }
}

let loadingHandler = null;
let activeCount = 0;

/** 注册顶部进度条回调：fn(active:boolean)；返回解绑函数 */
export function setLoadingHandler(fn) {
  loadingHandler = typeof fn === 'function' ? fn : null;
  if (loadingHandler) {
    try {
      loadingHandler(activeCount > 0);
    } catch (error) {
      console.error('[api] loadingHandler 执行失败:', error);
    }
  }
  return () => {
    loadingHandler = null;
  };
}

function notifyLoading(delta) {
  activeCount = Math.max(0, activeCount + delta);
  if (!loadingHandler) return;
  try {
    loadingHandler(activeCount > 0);
  } catch (error) {
    console.error('[api] loadingHandler 执行失败:', error);
  }
}

function isFormData(value) {
  return typeof FormData !== 'undefined' && value instanceof FormData;
}

/** 组装请求体：对象 JSON 序列化，FormData/Blob/字符串原样透传 */
function applyBody(init, body) {
  if (body === undefined || body === null) return init;
  if (isFormData(body)) {
    init.body = body;
    return init;
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    init.body = body;
    return init;
  }
  if (typeof body === 'string') {
    init.body = body;
    init.headers['content-type'] = init.headers['content-type'] || 'text/plain;charset=UTF-8';
    return init;
  }
  init.headers['content-type'] = init.headers['content-type'] || 'application/json;charset=UTF-8';
  init.body = JSON.stringify(body);
  return init;
}

/** 解析响应：解包 data，非 2xx 抛 ApiError */
async function parsePayload(response) {
  const status = response.status;
  let text = '';
  try {
    text = await response.text();
  } catch (error) {
    text = '';
  }
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch (error) {
      payload = null;
    }
  }
  if (status < 200 || status >= 300) {
    const info = (payload && payload.error) || {};
    throw new ApiError(info.message || '请求失败（HTTP ' + status + '）', {
      status,
      code: info.code || 'HTTP_ERROR',
      details: info.details === undefined ? null : info.details
    });
  }
  if (status === 204) return null;
  if (payload && typeof payload === 'object' && Object.prototype.hasOwnProperty.call(payload, 'success')) {
    if (payload.success === false) {
      const info = payload.error || {};
      throw new ApiError(info.message || '请求失败', {
        status,
        code: info.code || 'ERROR',
        details: info.details === undefined ? null : info.details
      });
    }
    return payload.data === undefined ? null : payload.data;
  }
  return payload === null ? text : payload;
}

/** 核心请求 */
async function request(method, path, body, options = {}) {
  const opts = options || {};
  const init = {
    method,
    credentials: 'include',
    headers: Object.assign({ accept: 'application/json' }, opts.headers || {})
  };
  applyBody(init, body);
  if (opts.signal) init.signal = opts.signal;
  if (!init.signal && typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 && typeof AbortController !== 'undefined') {
    const controller = new AbortController();
    init.signal = controller.signal;
    setTimeout(() => controller.abort(), opts.timeoutMs);
  }
  notifyLoading(1);
  try {
    let response;
    try {
      response = await fetch(path, init);
    } catch (networkError) {
      if (networkError && networkError.name === 'AbortError') {
        throw new ApiError('请求超时或已被取消', { status: 0, code: 'ABORTED' });
      }
      throw new ApiError('网络异常，请检查连接', { status: 0, code: 'NETWORK_ERROR' });
    }
    return await parsePayload(response);
  } finally {
    notifyLoading(-1);
  }
}

/** XHR 上传（支持进度回调） */
function uploadRequest(path, formData, options = {}) {
  const opts = options || {};
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  return new Promise((resolve, reject) => {
    if (typeof XMLHttpRequest === 'undefined') {
      reject(new ApiError('当前环境不支持文件上传', { status: 0, code: 'XHR_UNAVAILABLE' }));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('accept', 'application/json');
    if (onProgress && xhr.upload) {
      xhr.upload.addEventListener('progress', (event) => {
        if (!event.lengthComputable || !event.total) return;
        onProgress(Math.max(0, Math.min(100, Math.round((event.loaded / event.total) * 100))), event);
      });
    }
    xhr.addEventListener('load', () => {
      let payload = null;
      if (xhr.responseText) {
        try {
          payload = JSON.parse(xhr.responseText);
        } catch (error) {
          payload = null;
        }
      }
      const info = (payload && payload.error) || {};
      if (xhr.status >= 200 && xhr.status < 300 && !(payload && payload.success === false)) {
        resolve(payload && Object.prototype.hasOwnProperty.call(payload, 'data') ? payload.data : payload);
        return;
      }
      reject(new ApiError(info.message || '上传失败（HTTP ' + xhr.status + '）', {
        status: xhr.status,
        code: info.code || 'UPLOAD_FAILED',
        details: info.details === undefined ? null : info.details
      }));
    });
    xhr.addEventListener('error', () => {
      reject(new ApiError('网络异常，请检查连接', { status: 0, code: 'NETWORK_ERROR' }));
    });
    xhr.addEventListener('abort', () => {
      reject(new ApiError('上传已取消', { status: 0, code: 'ABORTED' }));
    });
    xhr.addEventListener('loadend', () => notifyLoading(-1));
    notifyLoading(1);
    xhr.send(formData);
  });
}

/** 接口集合 */
export const api = {
  /** GET，返回 payload.data */
  get(path, options = {}) {
    return request('GET', path, undefined, options);
  },
  /** POST，body 为对象则 JSON 序列化，返回 payload.data */
  post(path, body = null, options = {}) {
    return request('POST', path, body, options);
  },
  /** PATCH */
  patch(path, body = null, options = {}) {
    return request('PATCH', path, body, options);
  },
  /** PUT */
  put(path, body = null, options = {}) {
    return request('PUT', path, body, options);
  },
  /** DELETE */
  del(path, options = {}) {
    return request('DELETE', path, undefined, options);
  },
  /** 表单上传（XHR，支持 onProgress(percent)） */
  upload(path, formData, options = {}) {
    return uploadRequest(path, formData, options);
  },
  /** 原始 Response（状态码由调用方自己判断，不做解包） */
  async raw(path, options = {}) {
    const opts = options || {};
    const init = {
      method: opts.method || 'GET',
      credentials: 'include',
      headers: Object.assign({}, opts.headers || {})
    };
    applyBody(init, opts.body);
    if (opts.signal) init.signal = opts.signal;
    notifyLoading(1);
    try {
      try {
        return await fetch(path, init);
      } catch (networkError) {
        throw new ApiError('网络异常，请检查连接', { status: 0, code: 'NETWORK_ERROR' });
      }
    } finally {
      notifyLoading(-1);
    }
  }
};
