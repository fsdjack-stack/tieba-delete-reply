// ==UserScript==
// @name         百度贴吧批量删除我的回复贴
// @namespace    https://github.com/SuyaPetit/baidudeleteapost
// @version      2.0.0
// @description  自动批量删除百度贴吧中自己发布的回复贴（包含楼中楼回复），支持预演、条数上限、自动翻页与失败重试
// @author       MiMoCode
// @match        *://tieba.baidu.com/*
// @grant        GM_addStyle
// @grant        GM_xmlhttpRequest
// @connect      tieba.baidu.com
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // ==================== 配置 ====================
  const CFG = {
    replyListUrl: 'https://tieba.baidu.com/i/i/my_reply?pn=', // 我的回复列表
    deleteUrl: 'https://tieba.baidu.com/f/commit/post/delete', // 删帖接口
    tbsUrl: 'https://tieba.baidu.com/dc/common/tbs',           // 备用 tbs
    metaTTL: 5 * 60 * 1000,   // 帖子元信息（tbs/kw/fid）缓存时间
    delayMin: 1200,           // 单条删除间隔（毫秒）
    delayMax: 2200,
    pageDelay: 500,           // 翻页间隔
  };

  // ==================== 样式 ====================
  GM_addStyle(`
    #tad-fab {
      position: fixed; right: 24px; bottom: 24px; z-index: 99999;
      width: 52px; height: 52px; border-radius: 50%;
      background: #e74c3c; color: #fff; border: none; font-size: 24px;
      cursor: pointer; box-shadow: 0 4px 12px rgba(0,0,0,.3);
      transition: transform .2s; display: flex; align-items: center; justify-content: center;
    }
    #tad-fab:hover { transform: scale(1.1); }

    #tad-panel {
      position: fixed; right: 24px; bottom: 90px; z-index: 99999;
      width: 400px; max-height: 540px; background: #1e1e2e; color: #cdd6f4;
      border-radius: 12px; box-shadow: 0 8px 32px rgba(0,0,0,.5);
      display: none; flex-direction: column;
      font-family: -apple-system, "Microsoft YaHei", sans-serif; font-size: 13px; overflow: hidden;
    }
    #tad-panel.open { display: flex; }

    #tad-header {
      padding: 14px 16px; background: #313244; font-size: 15px; font-weight: 600;
      display: flex; justify-content: space-between; align-items: center;
    }

    #tad-stats {
      padding: 10px 16px; background: #181825; display: flex; gap: 16px; font-size: 12px;
    }
    #tad-stats span { color: #a6adc8; }
    #tad-stats .num { color: #89b4fa; font-weight: 600; margin-left: 4px; }

    #tad-opts {
      padding: 10px 16px 0; display: flex; gap: 14px; align-items: center;
      font-size: 12px; color: #a6adc8; flex-wrap: wrap;
    }
    #tad-opts label { display: flex; align-items: center; gap: 5px; cursor: pointer; }
    #tad-opts input[type="checkbox"] { accent-color: #a6e3a1; cursor: pointer; }
    #tad-opts input[type="number"] {
      width: 54px; padding: 2px 4px; border: 1px solid #45475a; border-radius: 4px;
      background: #181825; color: #cdd6f4; font-size: 12px; text-align: center;
    }

    #tad-tip { padding: 8px 16px 0; font-size: 11px; color: #6c7086; line-height: 1.6; }
    #tad-tip a { color: #89b4fa; text-decoration: none; }
    #tad-tip a:hover { text-decoration: underline; }

    #tad-controls { padding: 10px 16px; display: flex; gap: 8px; }
    #tad-controls button {
      flex: 1; padding: 8px 0; border: none; border-radius: 6px; font-size: 13px;
      cursor: pointer; font-weight: 500; transition: opacity .15s;
    }
    #tad-controls button:hover { opacity: .85; }
    #tad-controls button:disabled { opacity: .4; cursor: not-allowed; }
    #tad-btn-start { background: #a6e3a1; color: #1e1e2e; }
    #tad-btn-stop  { background: #f38ba8; color: #1e1e2e; }
    #tad-btn-clear { background: #45475a; color: #cdd6f4; }

    #tad-log-wrap {
      flex: 1; overflow-y: auto; padding: 8px 16px 12px;
      max-height: 300px; border-top: 1px solid #313244;
    }
    #tad-log { white-space: pre-wrap; word-break: break-all; line-height: 1.6; }
    #tad-log .ok   { color: #a6e3a1; }
    #tad-log .fail { color: #f38ba8; }
    #tad-log .info { color: #89b4fa; }
    #tad-log .warn { color: #f9e2af; }
  `);

  // ==================== 小工具 ====================
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  const pick = (str, re) => {
    const m = re.exec(str || '');
    return m ? m[1] : '';
  };
  const trunc = (s, n = 34) => {
    s = (s || '').replace(/\s+/g, ' ').trim();
    if (!s) return '(空内容)';
    return s.length > n ? s.slice(0, n) + '…' : s;
  };

  // 同源请求优先用 fetch（自动带上 Cookie / Referer），失败时退回 GM_xmlhttpRequest
  async function req({ method = 'GET', url, data = null, timeout = 20000 }) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeout);
      try {
        const opt = { method, credentials: 'include', signal: ctrl.signal, headers: {} };
        if (data) opt.headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
        if (data) opt.body = data;
        const resp = await fetch(url, opt);
        if (/passport\.baidu\.com/i.test(resp.url)) throw new Error('未登录或 Cookie 已过期，请先登录贴吧');
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        return await resp.text();
      } finally {
        clearTimeout(timer);
      }
    } catch (e) {
      if (e && (e.name === 'AbortError' || /HTTP \d+/.test(e.message) || /未登录/.test(e.message))) throw e;
      return gmRequest({ method, url, data, timeout });
    }
  }

  function gmRequest({ method = 'GET', url, data = null, timeout = 20000 }) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method,
        url,
        data,
        headers: data ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {},
        timeout,
        onload(resp) {
          if (resp.finalUrl && /passport\.baidu\.com/i.test(resp.finalUrl)) {
            return reject(new Error('未登录或 Cookie 已过期，请先登录贴吧'));
          }
          if (resp.status >= 400) return reject(new Error('HTTP ' + resp.status));
          resolve(resp.responseText);
        },
        onerror() { reject(new Error('网络请求失败')); },
        ontimeout() { reject(new Error('请求超时')); },
      });
    });
  }

  // ==================== 列表解析 ====================
  /**
   * 把一个「我的回复」条目整理成可删除的数据。
   * 回复链接形如：/p/{tid}?pid={pid}&cid={cid}#{cid}
   *  - cid 为 0 或不存在时，pid 就是该回复所在的楼层帖 pid（普通回复）
   *  - cid 不为 0 时，说明是楼中楼回复，删除时要用 cid 当作 pid
   */
  function buildItem({ href = '', titleHref = '', content = '', title = '', bar = '' }) {
    const h = href || '';
    const tid = pick(h, /\/p\/(\d+)/) || pick(titleHref, /\/p\/(\d+)/);
    if (!tid) return null;

    const pid = pick(h, /[?&]pid=(\d+)/) || pick(titleHref, /[?&]pid=(\d+)/);
    const cid = pick(h, /[?&]cid=(\d+)/) || '0';
    const delPid = cid && cid !== '0' ? cid : pid;
    if (!delPid) return null;

    return {
      tid,
      pid: pid || delPid,
      cid,
      delPid,
      key: tid + '|' + delPid,
      content: (content || '').trim(),
      title: (title || '').trim(),
      bar: (bar || '').trim(),
    };
  }

  function parseReplyList(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const items = [];
    const keys = new Set();
    const push = (o) => {
      if (!o || keys.has(o.key)) return;
      keys.add(o.key);
      items.push(o);
    };

    // 主解析：个人中心「我的回复」条目容器
    let boxes = doc.querySelectorAll('.t_forward');
    if (!boxes.length) boxes = doc.querySelectorAll('.feed_item, .thread_item, li.j_thread_list');

    for (const box of boxes) {
      const titleA = box.querySelector('.thread_title') || box.querySelector('a[href*="/p/"]');
      const replyA = box.querySelector('.for_reply_context') || box.querySelector('.b_reply');
      const forumA = box.querySelector('.common_source_main a[href*="/f?kw="]') || box.querySelector('a[href*="/f?kw="]');

      push(buildItem({
        href: (replyA && replyA.getAttribute('href')) || (titleA && titleA.getAttribute('href')) || '',
        titleHref: titleA ? titleA.getAttribute('href') : '',
        content: (replyA && replyA.textContent) || '',
        title: (titleA && titleA.textContent) || '',
        bar: (forumA && forumA.textContent) || '',
      }));
    }

    // 兜底解析：整页扫描带 pid 的帖子链接
    if (!items.length) {
      for (const a of doc.querySelectorAll('a[href*="/p/"][href*="pid="]')) {
        push(buildItem({ href: a.getAttribute('href'), content: a.textContent }));
      }
    }

    return items;
  }

  async function fetchMyReplies(page) {
    const html = await req({ url: `${CFG.replyListUrl}${page}&_=${Date.now()}` });
    return parseReplyList(html);
  }

  // ==================== 删除逻辑 ====================
  const metaCache = new Map();

  async function getTbsFallback() {
    try {
      const txt = await req({ url: CFG.tbsUrl });
      const json = JSON.parse(txt);
      return json.tbs || '';
    } catch (e) {
      return '';
    }
  }

  // 删帖需要帖子页里的 tbs / 吧名 / fid，取一次缓存 5 分钟
  async function getThreadMeta(tid, force = false) {
    if (!force) {
      const hit = metaCache.get(tid);
      if (hit && Date.now() - hit.at < CFG.metaTTL) return hit.meta;
    }

    const html = await req({ url: `https://tieba.baidu.com/p/${tid}?_=${Date.now()}` });
    const gone = /该贴已被删除|贴子已被删除|该主题已被删除|您访问的贴子被隐藏/.test(html);

    const meta = {
      tbs: pick(html, /"?tbs"?\s*[:=]\s*["']?([\w]{8,})["']?/),
      kw: pick(html, /name="kw"\s+value="([^"]*)"/) || pick(html, /"kw"\s*:\s*"([^"]+)"/),
      fid: pick(html, /fid\s*:\s*'(\d+)'/) || pick(html, /"forum_id"\s*:\s*(\d+)/),
      username: pick(html, /"user_name"\s*:\s*"([^"]*)"/),
      gone,
    };
    if (!meta.tbs) meta.tbs = await getTbsFallback();

    metaCache.set(tid, { at: Date.now(), meta });
    return meta;
  }

  async function postDelete(item, meta) {
    const params = {
      ie: 'utf-8',
      tbs: meta.tbs || '',
      kw: meta.kw || item.bar || '',
      fid: meta.fid || '',
      tid: item.tid,
      pid: item.delPid,        // 楼中楼用 cid
      username: meta.username || '',
      delete_my_post: '1',     // 删除自己的回复
      delete_my_thread: '0',
      is_vipdel: '0',
      is_finf: 'false',
    };

    const body = Object.entries(params)
      .filter(([, v]) => v !== '' && v !== null && v !== undefined)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');

    const txt = await req({ method: 'POST', url: CFG.deleteUrl, data: body });
    let json = null;
    try { json = JSON.parse(txt); } catch (e) { /* 忽略非 JSON */ }
    if (!json) return { code: -2, msg: '返回内容无法解析' };

    const code = json.err_code !== undefined ? json.err_code : (json.no !== undefined ? json.no : -3);
    return { code: Number(code), msg: json.err_msg || json.error || '' };
  }

  async function deleteOne(item) {
    let meta = await getThreadMeta(item.tid);
    if (!meta.tbs) throw new Error('拿不到 tbs，请确认已登录贴吧');

    let r = await postDelete(item, meta);

    // 230308 / 340006 一般是 tbs 过期，刷新后重试一次
    if (r.code === 230308 || r.code === 340006) {
      meta = await getThreadMeta(item.tid, true);
      r = await postDelete(item, meta);
    }
    return r;
  }

  // ==================== 界面 ====================
  const fab = document.createElement('button');
  fab.id = 'tad-fab';
  fab.textContent = '🗑';
  fab.title = '批量删除我的回复贴';
  document.body.appendChild(fab);

  const panel = document.createElement('div');
  panel.id = 'tad-panel';
  panel.innerHTML = `
    <div id="tad-header">
      <span>批量删除我的回复贴</span>
      <span style="font-size:11px;color:#6c7086;">v2.0</span>
    </div>
    <div id="tad-stats">
      <span>已删除<span class="num" id="tad-s-ok">0</span></span>
      <span>失败<span class="num" id="tad-s-fail">0</span></span>
      <span>当前页<span class="num" id="tad-s-page">-</span></span>
    </div>
    <div id="tad-opts">
      <label><input type="checkbox" id="tad-dry">仅预演（不真正删除）</label>
      <label>最多处理<input type="number" id="tad-max" min="0" step="10" value="0">条</label>
    </div>
    <div id="tad-tip">
      数据来源：<a href="https://tieba.baidu.com/i/i/my_reply?pn=1" target="_blank">我的回复列表</a>（需先登录贴吧）。上限填 0 表示不限条数。
    </div>
    <div id="tad-controls">
      <button id="tad-btn-start">开始删除</button>
      <button id="tad-btn-stop" disabled>停止</button>
      <button id="tad-btn-clear">清空日志</button>
    </div>
    <div id="tad-log-wrap"><div id="tad-log"></div></div>
  `;
  document.body.appendChild(panel);

  const $ok = panel.querySelector('#tad-s-ok');
  const $fail = panel.querySelector('#tad-s-fail');
  const $page = panel.querySelector('#tad-s-page');
  const $log = panel.querySelector('#tad-log');
  const $dry = panel.querySelector('#tad-dry');
  const $max = panel.querySelector('#tad-max');
  const $btnStart = panel.querySelector('#tad-btn-start');
  const $btnStop = panel.querySelector('#tad-btn-stop');
  const $btnClear = panel.querySelector('#tad-btn-clear');

  let running = false;

  function log(msg, cls = '') {
    const line = document.createElement('div');
    if (cls) line.className = cls;
    line.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
    $log.appendChild(line);
    $log.parentElement.scrollTop = $log.parentElement.scrollHeight;
  }

  fab.addEventListener('click', () => panel.classList.toggle('open'));

  $btnClear.addEventListener('click', () => { $log.innerHTML = ''; });

  $btnStop.addEventListener('click', () => {
    running = false;
    log('正在停止...', 'warn');
  });

  // ==================== 主流程 ====================
  $btnStart.addEventListener('click', async () => {
    if (running) return;
    running = true;
    $btnStart.disabled = true;
    $btnStop.disabled = false;

    const dryRun = $dry.checked;
    const maxCount = Math.max(0, parseInt($max.value, 10) || 0);

    let ok = 0;
    let fail = 0;
    let scanned = 0;
    const seen = new Set();   // 已处理过的条目，避免删完后列表前移导致重复/死循环
    let page = 1;

    log(dryRun ? '预演模式：只扫描列表，不执行删除' : '开始扫描「我的回复」列表...', 'info');

    try {
      while (running) {
        $page.textContent = page;

        let items;
        try {
          items = await fetchMyReplies(page);
        } catch (e) {
          log(`获取第 ${page} 页失败：${e.message}`, 'fail');
          break;
        }

        if (items.length === 0) {
          if (page === 1) log('列表为空：可能已经清理干净，或未登录贴吧', 'warn');
          else log('已经翻到最后一页，没有更多回复了', 'info');
          break;
        }

        const target = items.find((i) => !seen.has(i.key));

        // 本页条目都处理过了，翻下一页
        if (!target) {
          page++;
          await sleep(CFG.pageDelay);
          continue;
        }

        seen.add(target.key);
        scanned++;

        if (dryRun) {
          const where = [target.bar && `【${target.bar}】`, target.title ? `《${trunc(target.title, 20)}》` : ''].join('');
          log(`[预演] ${where}${trunc(target.content)}`, 'info');
          continue; // 不翻页，继续在同一页找下一条未处理的
        }

        try {
          const r = await deleteOne(target);

          if (r.code === 0) {
            ok++;
            $ok.textContent = ok;
            const where = target.bar ? `【${target.bar}】` : '';
            const tag = target.cid && target.cid !== '0' ? '(楼中楼)' : '';
            log(`已删除${tag} ${where}${trunc(target.content)}`, 'ok');
          } else if (r.code === 220034) {
            log('今日删除次数已达上限，明天再试', 'fail');
            break;
          } else if (r.code === 260005) {
            log('Cookie 已失效，请重新登录贴吧后再试', 'fail');
            break;
          } else if (r.code === 4 || r.code === 220001) {
            // 帖子/回复已经不存在，算作已处理
            ok++;
            $ok.textContent = ok;
            log(`已不存在，跳过：${trunc(target.content)}`, 'warn');
          } else {
            fail++;
            $fail.textContent = fail;
            log(`删除失败 [${r.code}] ${trunc(target.content)}${r.msg ? ' - ' + r.msg : ''}`, 'fail');
          }
        } catch (e) {
          fail++;
          $fail.textContent = fail;
          log(`请求出错：${e.message}`, 'fail');
        }

        if (maxCount && ok + fail >= maxCount) {
          log(`已达到设定上限 ${maxCount} 条，自动停止`, 'warn');
          break;
        }

        await sleep(rnd(CFG.delayMin, CFG.delayMax));
      }
    } catch (e) {
      log(`运行出错：${e.message}`, 'fail');
    }

    running = false;
    $btnStart.disabled = false;
    $btnStop.disabled = true;
    log(
      dryRun
        ? `预演结束 — 扫描 ${scanned} 条回复`
        : `完成 — 成功 ${ok}，失败 ${fail}`,
      'info'
    );
  });
})();
