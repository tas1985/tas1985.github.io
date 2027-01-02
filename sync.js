    // ============================================================
    // 配置云同步模块（SyncModule）— 独立增量功能，不影响任何现有逻辑
    // 通道：Gitee 私有仓库 sync/ 目录；同步码 6 位数字，24 小时有效
    // 设置（仓库名/token/分支）保存在 localStorage["syncConfig"]
    // ============================================================
    (function(){
        const SYNC_PREFIX = 'PCSYNC1.';          // 数据文件前缀，用于识别
        const XOR_KEY = 'TASI-SYNC-2026';        // 轻量混淆密钥
        const CFG_KEY = 'syncConfig';            // 同步设置存储键
        const SYNC_DIR = 'sync';                 // 仓库内存储目录
        const EXPIRE_MS = 24*60*60*1000;         // 同步码有效期：24小时
        // 预计算混淆密钥字节，避免打包/解包时对每个字节反复 charCodeAt 和取模字符串长度
        const XOR_KEY_CODES = [];
        for (let i = 0; i < XOR_KEY.length; i++) XOR_KEY_CODES.push(XOR_KEY.charCodeAt(i));
        const XOR_KEY_LEN = XOR_KEY_CODES.length;

        let pendingPayload = null;               // 已获取待导入的云端数据

        // ---------- 基础工具 ----------
        function $(id){ return document.getElementById(id); }
        function cfg(){
            try { return JSON.parse(localStorage.getItem(CFG_KEY)) || {}; }
            catch(e){ return {}; }
        }
        function saveCfg(c){ localStorage.setItem(CFG_KEY, JSON.stringify(c)); }
        function getList(){
            if (typeof window.getSavedList === 'function') return window.getSavedList();
            try {
                const l = JSON.parse(localStorage.getItem('list'));
                return Array.isArray(l) ? l : [];
            } catch(e){ return []; }
        }
        function setList(arr){
            if (typeof window.setSavedList === 'function') return window.setSavedList(arr);
            localStorage.setItem('list', JSON.stringify(arr));
        }
        function escHtml(s){
            return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
        }
        function escAttr(s){ return escHtml(s).replace(/'/g,'&#39;'); }
        function status(msg, isError){
            const el = $('sync-status');
            if(!el) return;
            el.textContent = msg || '';
            el.style.color = isError ? '#ff4d4f' : '#2563EB';
        }
        function genCode(){ return String(Math.floor(100000 + Math.random()*900000)); }
        function tsFolder(ms){
            const d = new Date(ms);
            const p = (n,l)=>String(n).padStart(l,'0');
            return ''+d.getFullYear()+p(d.getMonth()+1,2)+p(d.getDate(),2)+p(d.getHours(),2)+p(d.getMinutes(),2)+p(d.getSeconds(),2);
        }
        // 打包：JSON → UTF8字节 → XOR混淆 → base64
        function packData(obj){
            const bytes = new TextEncoder().encode(JSON.stringify(obj));
            const kc = XOR_KEY_CODES, kl = XOR_KEY_LEN;
            for(let i=0;i<bytes.length;i++) bytes[i] = bytes[i] ^ kc[i % kl];
            let bin = '';
            const CH = 0x8000;
            for(let i=0;i<bytes.length;i+=CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i+CH));
            return btoa(bin);
        }
        // 解包：base64 → XOR还原 → UTF8 → JSON（ver=1 同步码文件，ver=2 全自动同步文件）
        function unpackData(dataB64, ver){
            ver = ver || 1;
            let bin;
            try { bin = atob((dataB64||'').replace(/\s/g,'')); }
            catch(e){ throw new Error('数据格式错误'); }
            const bytes = new Uint8Array(bin.length);
            for(let i=0;i<bin.length;i++) bytes[i] = bin.charCodeAt(i);
            const kc = XOR_KEY_CODES, kl = XOR_KEY_LEN;
            for(let i=0;i<bytes.length;i++) bytes[i] = bytes[i] ^ kc[i % kl];
            let obj;
            try { obj = JSON.parse(new TextDecoder('utf-8').decode(bytes)); }
            catch(e){ throw new Error(ver === 2 ? '云端数据内容无效' : '数据内容无效或同步码不匹配'); }
            if(!obj || obj.v !== ver || !Array.isArray(obj.items)) throw new Error('数据版本不兼容');
            return obj;
        }
        function utf8ToB64(str){
            const bytes = new TextEncoder().encode(str);
            let bin = '';
            const CH = 0x8000;
            for(let i=0;i<bytes.length;i+=CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i+CH));
            return btoa(bin);
        }

        // ---------- Gitee API（新建文件用 POST，token 走 query，JSON 请求体） ----------
        function apiBase(c){ return 'https://gitee.com/api/v5/repos/' + c.repo + '/contents/'; }
        async function req(url, opts){
            const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
            const timer = ctrl ? setTimeout(()=>ctrl.abort(), 20000) : null;
            try {
                const fetchOpts = Object.assign({cache: 'no-store'}, opts || {});
                if(ctrl) fetchOpts.signal = ctrl.signal;
                return await fetch(url, fetchOpts);
            } catch(e){
                if(e && e.name === 'AbortError') throw new Error('请求超时（20秒），请检查网络后重试');
                throw e;
            } finally { if(timer) clearTimeout(timer); }
        }
        // 获取仓库信息（校验 repo+token，返回含 default_branch）
        async function giteeRepoInfo(c){
            const url = 'https://gitee.com/api/v5/repos/' + c.repo + '?access_token=' + encodeURIComponent(c.token);
            const r = await req(url);
            if(r.status === 401) throw new Error('令牌 token 无效或已过期');
            if(r.status === 404) throw new Error('仓库不存在，或令牌未勾选 projects 权限');
            if(!r.ok) throw new Error('Gitee 返回 ' + r.status);
            const j = await r.json();
            if(!j || !j.default_branch) throw new Error('仓库信息异常（可能是空仓库，请到网页端初始化）');
            return j;
        }
        async function giteeList(c, dir, branch){
            const br = branch || c.branch || '';
            const url = apiBase(c) + dir + '?access_token=' + encodeURIComponent(c.token) + (br ? '&ref=' + encodeURIComponent(br) : '');
            const r = await req(url);
            if(r.status === 404) return [];   // 目录尚不存在视为空
            if(!r.ok) throw new Error('Gitee 返回 ' + r.status + '（请检查仓库名/令牌/网络）');
            const j = await r.json();
            return Array.isArray(j) ? j : [];
        }
        async function giteeGet(c, path){
            const url = apiBase(c) + path + '?access_token=' + encodeURIComponent(c.token);
            const r = await req(url);
            if(r.status === 404) return null;
            if(!r.ok) throw new Error('Gitee 返回 ' + r.status);
            const j = await r.json();
            return (j.content || '').replace(/\s/g,'');
        }
        async function giteePut(c, path, contentB64, message, branch){
            const body = JSON.stringify({content: contentB64, message: message, branch: branch || c.branch || 'master'});
            const r = await req(apiBase(c) + path + '?access_token=' + encodeURIComponent(c.token), {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: body
            });
            if(!r.ok){
                const t = await r.text();
                let m = '';
                try { m = JSON.parse(t).message || ''; } catch(e){ m = (t || '').slice(0, 120); }
                let hint = '';
                if(r.status === 400 && /branch/i.test(m)) hint = '（分支不存在，可在同步设置里留空分支自动获取）';
                else if(r.status === 400 && !m) hint = '（若仓库是全空的，请先到 Gitee 网页端进入仓库点「初始化README」再试）';
                else if(r.status === 401) hint = '（token 无效或权限不足）';
                throw new Error('上传失败(' + r.status + ') ' + hint + ' ' + m);
            }
            return true;
        }
        async function giteeDelete(c, path, sha){
            const body = JSON.stringify({sha: sha, message: 'sync cleanup', branch: c.branch || 'master'});
            try {
                await req(apiBase(c) + path + '?access_token=' + encodeURIComponent(c.token), {
                    method: 'DELETE',
                    headers: {'Content-Type': 'application/json'},
                    body: body
                });
            } catch(e){ /* 清理失败不影响主流程 */ }
        }
        // 读取文件并返回 sha（自动同步更新文件时需要）；404 返回 null
        async function giteeStat(c, path, branch){
            const br = branch || c.branch || '';
            const url = apiBase(c) + path + '?access_token=' + encodeURIComponent(c.token) + (br ? '&ref=' + encodeURIComponent(br) : '');
            const r = await req(url);
            if(r.status === 404) return null;
            if(!r.ok) throw new Error('Gitee 返回 ' + r.status);
            const j = await r.json();
            if(!j || !j.content) return null;
            return { sha: j.sha || null, content: (j.content || '').replace(/\s/g,'') };
        }
        // 创建(POST)或更新(PUT，需 sha)文件；POST 冲突时自动转 PUT 重试一次
        async function giteeWrite(c, path, contentB64, message, branch, sha){
            const br = branch || c.branch || 'master';
            async function doWrite(method, useSha){
                const o = {content: contentB64, message: message, branch: br};
                if(useSha) o.sha = useSha;
                return await req(apiBase(c) + path + '?access_token=' + encodeURIComponent(c.token), {
                    method: method,
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify(o)
                });
            }
            function explain(r, t){
                let m = '';
                try { m = JSON.parse(t).message || ''; } catch(e){ m = (t || '').slice(0, 120); }
                let hint = '';
                if(r.status === 400 && /branch/i.test(m)) hint = '（分支不存在，可在同步设置里留空分支自动获取）';
                else if(r.status === 401) hint = '（token 无效或权限不足）';
                else if(r.status === 404) hint = '（仓库不存在，请检查同步设置）';
                return '上传失败(' + r.status + ') ' + hint + ' ' + m;
            }
            let r = await doWrite(sha ? 'PUT' : 'POST', sha);
            if(!r.ok && !sha && (r.status === 400 || r.status === 409 || r.status === 422)){
                // 文件已存在（可能是其他设备刚创建）：取最新 sha 后转 PUT 重试
                const st = await giteeStat(c, path);
                if(st && st.sha){ r = await doWrite('PUT', st.sha); }
            }
            if(!r.ok){
                const t = await r.text();
                throw new Error(explain(r, t));
            }
            const result = await r.json().catch(()=>null);
            return { sha: result && result.content ? (result.content.sha || null) : null };
        }
        // 清理超过 24 小时的过期同步文件（尽力而为，不阻塞，兼容 sync/ 目录与根目录）
        function cleanupExpired(c){
            Promise.resolve(giteeList(c, SYNC_DIR)).catch(()=>[]).then(a =>
                Promise.resolve(giteeList(c, '')).catch(()=>[]).then(b => a.concat(b))
            ).then(files => {
                const now = Date.now();
                files.forEach(f => {
                    const m = /^(?:PCSYNC_)?(\d{6})_(\d{14})\.json$/.exec(f.name || '');
                    if(!m || !f.sha) return;
                    const s = m[2];
                    const ts = new Date(+s.slice(0,4), +s.slice(4,6)-1, +s.slice(6,8), +s.slice(8,10), +s.slice(10,12), +s.slice(12,14)).getTime();
                    if(now - ts > EXPIRE_MS) giteeDelete(c, f.path, f.sha);
                });
            }).catch(()=>{});
        }

        // ---------- 界面切换 ----------
        const SECTIONS = ['sync-main','sync-send','sync-receive','sync-settings'];
        function showSection(name){
            SECTIONS.forEach(id => {
                const el = $(id);
                if(el) el.style.display = (id === 'sync-' + name) ? 'block' : 'none';
            });
            const r1 = $('sync-send-result'); if(r1) r1.innerHTML = '';
            const r2 = $('sync-preview'); if(r2) r2.innerHTML = '';
            const inp = $('sync-code-input'); if(inp) inp.value = '';
            status('');
            pendingPayload = null;
        }
        function open(){
            $('syncModal').style.display = 'flex';
            backMain();
            const c = cfg();
            const tg = $('sync-auto-toggle');
            if(tg) tg.checked = !!c.repo && !!c.token && c.auto !== false;
            if(!c.repo || !c.token){
                status('尚未配置同步仓库，请先点击「同步设置」完成一次性配置');
                setAutoStatus('off');
            } else if(c.auto === false){
                status('');
                setAutoStatus('disabled');
            } else {
                status('');
                setAutoStatus(autoBusy ? 'syncing' : 'ok');
                if(autoBusy) return; // 正在同步中，避免重复排队
                if(autoLastOkAt && Date.now() - autoLastOkAt < 15000) return; // 刚同步过，无需重复请求
                // 打开弹窗时顺手同步一次（静默，失败只改状态指示）
                autoCycle('modal').then(afterAutoCycle).catch(()=>{});
            }
        }
        function close(){ $('syncModal').style.display = 'none'; }
        function backMain(){ showSection('main'); }
        function showSend(){ showSection('send'); renderSendScope(); }
        function showReceive(){ showSection('receive'); }
        function showSettings(){
            showSection('settings');
            const c = cfg();
            $('sync-repo').value = c.repo || '';
            $('sync-token').value = c.token || '';
            $('sync-branch').value = c.branch || '';
        }
        async function saveSettings(btn){
            const repo = ($('sync-repo').value || '').trim().replace(/^\/+|\/+$/g,'');
            const token = ($('sync-token').value || '').trim();
            const branchInput = ($('sync-branch').value || '').trim();
            if(!repo || repo.split('/').length !== 2){ status('仓库名格式应为：用户名/仓库名', true); return; }
            if(!token){ status('请填写私人令牌 token', true); return; }
            try {
                if(btn){ btn.disabled = true; btn.textContent = '验证中...'; }
                status('正在验证仓库与令牌...');
                const info = await giteeRepoInfo({repo: repo, token: token});
                const branch = branchInput || info.default_branch || 'master';
                const prevAuto = (typeof cfg().auto === 'boolean') ? cfg().auto : true;
                saveCfg({repo: repo, token: token, branch: branch, auto: prevAuto});
                showToast('同步设置已保存并验证通过，正在自动同步…（分支：' + info.default_branch + '）', 'success');
                backMain();
                start();
            } catch(e){
                status('验证失败：' + e.message + '（未保存，请检查后重试）', true);
            } finally {
                if(btn){ btn.disabled = false; btn.textContent = '保存并验证'; }
            }
        }

        // ---------- 发送 ----------
        function renderSendScope(){
            const mode = document.querySelector('input[name="syncScope"]:checked').value;
            const box = $('sync-customer-pick');
            if(mode === 'pick'){
                const names = Array.from(new Set(getList().map(i => i.name).filter(Boolean)));
                box.innerHTML = names.length === 0
                    ? '<div class="sync-tip">暂无已保存的客户配置</div>'
                    : names.map(n => '<label><input type="checkbox" class="sync-pick" value="' + escAttr(n) + '"> ' + escHtml(n) + '</label>').join('');
                box.style.display = 'block';
            } else {
                box.style.display = 'none';
                box.innerHTML = '';
            }
        }
        async function doSend(btn){
            const c = cfg();
            if(!c.repo || !c.token){ status('请先完成同步设置', true); showSettings(); return; }
            const mode = document.querySelector('input[name="syncScope"]:checked').value;
            let list = getList();
            if(mode === 'pick'){
                const picked = Array.from(document.querySelectorAll('.sync-pick:checked')).map(x => x.value);
                if(picked.length === 0){ status('请至少勾选一个客户', true); return; }
                list = list.filter(i => picked.indexOf(i.name) !== -1);
            }
            if(list.length === 0){ status('没有可发送的配置', true); return; }
            const st = Date.now();
            const payload = {
                v: 1,
                sendTime: st,
                sendTimeText: new Date().toLocaleString(),
                device: /Mobi|Android|iPhone/i.test(navigator.userAgent) ? '手机' : '电脑',
                count: list.length,
                items: list.map(i => Object.assign({}, i, {_st: st}))
            };
            const code = genCode();
            const b64 = btoa(SYNC_PREFIX + packData(payload)); // 前缀与base64均为ASCII，省去一次UTF-8编码
            const msg = 'sync upload ' + code;   // 纯 ASCII，避免编码干扰
            try {
                if(btn){ btn.disabled = true; btn.textContent = '上传中...'; }
                status('正在准备上传...');
                let branch = c.branch;
                if(!branch){
                    const info = await giteeRepoInfo(c);
                    branch = info.default_branch || 'master';
                    c.branch = branch;
                    saveCfg(c);
                }
                status('正在上传配置到云端...');
                const tsName = tsFolder(st);
                let path = SYNC_DIR + '/' + code + '_' + tsName + '.json';
                try {
                    await giteePut(c, path, b64, msg, branch);
                } catch(err){
                    // 子目录上传失败时回退到仓库根目录重试一次
                    if(/上传失败\(400\)/.test(String(err.message))){
                        path = 'PCSYNC_' + code + '_' + tsName + '.json';
                        await giteePut(c, path, b64, msg, branch);
                    } else { throw err; }
                }
                cleanupExpired(c);
                const names = Array.from(new Set(payload.items.map(i => i.name).filter(Boolean)));
                $('sync-send-result').innerHTML =
                    '<div class="sync-tip">发送成功！在另一台设备选择「从云端接收」并输入此码：</div>' +
                    '<div class="sync-code-display">' + code + '</div>' +
                    '<div class="sync-tip">共 ' + payload.count + ' 条配置（' + names.length + ' 个客户），24 小时内有效</div>';
                status('');
            } catch(e){
                status('发送失败：' + e.message, true);
            } finally {
                if(btn){ btn.disabled = false; btn.textContent = '生成同步码'; }
            }
        }

        // ---------- 接收 ----------
        async function doFetch(btn){
            const c = cfg();
            if(!c.repo || !c.token){ status('请先完成同步设置', true); return; }
            const code = ($('sync-code-input').value || '').trim();
            if(!/^\d{6}$/.test(code)){ status('请输入 6 位数字同步码', true); return; }
            try {
                if(btn){ btn.disabled = true; btn.textContent = '获取中...'; }
                status('正在从云端获取配置...');
                const lists = await Promise.all([
                    giteeList(c, SYNC_DIR).catch(()=>[]),
                    giteeList(c, '').catch(()=>[])
                ]);
                const files = lists[0].concat(lists[1]);
                const re = new RegExp('^(?:PCSYNC_)?' + code + '_\\d{14}\\.json$');
                const matched = files.filter(f => re.test(f.name || '')).sort((a,b) => (a.name < b.name ? 1 : -1));
                if(matched.length === 0){ status('同步码不存在或已过期', true); return; }
                const contentB64 = await giteeGet(c, matched[0].path);
                if(!contentB64){ status('云端数据为空', true); return; }
                const text = atob(contentB64);
                if(text.indexOf(SYNC_PREFIX) !== 0) throw new Error('数据格式错误');
                pendingPayload = unpackData(text.slice(SYNC_PREFIX.length));
                renderPreview(pendingPayload);
                status('');
            } catch(e){
                status('获取失败：' + e.message, true);
            } finally {
                if(btn){ btn.disabled = false; btn.textContent = '获取配置'; }
            }
        }
        function renderPreview(p){
            const names = Array.from(new Set(p.items.map(i => i.name).filter(Boolean)));
            let h = '<div class="sync-tip">云端配置：' + p.items.length + ' 条（' + names.length + ' 个客户）｜发送时间：' + escHtml(p.sendTimeText || '未知') + '｜来自：' + escHtml(p.device || '未知设备') + '</div>';
            h += '<div class="sync-customer-list">' + names.map(n => {
                const its = p.items.filter(i => i.name === n).sort((a,b) => (b._st || 0) - (a._st || 0));
                return '<div style="padding:3px 2px;font-size:13px;color:#333">' + escHtml(n) + ' <span style="color:#888;font-size:11px">' + escHtml(its[0] ? its[0].time || '' : '') + '</span></div>';
            }).join('') + '</div>';
            h += '<div class="sync-btn-row">' +
                 '<button type="button" class="primary" onclick="SyncModule.doImport(\'smart\')">智能合并导入</button>' +
                 '<button type="button" class="danger" onclick="SyncModule.doImport(\'overwrite\')">完全覆盖导入</button></div>' +
                 '<div class="sync-tip">智能合并：同名客户保留较新的，本地其他数据不动；完全覆盖：清空本地后整体替换</div>';
            $('sync-preview').innerHTML = h;
        }
        function stripSt(it){ const c = Object.assign({}, it); delete c._st; return c; }
        function doImport(mode){
            if(!pendingPayload){ status('请先获取云端配置', true); return; }
            const payload = pendingPayload;
            if(mode === 'overwrite'){
                if(!confirm('完全覆盖将清空本设备全部已保存配置，并用云端 ' + payload.count + ' 条替换，确定吗？')) return;
                setList(payload.items.map(stripSt));
                pendingPayload = null;
                try { initUserDropdown(); } catch(e){}
                close();
                showToast('已完全覆盖导入 ' + payload.count + ' 条配置', 'success');
                try { notifyLocalChanged(); } catch(e){}
            } else {
                const local = getList();
                const tOf = it => it._st || Date.parse(it.time) || 0;
                let added = 0, updated = 0, skipped = 0;
                payload.items.forEach(item => {
                    const n = item.name;
                    const same = local.filter(i => i.name === n);
                    if(same.length === 0){
                        local.push(stripSt(item)); added++;
                    } else {
                        const newest = Math.max.apply(null, same.map(tOf));
                        if(tOf(item) > newest){
                            for(let k = local.length - 1; k >= 0; k--){ if(local[k].name === n) local.splice(k, 1); }
                            local.push(stripSt(item)); updated++;
                        } else skipped++;
                    }
                });
                setList(local);
                pendingPayload = null;
                try { initUserDropdown(); } catch(e){}
                close();
                showToast('合并完成：新增 ' + added + ' 条，更新 ' + updated + ' 条，保持不变 ' + skipped + ' 条', 'success');
                try { notifyLocalChanged(); } catch(e){}
            }
        }

        // ============================================================
        // 全自动同步：固定云文件 + 双向合并
        // 保存配置 → 防抖自动上传；打开页面/每分钟 → 自动拉取合并
        // ============================================================
        const AUTO_PREFIX = 'PCAUTOSYNC2.';                 // 自动同步文件前缀
        const AUTO_PATHS = ['sync/auto/auto-data.json', 'PCAUTO_AUTO.json']; // 优先子目录，失败回退根目录
        const AUTO_POLL_MS = 60000;                         // 后台轮询间隔：1 分钟
        const AUTO_DEBOUNCE_MS = 800;                       // 保存后防抖上传

        let autoBusy = false;                               // 同步循环互斥
        let autoQueued = false;                             // 忙时排队再跑一次
        let autoStarted = false;                            // 定时器/监听是否已挂载
        let autoDebounceTimer = null;
        let autoLastOkAt = 0;                               // 上次成功同步时间
        let autoCloudCache = null;                          // 本次页面生命周期内的云端 SHA 与已解码数据缓存

        function autoCacheKey(c, branch, path){
            return [c.repo, branch || c.branch || '', path].join('|');
        }

        function autoConfigured(){
            const c = cfg();
            return !!(c.repo && c.token);
        }
        function autoEnabled(){
            const c = cfg();
            return !!(c.repo && c.token && c.auto !== false);
        }
        function hhmm(ms){
            const d = new Date(ms || Date.now());
            const p = n => String(n).padStart(2,'0');
            return p(d.getHours()) + ':' + p(d.getMinutes());
        }

        // ---- 数据归一化：为每条配置生成稳定 _id 与数值时间戳 _ut ----
        function fpId(it){
            const keys = ['name','time','cpu','cpup','ram','ramp','board','boardp','cooler','coolerp',
                'vga','vgap','ssd','ssdp','hdd','hddp','case','casep','fan','fanp','power','powerp',
                'other','otherp','remark1','remark2'];
            let s = keys.map(k => String(it[k] == null ? '' : it[k])).join('');
            s += '' + (Array.isArray(it.services) ? it.services.join('') : '');
            let h = 0x811c9dc5;
            for(let i=0;i<s.length;i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
            return 'f' + h.toString(36);
        }
        function normItem(it){
            const o = Object.assign({}, it);
            delete o._st;
            if(!o._id) o._id = fpId(o);
            if(typeof o._ut !== 'number' || !o._ut){
                const t = Date.parse(o.time);
                o._ut = isNaN(t) ? 0 : t;
            }
            return o;
        }
        function normList(list){ return (Array.isArray(list) ? list : []).map(normItem); }
        function sigOf(list){
            return list.map(i => i._id + ':' + i._ut).sort().join(';');
        }
        // 取配置单的保存时间（毫秒）。优先用 _ut；旧数据 _ut 为 0 时兜底解析 time，
        // 兼容 "2024/5/1 下午2:30:00"、"2024年5月1日" 等本地化格式；识别不了返回 0
        function itemTimeMs(it){
            if(it && typeof it._ut === 'number' && it._ut > 0) return it._ut;
            const s = it && it.time;
            if(!s) return 0;
            const t = Date.parse(s);
            if(!isNaN(t)) return t;
            const m = String(s).match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})\D*(?:(上午|下午)?\s*(\d{1,2})[:：](\d{1,2})(?:[:：](\d{1,2}))?)?/);
            if(!m) return 0;
            let hh = m[5] ? +m[5] : 0;
            if(m[4] === '下午' && hh < 12) hh += 12;
            if(m[4] === '上午' && hh === 12) hh = 0;
            return new Date(+m[1], +m[2] - 1, +m[3], hh, m[6] ? +m[6] : 0, m[7] ? +m[7] : 0).getTime();
        }
        // 丢弃保存时间超过 24 个月的配置单（时间无法识别的条目保留，避免误删）
        function dropExpired(list){
            const d = new Date();
            d.setMonth(d.getMonth() - 24);
            const cutoff = d.getTime();
            const kept = list.filter(it => { const t = itemTimeMs(it); return !t || t >= cutoff; });
            return { kept: kept, removed: list.length - kept.length };
        }
        // 双向合并：按 _id 去重，同 id 取 _ut 较新者；结果按时间升序（保持 append 历史顺序）
        function mergeLists(local, cloud){
            const map = new Map();
            cloud.forEach(it => { map.set(it._id, it); });
            local.forEach(it => {
                const ex = map.get(it._id);
                if(!ex || (it._ut || 0) >= (ex._ut || 0)) map.set(it._id, it);
            });
            return Array.from(map.values()).sort((a,b) => (a._ut||0) - (b._ut||0));
        }

        function refreshSavedConfigViews(){
            try { initUserDropdown(); } catch(e){}
            const modal = $('loadModal');
            if(modal && window.getComputedStyle(modal).display !== 'none'){
                try { showLoad(); } catch(e){}
            }
        }

        // ---- 云端固定文件读写 ----
        async function cloudRead(c, branch){
            for(let i=0;i<AUTO_PATHS.length;i++){
                const path = AUTO_PATHS[i];
                const slash = path.lastIndexOf('/');
                const dir = slash >= 0 ? path.slice(0, slash) : '';
                const name = slash >= 0 ? path.slice(slash + 1) : path;
                const files = await giteeList(c, dir, branch);
                const meta = files.find(f => f.path === path || (!f.path && f.name === name));
                if(!meta) continue;

                const key = autoCacheKey(c, branch, path);
                if(meta.sha && autoCloudCache && autoCloudCache.key === key && autoCloudCache.sha === meta.sha){
                    return { path: path, sha: meta.sha, obj: autoCloudCache.obj };
                }

                // SHA 变化或首次读取时才下载完整文件内容
                const st = await giteeStat(c, path, branch);
                if(st && st.content){
                    const text = atob(st.content);
                    if(text.indexOf(AUTO_PREFIX) === 0){
                        const obj = unpackData(text.slice(AUTO_PREFIX.length), 2);
                        const sha = st.sha || meta.sha || null;
                        autoCloudCache = { key: key, path: path, sha: sha, obj: obj };
                        return { path: path, sha: sha, obj: obj };
                    }
                }
            }
            autoCloudCache = null;
            return null;
        }
        async function cloudWrite(c, path, b64, branch, sha){
            const msg = 'auto sync ' + new Date().toISOString().slice(0,19).replace('T',' ');
            try {
                const result = await giteeWrite(c, path, b64, msg, branch, sha);
                return { path: path, sha: result ? result.sha : null };
            } catch(e){
                if(path === AUTO_PATHS[0]){
                    // 子目录写入失败（个别仓库不支持自动建目录）→ 回退根目录
                    const st2 = await giteeStat(c, AUTO_PATHS[1], branch).catch(()=>null);
                    const result2 = await giteeWrite(c, AUTO_PATHS[1], b64, msg, branch, st2 ? st2.sha : null);
                    return { path: AUTO_PATHS[1], sha: result2 ? result2.sha : null };
                }
                throw e;
            }
        }

        // ---- 状态指示（按钮旁 pill + 弹窗内状态行）----
        function setAutoStatus(state, msg){
            const pill = $('autoSyncState');
            if(pill){
                const txt = pill.querySelector('.txt');
                pill.className = 'auto-sync-state ' + state;
                let label;
                if(state === 'off') label = '云同步未配置';
                else if(state === 'disabled') label = '自动同步已关闭';
                else if(state === 'pending') label = '待同步…';
                else if(state === 'syncing') label = '同步中…';
                else if(state === 'error') label = '同步失败，点此重试';
                else label = autoLastOkAt ? ('已同步 ' + hhmm(autoLastOkAt)) : '等待首次同步…';
                if(txt) txt.textContent = label;
            }
            const m = $('sync-auto-status');
            if(m){
                m.style.color = state === 'error' ? '#dc2626'
                    : (state === 'pending' || state === 'syncing') ? '#2563EB' : '#16a34a';
                let text = msg;
                if(!text){
                    if(state === 'off') text = '尚未配置云仓库，请先点「同步设置」完成一次性配置。';
                    else if(state === 'disabled') text = '全自动同步已关闭，勾选上方开关即可开启。';
                    else if(state === 'pending') text = '本地有新配置，即将自动上传…';
                    else if(state === 'syncing') text = '正在与云端同步…';
                    else if(state === 'error') text = '同步遇到问题，将在下次保存或 1 分钟后自动重试。';
                    else text = autoLastOkAt ? ('上次成功同步：' + new Date(autoLastOkAt).toLocaleString()) : '配置完成后将自动开始同步。';
                }
                m.textContent = text;
            }
        }

        // ---- 核心同步循环：读云端 → 双向合并 → 写本地 → 写云端 ----
        async function autoCycle(trigger){
            if(!autoEnabled()) return { pulled: 0, pushed: 0 };
            if(autoBusy){ autoQueued = true; return { pulled: 0, pushed: 0, queued: true }; }
            autoBusy = true;
            setAutoStatus('syncing');
            try {
                const c = cfg();
                let branch = c.branch;
                if(!branch){
                    const info = await giteeRepoInfo(c);
                    branch = info.default_branch || 'master';
                    c.branch = branch;
                    saveCfg(c);
                }

                // 本地保存触发的同步：优先用上次已知的云端 sha 与内容直接单次 PUT 上传；
                // 若云端已被其他设备更新（sha 冲突）或请求失败，则回退到完整拉取合并流程，保证不丢数据
                if(trigger === 'local-change' && autoCloudCache && autoCloudCache.sha && autoCloudCache.obj &&
                   autoCloudCache.key === autoCacheKey(c, branch, autoCloudCache.path)){
                    const cachedRemote = { path: autoCloudCache.path, sha: autoCloudCache.sha, obj: autoCloudCache.obj };
                    const flocal = normList(getList());
                    const fcloud = normList(cachedRemote.obj.items);
                    const fcloudSig = sigOf(fcloud);
                    const flocalSig = sigOf(flocal);
                    const fmerged = dropExpired(mergeLists(flocal, fcloud));
                    const fmergedItems = fmerged.kept;
                    const fmergedSig = sigOf(fmergedItems);
                    if(fmergedSig !== fcloudSig){
                        const fpayload = { v: 2, updatedAt: Date.now(), items: fmergedItems };
                        const fb64 = btoa(AUTO_PREFIX + packData(fpayload));
                        const fmsg = 'auto sync ' + new Date().toISOString().slice(0,19).replace('T',' ');
                        let fwritten = null;
                        try {
                            fwritten = await giteeWrite(c, cachedRemote.path, fb64, fmsg, branch, cachedRemote.sha);
                        } catch(e){
                            fwritten = null; // 冲突或失败，回退完整流程
                        }
                        if(fwritten && fwritten.sha){
                            const localMap = new Map(flocal.map(i => [i._id, i]));
                            const cloudMap = new Map(fcloud.map(i => [i._id, i]));
                            let fpulled = 0, fpushed = 0;
                            fmergedItems.forEach(i => {
                                const lo = localMap.get(i._id), cl = cloudMap.get(i._id);
                                if(cl && (!lo || (cl._ut||0) > (lo._ut||0))) fpulled++;
                                if(lo && (!cl || (lo._ut||0) > (cl._ut||0))) fpushed++;
                            });
                            if(fmergedSig !== flocalSig){
                                setList(fmergedItems);
                                refreshSavedConfigViews();
                            }
                            autoCloudCache = {
                                key: autoCacheKey(c, branch, cachedRemote.path),
                                path: cachedRemote.path,
                                sha: fwritten.sha,
                                obj: fpayload
                            };
                            autoLastOkAt = Date.now();
                            setAutoStatus('ok');
                            if(fmerged.removed > 0 && document.visibilityState !== 'hidden'){
                                try { showToast('已自动清理 ' + fmerged.removed + ' 条 24 个月前的配置单', 'success'); } catch(e){}
                            }
                            return { pulled: fpulled, pushed: fpushed, total: fmergedItems.length, expired: fmerged.removed };
                        }
                    }
                }

                const remote = await cloudRead(c, branch);

                // 网络等待期间可能刚保存新配置，合并前再取最新本地快照
                const local = normList(getList());
                const localSig = sigOf(local);
                const cloudItems = remote ? normList(remote.obj.items) : [];
                const cloudSig = sigOf(cloudItems);

                const mergedAll = mergeLists(local, cloudItems);
                // 自动清理 24 个月之前的配置单（合并结果同时写回本地与云端，云端随之清理）
                const cleaned = dropExpired(mergedAll);
                const merged = cleaned.kept;
                const expiredCount = cleaned.removed;
                const mergedSig = sigOf(merged);

                // 统计云端/本地各自带来的条数
                const localMap = new Map(local.map(i => [i._id, i]));
                const cloudMap = new Map(cloudItems.map(i => [i._id, i]));
                let pulled = 0, pushed = 0;
                merged.forEach(i => {
                    const lo = localMap.get(i._id), cl = cloudMap.get(i._id);
                    if(cl && (!lo || (cl._ut||0) > (lo._ut||0))) pulled++;
                    if(lo && (!cl || (lo._ut||0) > (cl._ut||0))) pushed++;
                });

                // 云端有新内容 → 更新本地存储、客户下拉和已打开的配置表（不影响当前编辑表单）
                if(mergedSig !== localSig){
                    setList(merged);
                    refreshSavedConfigViews();
                }
                // 本地有新内容 → 上传合并后的完整数据
                if(mergedSig !== cloudSig){
                    const payload = { v: 2, updatedAt: Date.now(), items: merged };
                    const b64 = btoa(AUTO_PREFIX + packData(payload));
                    const written = await cloudWrite(c, remote ? remote.path : AUTO_PATHS[0], b64, branch, remote ? remote.sha : null);
                    if(written && written.sha){
                        autoCloudCache = {
                            key: autoCacheKey(c, branch, written.path),
                            path: written.path,
                            sha: written.sha,
                            obj: payload
                        };
                    } else {
                        autoCloudCache = null;
                    }
                }

                autoLastOkAt = Date.now();
                setAutoStatus('ok');
                if(expiredCount > 0 && document.visibilityState !== 'hidden'){
                    try { showToast('已自动清理 ' + expiredCount + ' 条 24 个月前的配置单', 'success'); } catch(e){}
                }
                return { pulled: pulled, pushed: pushed, total: merged.length, expired: expiredCount };
            } catch(e){
                setAutoStatus('error', '同步失败：' + e.message + '（将在下次保存或 1 分钟后自动重试）');
                return { pulled: 0, pushed: 0, error: e.message };
            } finally {
                autoBusy = false;
                if(autoQueued){
                    autoQueued = false;
                    setTimeout(() => {
                        autoCycle('queued').then(r => {
                            if(r && r.pulled > 0 && document.visibilityState !== 'hidden'){
                                try { showToast('已自动从云端同步 ' + r.pulled + ' 条配置', 'success'); } catch(e){}
                            }
                        }).catch(()=>{});
                    }, 800);
                }
            }
        }
        function afterAutoCycle(r){
            if(r && r.pulled > 0 && document.visibilityState !== 'hidden'){
                try { showToast('已自动从云端同步 ' + r.pulled + ' 条配置', 'success'); } catch(e){}
            }
        }

        // 保存配置后调用：防抖触发上传
        function notifyLocalChanged(){
            if(!autoEnabled()) return;
            setAutoStatus('pending');
            if(autoDebounceTimer) clearTimeout(autoDebounceTimer);
            autoDebounceTimer = setTimeout(() => {
                autoCycle('local-change').then(afterAutoCycle).catch(()=>{});
            }, AUTO_DEBOUNCE_MS);
        }

        // 页面启动时调用：立即拉取一次 + 每分钟轮询 + 网络恢复自动重连
        function start(){
            if(!autoConfigured()){ setAutoStatus('off'); return; }
            const c = cfg();
            const tg = $('sync-auto-toggle');
            if(tg) tg.checked = c.auto !== false;
            if(c.auto === false){ setAutoStatus('disabled'); return; }
            setAutoStatus('syncing');
            if(!autoStarted){
                autoStarted = true;
                setInterval(() => {
                    if(document.visibilityState !== 'hidden'){
                        autoCycle('poll').then(afterAutoCycle).catch(()=>{});
                    }
                }, AUTO_POLL_MS);
                window.addEventListener('online', () => {
                    if(autoEnabled()) autoCycle('online').then(afterAutoCycle).catch(()=>{});
                });
                document.addEventListener('visibilitychange', () => {
                    if(document.visibilityState !== 'hidden' && autoEnabled()){
                        autoCycle('visible').then(afterAutoCycle).catch(()=>{});
                    }
                });
            }
            autoCycle('start').then(afterAutoCycle).catch(()=>{});
        }

        // 弹窗开关：开启/关闭全自动同步
        function setAuto(on){
            const c = cfg();
            c.auto = !!on;
            saveCfg(c);
            if(on){ start(); }
            else {
                if(autoDebounceTimer) clearTimeout(autoDebounceTimer);
                setAutoStatus('disabled');
            }
        }

        // 「立即同步一次」按钮
        function syncNow(btn){
            if(!autoConfigured()){ status('请先完成同步设置', true); showSettings(); return; }
            const restore = () => { if(btn){ btn.disabled = false; btn.textContent = '立即同步一次'; } };
            if(btn){ btn.disabled = true; btn.textContent = '同步中...'; }
            setAutoStatus('syncing');
            autoCycle('manual').then(r => {
                restore();
                if(r && r.error){ setAutoStatus('error', '同步失败：' + r.error); showToast('同步失败：' + r.error, 'error'); return; }
                showToast('同步完成：云端共 ' + (r.total || 0) + ' 条配置（新拉取 ' + (r.pulled||0) + ' 条，新上传 ' + (r.pushed||0) + ' 条）', 'success');
            }).catch(e => { restore(); showToast('同步失败：' + e.message, 'error'); });
        }

        // ---------- 对外接口 ----------
        window.SyncModule = {
            open: open, close: close, backMain: backMain,
            showSend: showSend, showReceive: showReceive,
            showSettings: showSettings, saveSettings: saveSettings,
            renderSendScope: renderSendScope,
            doSend: doSend, doFetch: doFetch, doImport: doImport,
            // 全自动同步
            start: start, setAuto: setAuto, syncNow: syncNow,
            notifyLocalChanged: notifyLocalChanged
        };
    })();
