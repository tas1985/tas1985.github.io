    // 图片缓存对象
    const imageCache = {};
    const imageLoadQueue = [];
    let isLoadingImages = false;
    const STORAGE_KEY = 'tasi_image_cache';
    const CACHE_VERSION = '1.0';
    const IMAGE_CACHE_TTL = Infinity; // 图片缓存永久有效，不按时间过期；仅在用户手动“清除图片缓存”时删除

    // 共享 IndexedDB 连接（避免每次保存都重新 open）
    let sharedDB = null;
    let dbOpenPromise = null;
    function openImageDB() {
        dbOpenPromise = new Promise((resolve) => {
            const request = indexedDB.open('ImageCacheDB', 1);
            request.onerror = () => resolve(null);
            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                if (!db.objectStoreNames.contains('images')) {
                    const store = db.createObjectStore('images', { keyPath: 'key' });
                    store.createIndex('timestamp', 'timestamp', { unique: false });
                }
            };
            request.onsuccess = (event) => {
                sharedDB = event.target.result;
                resolve(sharedDB);
            };
        });
        return dbOpenPromise;
    }
    openImageDB();
    
    // 图片服务器基础URL配置
    const IMAGE_BASE_URL = 'https://tas1985.github.io';
    const IMAGE_PATHS = {
        case: `${IMAGE_BASE_URL}/PNG`,
        cooler: `${IMAGE_BASE_URL}/PNG_SR`,
        vga: `${IMAGE_BASE_URL}/PNG_VGA`,
        games: `${IMAGE_BASE_URL}/PNG_GAMES`
    };
    // 安全拼接图片URL：对文件名中的中文/特殊字符做 encodeURIComponent
    function buildImgUrl(base, imageName) {
        return `${base}/${encodeURIComponent(imageName)}.png`;
    }
    // 游戏封面图缓存 key（去掉扩展名，与 FPS_GAMES 的 img 字段对应）
    function gameCacheKey(img) {
        return 'game_' + img.replace(/\.[^.]+$/, '');
    }
    // FPS_GAMES 的 img 字段自带 "PNG_GAMES/" 前缀，这里只取文件名再拼远程目录，避免重复拼前缀
    function buildGameImgUrl(img) {
        const fileName = img.split('/').pop();
        return `${IMAGE_PATHS.games}/${encodeURIComponent(fileName)}`;
    }

    // 从IndexedDB读取缓存的图片
    async function loadCachedImages() {
        return new Promise((resolve) => {
            const request = indexedDB.open('ImageCacheDB', 1);
            let loadedCount = 0;
            
            request.onerror = function() {
                resolve(loadCachedImagesFromLocalStorage());
            };
            
            request.onsuccess = function(event) {
                const db = event.target.result;
                const transaction = db.transaction(['images'], 'readonly');
                const store = transaction.objectStore('images');
                const getAllRequest = store.getAll();
                
                getAllRequest.onsuccess = function() {
                    const images = getAllRequest.result || [];
                    const now = Date.now();
                    const expiredKeys = [];
                    images.forEach((item) => {
                        if (item && (item.base64 || item.blob)) {
                            const cachedTime = item.timestamp || 0;
                            if (now - cachedTime > IMAGE_CACHE_TTL) {
                                expiredKeys.push(item.key);
                            } else {
                                // 兼容旧base64缓存和新blob缓存
                                let src;
                                if (item.blob) {
                                    src = URL.createObjectURL(item.blob);
                                } else {
                                    src = item.base64;
                                }
                                imageCache[item.key] = { src: src, loaded: true };
                                loadedCount++;
                            }
                        }
                    });
                    // 删除过期缓存
                    if (expiredKeys.length > 0) {
                        try {
                            const delTrans = db.transaction(['images'], 'readwrite');
                            expiredKeys.forEach(k => delTrans.objectStore('images').delete(k));
                        } catch(e) {}
                    }
                    db.close();
                    resolve(loadedCount);
                };
                
                getAllRequest.onerror = function() {
                    db.close();
                    resolve(loadCachedImagesFromLocalStorage());
                };
            };
            
            request.onupgradeneeded = function(event) {
                const db = event.target.result;
                if (!db.objectStoreNames.contains('images')) {
                    const store = db.createObjectStore('images', { keyPath: 'key' });
                    store.createIndex('timestamp', 'timestamp', { unique: false });
                }
            };
        });
    }
    
    // 从localStorage读取缓存（降级方案）
    function loadCachedImagesFromLocalStorage() {
        try {
            const cachedData = localStorage.getItem(STORAGE_KEY);
            if (cachedData) {
                const cache = JSON.parse(cachedData);
                if (cache.version === CACHE_VERSION && cache.images) {
                    let loadedCount = 0;
                    let expiredCount = 0;
                    const now = Date.now();
                    for (const [key, data] of Object.entries(cache.images)) {
                        if (data && data.base64) {
                            const cachedTime = data.timestamp || 0;
                            if (now - cachedTime > IMAGE_CACHE_TTL) {
                                delete cache.images[key];
                                expiredCount++;
                            } else {
                                imageCache[key] = { src: data.base64, loaded: true };
                                loadedCount++;
                            }
                        }
                    }
                    if (expiredCount > 0) {
                        localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
                    }
                    return loadedCount;
                }
            }
            return 0;
        } catch (e) {
            return 0;
        }
    }
    
    // 检查缓存中是否有指定图片（同步版本，先检查内存缓存）
    function hasCachedImage(key) {
        // 首先检查内存缓存
        if (imageCache[key] && imageCache[key].src) {
            return true;
        }
        return false;
    }

    // 从localStorage检查缓存
    function hasCachedImageFromLocalStorage(key) {
        try {
            const cachedData = localStorage.getItem(STORAGE_KEY);
            if (cachedData) {
                const cache = JSON.parse(cachedData);
                if (cache.images && cache.images[key] && cache.images[key].base64) {
                    imageCache[key] = { src: cache.images[key].base64, loaded: true };
                    return true;
                }
            }
        } catch (e) {
        }
        return false;
    }
    
    // 获取缓存的图片数据（同步版本，先检查内存缓存）
    function getCachedImageSrc(key) {
        // 首先检查内存缓存
        if (imageCache[key] && imageCache[key].src) {
            return imageCache[key].src;
        }
        return null;
    }
    
    // 异步获取缓存的图片数据（检查IndexedDB，复用共享连接避免每次调用都新建连接）
    async function getCachedImageSrcAsync(key) {
        // 首先检查内存缓存
        if (imageCache[key] && imageCache[key].src) {
            return imageCache[key].src;
        }
        // 然后检查 IndexedDB
        let db = sharedDB;
        if (!db) {
            try { db = await dbOpenPromise; } catch (e) { db = null; }
        }
        if (!db) {
            return getCachedImageSrcFromLocalStorage(key);
        }
        return new Promise((resolve) => {
            try {
                const transaction = db.transaction(['images'], 'readonly');
                const store = transaction.objectStore('images');
                const getRequest = store.get(key);

                getRequest.onsuccess = function() {
                    if (getRequest.result && (getRequest.result.base64 || getRequest.result.blob)) {
                        // 检查缓存是否过期
                        const cachedTime = getRequest.result.timestamp || 0;
                        if (Date.now() - cachedTime > IMAGE_CACHE_TTL) {
                            // 删除过期缓存
                            try {
                                const delTrans = db.transaction(['images'], 'readwrite');
                                delTrans.objectStore('images').delete(key);
                            } catch(e) {}
                            resolve(null);
                            return;
                        }
                        let src;
                        if (getRequest.result.blob) {
                            src = URL.createObjectURL(getRequest.result.blob);
                        } else {
                            src = getRequest.result.base64;
                        }
                        imageCache[key] = { src: src, loaded: true };
                        resolve(src);
                    } else {
                        resolve(getCachedImageSrcFromLocalStorage(key));
                    }
                };

                getRequest.onerror = function() {
                    resolve(getCachedImageSrcFromLocalStorage(key));
                };
            } catch (e) {
                resolve(getCachedImageSrcFromLocalStorage(key));
            }
        });
    }
    
    // 从localStorage获取缓存图片
    function getCachedImageSrcFromLocalStorage(key) {
        try {
            const cachedData = localStorage.getItem(STORAGE_KEY);
            if (cachedData) {
                const cache = JSON.parse(cachedData);
                if (cache.images && cache.images[key] && cache.images[key].base64) {
                    // 检查缓存是否过期
                    const cachedTime = cache.images[key].timestamp || 0;
                    if (Date.now() - cachedTime > IMAGE_CACHE_TTL) {
                        delete cache.images[key];
                        localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
                        return null;
                    }
                    const base64 = cache.images[key].base64;
                    imageCache[key] = { src: base64, loaded: true };
                    return base64;
                }
            }
        } catch (e) {
        }
        return null;
    }

    // 保存图片到IndexedDB缓存（复用共享连接，直接存Blob不转base64）
    // meta 可选：{ etag, url }，用于之后与仓库对比检测图片是否被替换
    async function saveToCache(key, imageData, isBlob = false, meta = null) {
        return new Promise(async (resolve) => {
            const db = sharedDB || await dbOpenPromise;
            if (!db) {
                if (!isBlob) saveToCacheLocalStorage(key, imageData);
                resolve();
                return;
            }
            try {
                const transaction = db.transaction(['images'], 'readwrite');
                const store = transaction.objectStore('images');
                const record = { key: key, timestamp: Date.now() };
                if (meta && meta.etag) record.etag = meta.etag;
                if (meta && meta.url) record.url = meta.url;
                if (isBlob) {
                    record.blob = imageData;
                } else {
                    record.base64 = imageData;
                }
                store.put(record);
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => {
                    if (!isBlob) saveToCacheLocalStorage(key, imageData);
                    resolve();
                };
            } catch (e) {
                if (!isBlob) saveToCacheLocalStorage(key, imageData);
                resolve();
            }
        });
    }
    
    // 保存图片到localStorage缓存（降级方案）
    function saveToCacheLocalStorage(key, imageData) {
        try {
            const cachedData = localStorage.getItem(STORAGE_KEY);
            const cache = cachedData ? JSON.parse(cachedData) : { version: CACHE_VERSION, images: {} };
            cache.version = CACHE_VERSION;
            cache.images[key] = { base64: imageData, timestamp: Date.now() };
            
            const jsonStr = JSON.stringify(cache);
            const sizeInBytes = new Blob([jsonStr]).size;
            const maxSize = 5 * 1024 * 1024; // 5MB (localStorage限制)
            
            if (sizeInBytes < maxSize) {
                localStorage.setItem(STORAGE_KEY, jsonStr);
            } else {
            }
        } catch (e) {
        }
    }
    
    // 清理旧缓存（已取消时间限制：缓存永久有效，仅在你手动“清除图片缓存”时才删除）
    function cleanOldCache(cache) {
        // 不再按时间删除任何缓存条目；缓存永久保留，直到用户主动清除缓存重新下载
        return 0;
    }

    // ===== 缓存与仓库图片同步 =====
    // 原理：GitHub Pages 同源返回 ETag（图片内容一变 ETag 就变）。
    // 打开页面后后台用 HEAD 请求对比每张已缓存图片的 ETag，
    // 不一致（或无 ETag 的旧缓存）就重新下载并替换缓存；页面正在显示的图片即时换图。
    // withProgress=true 时显示进度条（用户从“图片缓存”弹窗手动触发）
    async function refreshChangedImages(withProgress = false) {
        try {
            const db = sharedDB || await dbOpenPromise;
            if (!db) return; // 无 IndexedDB（localStorage 降级模式）时跳过批量同步

            const allImages = [];
            for (const [, imageName] of Object.entries(caseImageMap)) {
                allImages.push({ key: imageName, src: buildImgUrl(IMAGE_PATHS.case, imageName) });
            }
            for (const [, imageName] of Object.entries(coolerImageMap)) {
                allImages.push({ key: 'cooler_' + imageName, src: buildImgUrl(IMAGE_PATHS.cooler, imageName) });
            }
            for (const [, imageName] of Object.entries(vgaImageMap)) {
                allImages.push({ key: 'vga_' + imageName, src: buildImgUrl(IMAGE_PATHS.vga, imageName) });
            }

            // 读取 IndexedDB 中已缓存的记录（含 etag）
            const records = await new Promise((resolve) => {
                const tx = db.transaction(['images'], 'readonly');
                const req = tx.objectStore('images').getAll();
                req.onsuccess = () => resolve(req.result || []);
                req.onerror = () => resolve([]);
            });
            const recordMap = {};
            records.forEach(r => { if (r && r.key && (r.blob || r.base64)) recordMap[r.key] = r; });

            // 只检查已缓存的图片
            const cachedItems = allImages.filter(it => recordMap[it.key]);
            if (cachedItems.length === 0) {
                if (withProgress) showToast('本地暂无缓存图片', 'info', 2000);
                return;
            }
            let progressDone = 0;
            if (withProgress) {
                createProgressDisplay();
                updateProgress(0, cachedItems.length);
            }

            const fetchTO = (url, options, timeout) => {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), timeout);
                return fetch(url, { ...options, signal: controller.signal })
                    .then(resp => { clearTimeout(timer); return resp; })
                    .catch(err => { clearTimeout(timer); throw err; });
            };

            let updatedCount = 0;
            let idx = 0;
            const concurrency = 4;

            async function worker() {
                while (idx < cachedItems.length) {
                    const item = cachedItems[idx++];
                    const rec = recordMap[item.key];
                    progressDone++;
                    if (withProgress) updateProgress(progressDone, cachedItems.length);
                    try {
                        const headResp = await fetchTO(item.src, { method: 'HEAD' }, 10000);
                        if (!headResp || !headResp.ok) continue;
                        const remoteEtag = headResp.headers.get('ETag') || '';
                        // ETag 一致 → 仓库图片未变，跳过
                        if (rec.etag && remoteEtag && rec.etag === remoteEtag) continue;
                        // ETag 变了（或旧缓存没有 ETag）→ 重新下载替换缓存
                        const getResp = await fetchTO(item.src, {}, 20000);
                        if (!getResp || !getResp.ok) continue;
                        const blob = await getResp.blob();
                        const etag = getResp.headers.get('ETag') || remoteEtag || '';
                        await saveToCache(item.key, blob, true, { etag: etag, url: item.src });
                        const objectURL = URL.createObjectURL(blob);
                        imageCache[item.key] = { src: objectURL, loaded: true };
                        // 若该图片正显示在页面上，立即替换
                        const shown = document.querySelector('img[data-cache-key="' + item.key.replace(/"/g, '\\"') + '"]');
                        if (shown) shown.src = objectURL;
                        updatedCount++;
                    } catch (e) {
                    }
                }
            }
            await Promise.all(Array.from({ length: Math.min(concurrency, cachedItems.length) }, () => worker()));
            if (withProgress) closeProgressDisplay();
            if (updatedCount > 0) {
                showToast(`检测到仓库图片更新，已替换 ${updatedCount} 张缓存`, 'success', 3000);
            } else if (withProgress) {
                showToast('所有缓存图片均已是最新，无需更新', 'success', 2500);
            }
        } catch (e) {
        }
    }

    // 将图片转换为base64
    function imageToBase64(img) {
        return new Promise((resolve) => {
            try {
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                
                // 压缩图片尺寸（最大512px）
                const maxSize = 512;
                let width = img.width;
                let height = img.height;
                
                if (width > maxSize || height > maxSize) {
                    if (width > height) {
                        height = (height * maxSize) / width;
                        width = maxSize;
                    } else {
                        width = (width * maxSize) / height;
                        height = maxSize;
                    }
                }
                
                canvas.width = width;
                canvas.height = height;
                ctx.drawImage(img, 0, 0, width, height);
                
                // 使用WebP格式压缩
                const base64 = canvas.toDataURL('image/webp', 0.8);
                resolve(base64);
            } catch (e) {
                resolve(null);
            }
        });
    }

    // 智能预加载图片 - 使用requestIdleCallback延迟加载
    async function preloadImages() {
        // 启动时已加载过缓存则跳过，避免重复读取一遍 IndexedDB
        if (Object.keys(imageCache).length === 0) await loadCachedImages();

        // 后台同步仓库中已被替换的图片（不阻塞预加载）
        setTimeout(() => { refreshChangedImages(); }, 3000);
        
        const allImages = [];
        
        for (const [, imageName] of Object.entries(caseImageMap)) {
            allImages.push({ 
                key: imageName, 
                src: buildImgUrl(IMAGE_PATHS.case, imageName),
                type: 'case' 
            });
        }
        for (const [, imageName] of Object.entries(coolerImageMap)) {
            allImages.push({ 
                key: 'cooler_' + imageName, 
                src: buildImgUrl(IMAGE_PATHS.cooler, imageName),
                type: 'cooler' 
            });
        }
        for (const [, imageName] of Object.entries(vgaImageMap)) {
            allImages.push({ 
                key: 'vga_' + imageName, 
                src: buildImgUrl(IMAGE_PATHS.vga, imageName),
                type: 'vga' 
            });
        }

        let index = 0;
        const batchSize = 2; // 每批加载2张图片，减少并发
        
        async function loadBatch() {
            if (index >= allImages.length) {
                isLoadingImages = false;
                return;
            }
            
            const batch = allImages.slice(index, index + batchSize);
            const promises = batch.map(async (item) => {
                // 检查是否已缓存（使用新的缓存检查函数）
                if (hasCachedImage(item.key)) {
                    return; // 已缓存
                }
                
                const img = new Image();
                img.crossOrigin = 'anonymous';
                
                return new Promise((resolve) => {
                    img.onload = async function() {
                        // 转换为 base64 并保存到缓存
                        const base64 = await imageToBase64(img);
                        if (base64) {
                            imageCache[item.key] = { src: base64, loaded: true };
                            saveToCache(item.key, base64);
                        }
                        resolve();
                    };
                    img.onerror = function() {
                        resolve();
                    };
                    // item.src 已由 buildImgUrl 用 encodeURIComponent 编码，无需再编码
                    const encodedSrc = item.src;
                    img.src = encodedSrc;
                });
            });
            
            await Promise.all(promises);
            index += batchSize;
            
            if ('requestIdleCallback' in window) {
                requestIdleCallback(loadBatch, { timeout: 1500 });
            } else {
                setTimeout(loadBatch, 100);
            }
        }
        
        if (!isLoadingImages) {
            isLoadingImages = true;
            
            if ('requestIdleCallback' in window) {
                requestIdleCallback(loadBatch, { timeout: 2000 });
            } else {
                setTimeout(loadBatch, 300);
            }
        }
    }

    // 下载进度显示元素
    let downloadProgressBar = null;
    let downloadProgressText = null;

    // 创建下载进度显示
    function createProgressDisplay() {
        if (downloadProgressBar) return;
        
        // 创建进度条容器
        const container = document.createElement('div');
        container.id = 'downloadProgressContainer';
        container.style.cssText = `
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            background: rgba(0, 0, 0, 0.9);
            border: 2px solid #2563EB;
            border-radius: 12px;
            padding: 20px;
            z-index: 10000;
            width: 80%;
            max-width: 400px;
            box-shadow: 0 0 20px rgba(153, 0, 255, 0.8);
        `;
        
        // 创建标题
        const title = document.createElement('h3');
        title.textContent = '正在下载图片缓存...';
        title.style.cssText = `
            color: #2563EB;
            text-align: center;
            margin: 0 0 15px 0;
            font-size: 18px;
        `;
        container.appendChild(title);
        
        // 创建进度条背景
        const progressBg = document.createElement('div');
        progressBg.style.cssText = `
            width: 100%;
            height: 20px;
            background: #f0f0f0;
            border-radius: 10px;
            overflow: hidden;
            margin-bottom: 10px;
            border: 1px solid #2563EB;
        `;
        container.appendChild(progressBg);
        
        // 创建进度条
        downloadProgressBar = document.createElement('div');
        downloadProgressBar.style.cssText = `
            height: 100%;
            background: linear-gradient(90deg, #2563EB, #1D4ED8);
            border-radius: 8px;
            transition: width 0.3s ease;
            width: 0%;
        `;
        progressBg.appendChild(downloadProgressBar);
        
        // 创建进度文字
        downloadProgressText = document.createElement('div');
        downloadProgressText.style.cssText = `
            color: #2563EB;
            text-align: center;
            font-size: 14px;
        `;
        downloadProgressText.innerHTML = '已下载: <strong>0</strong> 张 &nbsp;|&nbsp; 未下载: <strong>0</strong> 张 &nbsp;|&nbsp; 总计: 0 张 (0%)';
        container.appendChild(downloadProgressText);
        
        // 创建取消按钮
        const cancelBtn = document.createElement('button');
        cancelBtn.textContent = '取消';
        cancelBtn.style.cssText = `
            width: 100%;
            margin-top: 15px;
            padding: 10px;
            background: #fff;
            color: #ff0000;
            border: 1px solid #ff0000;
            border-radius: 6px;
            cursor: pointer;
            font-weight: bold;
        `;
        cancelBtn.onclick = function() {
            window.stop();
            document.body.removeChild(container);
            downloadProgressBar = null;
            downloadProgressText = null;
            showToast('下载已取消', 'warning');
        };
        container.appendChild(cancelBtn);
        
        document.body.appendChild(container);
    }

    // 更新下载进度
    function updateProgress(current, total) {
        if (downloadProgressBar && downloadProgressText) {
            const percentage = Math.round((current / total) * 100);
            const remaining = total - current;
            downloadProgressBar.style.width = percentage + '%';
            downloadProgressText.innerHTML = `已下载: <strong>${current}</strong> 张 &nbsp;|&nbsp; 未下载: <strong>${remaining}</strong> 张 &nbsp;|&nbsp; 总计: ${total} 张 (${percentage}%)`;
        }
    }

    // 关闭进度显示
    function closeProgressDisplay() {
        const container = document.getElementById('downloadProgressContainer');
        if (container) {
            document.body.removeChild(container);
        }
        downloadProgressBar = null;
        downloadProgressText = null;
    }

    // 统计本地图片缓存情况
    function getImageCacheStats() {
        const keys = new Set();
        for (const [, name] of Object.entries(caseImageMap)) keys.add(name);
        for (const [, name] of Object.entries(coolerImageMap)) keys.add('cooler_' + name);
        for (const [, name] of Object.entries(vgaImageMap)) keys.add('vga_' + name);
        let cached = 0;
        keys.forEach((k) => {
            if (imageCache[k] && imageCache[k].src) cached++;
        });
        return { cached: cached, total: keys.size };
    }

    // 打开图片缓存下载选择弹窗
    function openImageDownloadDialog() {
        // 避免重复弹窗
        if (document.getElementById('imageDownloadDialogMask')) return;

        const mask = document.createElement('div');
        mask.id = 'imageDownloadDialogMask';
        mask.style.cssText = `
            position: fixed;
            inset: 0;
            background: rgba(0, 0, 0, 0.55);
            z-index: 10001;
            display: flex;
            align-items: center;
            justify-content: center;
        `;

        const box = document.createElement('div');
        box.style.cssText = `
            background: #fff;
            border-radius: 12px;
            padding: 22px 20px;
            width: 86%;
            max-width: 380px;
            box-shadow: 0 8px 30px rgba(0, 0, 0, 0.35);
        `;

        const title = document.createElement('div');
        title.textContent = '图片缓存';
        title.style.cssText = `
            font-size: 17px;
            font-weight: bold;
            color: #111827;
            text-align: center;
            margin-bottom: 6px;
        `;
        box.appendChild(title);

        const desc = document.createElement('div');
        desc.textContent = '请选择下载方式：';
        desc.style.cssText = `
            font-size: 13px;
            color: #6B7280;
            text-align: center;
            margin-bottom: 10px;
        `;
        box.appendChild(desc);

        // 本地缓存状态
        const stats = getImageCacheStats();
        const statsEl = document.createElement('div');
        statsEl.style.cssText = `
            font-size: 13px;
            color: ${stats.cached === 0 ? '#DC2626' : '#2563EB'};
            background: ${stats.cached === 0 ? '#FEF2F2' : '#EFF6FF'};
            border-radius: 8px;
            padding: 8px 10px;
            text-align: center;
            margin-bottom: 14px;
        `;
        statsEl.innerHTML = `本地已缓存：<strong>${stats.cached}</strong> / ${stats.total} 张` +
            (stats.cached === 0 ? '<br><span style="font-size:11px">未检测到缓存，可能是浏览器禁用了存储或使用了隐私模式</span>' : '');
        box.appendChild(statsEl);

        const btnWrap = document.createElement('div');
        btnWrap.style.cssText = 'display: flex; flex-direction: column; gap: 10px;';

        const makeBtn = (text, sub, bg, color, handler) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.style.cssText = `
                width: 100%;
                padding: 12px 10px;
                background: ${bg};
                color: ${color};
                border: none;
                border-radius: 8px;
                cursor: pointer;
                font-size: 14px;
                font-weight: bold;
                line-height: 1.4;
            `;
            btn.innerHTML = `${text}<br><span style="font-size:11px;font-weight:normal;opacity:0.85">${sub}</span>`;
            btn.onclick = () => {
                document.body.removeChild(mask);
                handler();
            };
            return btn;
        };

        // 选项1：只下载新增/未完成的图片
        btnWrap.appendChild(makeBtn(
            '只下载新增图片',
            '跳过已缓存的图片，只下载缺失的部分（推荐，速度快）',
            '#2563EB', '#fff',
            () => { downloadAllImages(false); }
        ));

        // 选项2：只更新仓库中已被替换的图片（对比ETag，不删除其他缓存）
        btnWrap.appendChild(makeBtn(
            '只更新被替换的图片',
            '对比仓库版本，只重新下载有变动的图片，不删除其他缓存',
            '#fff', '#DC2626',
            () => { refreshChangedImages(true); }
        ));

        box.appendChild(btnWrap);

        // 取消按钮
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = '取消';
        cancel.style.cssText = `
            width: 100%;
            margin-top: 12px;
            padding: 9px;
            background: #F3F4F6;
            color: #374151;
            border: none;
            border-radius: 8px;
            cursor: pointer;
            font-size: 13px;
        `;
        cancel.onclick = () => document.body.removeChild(mask);
        box.appendChild(cancel);

        mask.appendChild(box);
        mask.onclick = (e) => { if (e.target === mask) document.body.removeChild(mask); };
        document.body.appendChild(mask);
    }

    // 下载所有图片并缓存（带进度显示）
    // forceRedownload=true 时先清空本地缓存再从仓库重新下载
    async function downloadAllImages(forceRedownload) {
        if (forceRedownload) {
            // 清空内存缓存
            for (const key in imageCache) {
                delete imageCache[key];
            }
            // 先关闭共享连接，否则 deleteDatabase 会被阻塞
            try {
                if (sharedDB) { sharedDB.close(); sharedDB = null; }
                dbOpenPromise = null;
            } catch(e) {}
            // 清除 IndexedDB
            try {
                await new Promise((resolve) => {
                    const req = indexedDB.deleteDatabase('ImageCacheDB');
                    req.onsuccess = req.onerror = req.onblocked = () => resolve();
                });
            } catch(e) {}
            // 重新建立连接
            openImageDB();
            // 清除 localStorage
            try {
                localStorage.removeItem(STORAGE_KEY);
            } catch(e) {}
            showToast('已清空本地缓存，开始重新下载...', 'info', 2000);
            await new Promise(r => setTimeout(r, 500));
        } else {
            // 首先加载已有的缓存（异步）
            const existingCacheCount = await loadCachedImages();
        }
        
        const allImages = [];
        
        // 收集所有机箱图片
        for (const [, imageName] of Object.entries(caseImageMap)) {
            allImages.push({ 
                key: imageName, 
                src: buildImgUrl(IMAGE_PATHS.case, imageName),
                type: 'case' 
            });
        }
        // 收集所有散热器图片
        for (const [, imageName] of Object.entries(coolerImageMap)) {
            allImages.push({ 
                key: 'cooler_' + imageName, 
                src: buildImgUrl(IMAGE_PATHS.cooler, imageName),
                type: 'cooler' 
            });
        }
        // 收集所有显卡图片
        for (const [, imageName] of Object.entries(vgaImageMap)) {
            allImages.push({ 
                key: 'vga_' + imageName, 
                src: buildImgUrl(IMAGE_PATHS.vga, imageName),
                type: 'vga' 
            });
        }
        
        if (allImages.length === 0) {
            showToast('没有需要下载的图片', 'info');
            return;
        }
        
        // 创建进度显示
        createProgressDisplay();
        updateProgress(0, allImages.length);
        
        let completed = 0;
        let successCount = 0;
        let failCount = 0;
        let skippedCount = 0;
        const maxConcurrent = 12; // 降低并发数，减少瞬时超时失败
        let progressDirty = false;
        let progressRafId = null;
        // 节流进度更新：避免每张都触发 DOM 重排
        function scheduleProgressUpdate() {
            if (progressDirty) return;
            progressDirty = true;
            const update = () => {
                progressDirty = false;
                updateProgress(completed, allImages.length);
            };
            if (progressRafId) cancelAnimationFrame(progressRafId);
            progressRafId = requestAnimationFrame(update);
        }

        // blob 转 base64（比 canvas 重绘快得多）—— 仅用于 localStorage 降级
        function blobToBase64(blob) {
            return new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });
        }

        // 带超时的 fetch，使用 AbortController 确保超时后连接被释放
        function fetchWithTimeout(url, options, timeout = 20000) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeout);
            return fetch(url, { ...options, signal: controller.signal })
                .then(resp => { clearTimeout(timer); return resp; })
                .catch(err => {
                    clearTimeout(timer);
                    if (err.name === 'AbortError') throw new Error('timeout');
                    throw err;
                });
        }

        // 并发池模式：完成一个立即补充一个，不等待整批
        let index = 0;
        const activePromises = new Set();
        const pendingSaves = [];

        async function downloadOne(item) {
            // 非强制模式：跳过已缓存的图片（loadCachedImages 已加载到内存）
            if (!forceRedownload && imageCache[item.key] && imageCache[item.key].src) {
                completed++;
                successCount++;
                skippedCount++;
                scheduleProgressUpdate();
                return;
            }
            const maxRetries = 3; // 失败重试3次，应对网络抖动
            let lastErr = null;
            for (let attempt = 0; attempt <= maxRetries; attempt++) {
                try {
                    const encodedSrc = item.src;
                    const resp = await fetchWithTimeout(encodedSrc, { mode: 'cors' });
                    if (!resp.ok) throw new Error('HTTP ' + resp.status);
                    const blob = await resp.blob();
                    const objectURL = URL.createObjectURL(blob);
                    imageCache[item.key] = { src: objectURL, loaded: true };
                    pendingSaves.push(saveToCache(item.key, blob, true, { etag: resp.headers.get('ETag') || '', url: item.src }));
                    successCount++;
                    lastErr = null;
                    break;
                } catch (e) {
                    lastErr = e;
                    if (attempt < maxRetries) {
                        // 短暂退避后重试
                        await new Promise(r => setTimeout(r, 300 * (attempt + 1)));
                    }
                }
            }
            if (lastErr) {
                failCount++;
                if (!window.failedImages) window.failedImages = [];
                window.failedImages.push({ key: item.key, src: item.src, type: item.type, error: lastErr.message });
                console.warn('[图片下载失败]', item.key, lastErr.message, item.src);
            }
            completed++;
            scheduleProgressUpdate();
        }

        async function pool() {
            while (index < allImages.length) {
                // 控制并发数
                while (activePromises.size >= maxConcurrent) {
                    await Promise.race(activePromises);
                }
                const item = allImages[index++];
                const p = downloadOne(item).then(() => {
                    activePromises.delete(p);
                });
                activePromises.add(p);
            }
            // 等待所有活跃任务完成
            await Promise.all(activePromises);
        }

        await pool();
        // 不阻塞等待 IndexedDB 写入完成，让写入在后台继续，下载完立即显示结果
        // （写入是异步的，不影响用户感知的下载速度）
        if (pendingSaves.length > 0) {
            Promise.allSettled(pendingSaves).then(() => {
            });
        }
        
        // 关闭进度显示
        closeProgressDisplay();
        
        // 显示缓存大小信息
        try {
            const cachedData = localStorage.getItem(STORAGE_KEY);
            if (cachedData) {
                const sizeInBytes = new Blob([cachedData]).size;
                const sizeInMB = (sizeInBytes / 1024 / 1024).toFixed(2);
            }
        } catch (e) {
        }
        
        // 显示结果
        if (failCount === 0) {
            if (!forceRedownload && skippedCount > 0) {
                showToast(`下载完成！新增 ${successCount - skippedCount} 张，跳过已缓存 ${skippedCount} 张`, 'success', 5000);
            } else {
                showToast(`全部下载完成！共 ${successCount} 张图片已缓存`, 'success', 5000);
            }
        } else {
            showToast(`下载完成！成功 ${successCount} 张，失败 ${failCount} 张`, 'warning', 5000);
        }
        // 缓存未成功写入时给出提示
        const finalStats = getImageCacheStats();
        if (finalStats.cached < finalStats.total * 0.9) {
            showToast(`注意：本地仅缓存 ${finalStats.cached}/${finalStats.total} 张，浏览器的存储可能被限制`, 'warning', 6000);
        }
    }

    // 注意：clearImageCache 的唯一定义在文件后部（自动清理版），此处不再重复声明

    // 查看缓存状态（检查IndexedDB）
    async function checkCacheStatus() {
        return new Promise((resolve) => {
            const request = indexedDB.open('ImageCacheDB', 1);
            
            request.onerror = function() {
                // IndexedDB不可用，检查localStorage
                checkCacheStatusLocalStorage(resolve);
            };
            
            request.onsuccess = function(event) {
                const db = event.target.result;
                const transaction = db.transaction(['images'], 'readonly');
                const store = transaction.objectStore('images');
                const getAllRequest = store.getAll();
                
                getAllRequest.onsuccess = function() {
                    const images = getAllRequest.result || [];
                    const count = images.length;
                    
                    // 统计各类型图片数量
                    let caseCount = 0;
                    let coolerCount = 0;
                    let vgaCount = 0;
                    
                    images.forEach((item) => {
                        if (item.key.startsWith('cooler_')) coolerCount++;
                        else if (item.key.startsWith('vga_')) vgaCount++;
                        else caseCount++;
                    });
                    
                    // 计算缓存大小（估算）
                    let totalSizeInBytes = 0;
                    images.forEach((item) => {
                        if (item.base64) {
                            totalSizeInBytes += item.base64.length * 0.75; // base64大约增加33%
                        }
                    });
                    const sizeInMB = (totalSizeInBytes / 1024 / 1024).toFixed(2);
                    
                    const message = `缓存状态:\n机箱图片: ${caseCount} 张\n散热器图片: ${coolerCount} 张\n显卡图片: ${vgaCount} 张\n总计: ${count} 张\n缓存大小: ${sizeInMB} MB`;
                    
                    showToast(message, 'info', 8000);
                    
                    db.close();
                    resolve({ count, size: parseFloat(sizeInMB), caseCount, coolerCount, vgaCount });
                };
                
                getAllRequest.onerror = function() {
                    db.close();
                    checkCacheStatusLocalStorage(resolve);
                };
            };
            
            request.onupgradeneeded = function(event) {
                const db = event.target.result;
                if (!db.objectStoreNames.contains('images')) {
                    const store = db.createObjectStore('images', { keyPath: 'key' });
                    store.createIndex('timestamp', 'timestamp', { unique: false });
                }
            };
        });
    }
    
    // 查看缓存状态（localStorage版本）
    function checkCacheStatusLocalStorage(resolve) {
        try {
            const cachedData = localStorage.getItem(STORAGE_KEY);
            if (!cachedData) {
                showToast('缓存为空，请先下载图片', 'info', 5000);
                if (resolve) resolve({ count: 0, size: 0 });
                return { count: 0, size: 0 };
            }
            
            const cache = JSON.parse(cachedData);
            const count = cache.images ? Object.keys(cache.images).length : 0;
            const sizeInBytes = new Blob([cachedData]).size;
            const sizeInMB = (sizeInBytes / 1024 / 1024).toFixed(2);
            
            // 统计各类型图片数量
            let caseCount = 0;
            let coolerCount = 0;
            let vgaCount = 0;
            
            if (cache.images) {
                for (const key of Object.keys(cache.images)) {
                    if (key.startsWith('cooler_')) coolerCount++;
                    else if (key.startsWith('vga_')) vgaCount++;
                    else caseCount++;
                }
            }
            
            const message = `缓存状态:\n机箱图片: ${caseCount} 张\n散热器图片: ${coolerCount} 张\n显卡图片: ${vgaCount} 张\n总计: ${count} 张\n缓存大小: ${sizeInMB} MB`;
            
            showToast(message, 'info', 8000);
            
            const result = { count, size: parseFloat(sizeInMB), caseCount, coolerCount, vgaCount };
            if (resolve) resolve(result);
            return result;
        } catch (e) {
            showToast('检查缓存状态失败', 'error');
            const result = { count: 0, size: 0 };
            if (resolve) resolve(result);
            return result;
        }
    }

    // 显示机箱图片 - 优化版本（优先使用本地缓存）
    async function showCaseImage(caseName) {
        const container = document.getElementById('caseImageContainer');
        const imageElement = document.getElementById('caseImage');
        const placeholder = document.getElementById('caseImagePlaceholder');
        
        if (caseName && caseImageMap[caseName]) {
            const imageName = caseImageMap[caseName];
            imageElement.dataset.cacheKey = imageName;
            
            // 先检查内存缓存
            let cachedSrc = getCachedImageSrc(imageName);
            if (cachedSrc) {
                imageElement.src = cachedSrc;
                imageElement.style.display = 'block';
                placeholder.style.display = 'none';
                return;
            }
            
            // 显示加载中状态
            placeholder.innerHTML = '加载中...';
            placeholder.style.display = 'block';
            imageElement.style.display = 'none';
            
            // 异步检查IndexedDB缓存
            cachedSrc = await getCachedImageSrcAsync(imageName);
            if (cachedSrc) {
                imageElement.src = cachedSrc;
                imageElement.style.display = 'block';
                placeholder.style.display = 'none';
                return;
            }
            
            // 如果不在缓存中，从网络加载图片
            const img = new Image();
            img.crossOrigin = 'anonymous';
            
            img.onload = async function() {
                imageElement.src = img.src;
                imageElement.style.display = 'block';
                placeholder.style.display = 'none';
                
                // 转换为 base64 并保存到缓存
                const base64 = await imageToBase64(img);
                if (base64) {
                    imageCache[imageName] = { src: base64, loaded: true };
                    await saveToCache(imageName, base64);
                }
            };
            
            img.onerror = function() {
                imageElement.style.display = 'none';
                placeholder.style.display = 'block';
                placeholder.innerHTML = '图片<br>未找到';
            };
            
            img.src = buildImgUrl(IMAGE_PATHS.case, imageName);
        } else {
            imageElement.style.display = 'none';
            delete imageElement.dataset.cacheKey;
            placeholder.style.display = 'block';
            placeholder.innerHTML = '请选择机箱<br>查看图片';
        }
    }

    // 显示散热器图片 - 优化版本（优先使用本地缓存）
    async function showCoolerImage(coolerName) {
        const imageElement = document.getElementById('coolerImage');
        const placeholder = document.getElementById('coolerImagePlaceholder');

        if (coolerName && coolerImageMap[coolerName]) {
            const imageName = coolerImageMap[coolerName];
            const cacheKey = 'cooler_' + imageName;
            imageElement.dataset.cacheKey = cacheKey;

            // 先检查内存缓存
            let cachedSrc = getCachedImageSrc(cacheKey);
            if (cachedSrc) {
                imageElement.src = cachedSrc;
                imageElement.style.display = 'block';
                placeholder.style.display = 'none';
                return;
            }

            // 显示加载中状态
            placeholder.innerHTML = '加载中...';
            placeholder.style.display = 'block';
            imageElement.style.display = 'none';
            
            // 异步检查IndexedDB缓存
            cachedSrc = await getCachedImageSrcAsync(cacheKey);
            if (cachedSrc) {
                imageElement.src = cachedSrc;
                imageElement.style.display = 'block';
                placeholder.style.display = 'none';
                return;
            }
            
            const img = new Image();
            img.crossOrigin = 'anonymous';
            
            img.onload = async function() {
                imageElement.src = img.src;
                imageElement.style.display = 'block';
                placeholder.style.display = 'none';
                
                // 转换为 base64 并保存到缓存
                const base64 = await imageToBase64(img);
                if (base64) {
                    imageCache[cacheKey] = { src: base64, loaded: true };
                    await saveToCache(cacheKey, base64);
                }
            };
            
            img.onerror = function() {
                imageElement.style.display = 'none';
                placeholder.style.display = 'block';
                placeholder.innerHTML = '图片<br>未找到';
            };
            
            img.src = buildImgUrl(IMAGE_PATHS.cooler, imageName);
        } else {
            imageElement.style.display = 'none';
            delete imageElement.dataset.cacheKey;
            placeholder.style.display = 'block';
            placeholder.innerHTML = '请选择散热器<br>查看图片';
        }
    }

    // 显示显卡图片 - 优先使用本地缓存
    async function showVgaImage(vgaName) {
        const imageElement = document.getElementById('vgaImage');
        const placeholder = document.getElementById('vgaImagePlaceholder');

        if (vgaName && vgaImageMap[vgaName]) {
            const imageName = vgaImageMap[vgaName];
            const cacheKey = 'vga_' + imageName;
            imageElement.dataset.cacheKey = cacheKey;

            // 先检查内存缓存
            let cachedSrc = getCachedImageSrc(cacheKey);
            if (cachedSrc) {
                imageElement.src = cachedSrc;
                imageElement.style.display = 'block';
                placeholder.style.display = 'none';
                return;
            }

            // 显示加载中状态
            placeholder.innerHTML = '加载中...';
            placeholder.style.display = 'block';
            imageElement.style.display = 'none';
            
            // 异步检查IndexedDB缓存
            cachedSrc = await getCachedImageSrcAsync(cacheKey);
            if (cachedSrc) {
                imageElement.src = cachedSrc;
                imageElement.style.display = 'block';
                placeholder.style.display = 'none';
                return;
            }
            
            const img = new Image();
            img.crossOrigin = 'anonymous';
            
            img.onload = async function() {
                imageElement.src = img.src;
                imageElement.style.display = 'block';
                placeholder.style.display = 'none';
                
                // 转换为 base64 并保存到缓存
                const base64 = await imageToBase64(img);
                if (base64) {
                    imageCache[cacheKey] = { src: base64, loaded: true };
                    await saveToCache(cacheKey, base64);
                }
            };
            
            img.onerror = function() {
                imageElement.style.display = 'none';
                placeholder.style.display = 'block';
                placeholder.innerHTML = '图片<br>未找到';
            };
            
            img.src = buildImgUrl(IMAGE_PATHS.vga, imageName);
        } else {
            imageElement.style.display = 'none';
            delete imageElement.dataset.cacheKey;
            placeholder.style.display = 'block';
            placeholder.innerHTML = '请选择显卡<br>查看图片';
        }
    }

    // 中文类目映射表
    const categoryMap = {
        'cpu': 'CPU',
        'ram': '内存',
        'board': '主板',
        'cooler': '散热器',
        'fan': '风扇',
        'power': '电源',
        'other': '其他配件',
        'vga': '显卡',
        'ssd': '固态硬盘',
        'hdd': '机械硬盘',
        'case': '机箱',
        // 反向映射（中文转英文）
        'CPU': 'cpu',
        '内存': 'ram',
        '主板': 'board',
        '散热器': 'cooler',
        '风扇': 'fan',
        '电源': 'power',
        '其他配件': 'other',
        '显卡': 'vga',
        '固态硬盘': 'ssd',
        '机械硬盘': 'hdd',
        '机箱': 'case'
    };

    // 全局变量存储右键选中的配件信息
    let selectedItem = {
        type: '',
        index: -1
    };
    
    // 强制加载最新数据（不从localStorage加载）
    function loadData() {
        // 直接返回当前HTML中定义的defaultData
        return JSON.parse(JSON.stringify(defaultData));
    }

    // 保存数据到localStorage
    function saveData() {
        localStorage.setItem("productData", JSON.stringify(data));
    }

    // 初始化数据：首次真正访问时再深拷贝 defaultData，避免启动时同步克隆整份报价数据阻塞首屏
    let _dataStore = null;
    function getDataStore() {
        if (!_dataStore) _dataStore = loadData();
        return _dataStore;
    }
    const data = new Proxy({}, {
        get: function (target, prop) { return getDataStore()[prop]; },
        set: function (target, prop, value) { getDataStore()[prop] = value; return true; },
        has: function (target, prop) { return prop in getDataStore(); },
        ownKeys: function () { return Reflect.ownKeys(getDataStore()); },
        getOwnPropertyDescriptor: function (target, prop) {
            return Object.getOwnPropertyDescriptor(getDataStore(), prop);
        }
    });

    // 鲁大师跑分字典
    const ludashiScores = {
        cpu: {
            // ========== Intel 至强 ==========
            "E5-2666V3": 382000,
            // ========== Intel 12代 ==========
            "i3-12100F": 410809, "i3-12100": 410809,
            "i5-12400F": 480000, "i5-12400": 480000,
            "i5-12490F": 490000,
            "i5-12600KF": 690000, "i5-12600K": 690000,
            "i7-12700KF": 780000, "i7-12700K": 780000,
            // ========== Intel 13代 ==========
            "i3-13100F": 444790, "i3-13100": 444790,
            "i5-13400F": 620000, "i5-13400": 620000,
            "i5-13600KF": 780000, "i5-13600K": 780000,
            "i7-13700KF": 950000, "i7-13700K": 950000,
            // ========== Intel 14代 ==========
            "i3-14100F": 445951, "i3-14100": 445951,
            "i5-14400F": 630000, "i5-14400": 630000,
            "i5-14490F": 640000,
            "i5-14600KF": 898251, "i5-14600K": 898251,
            "i7-14700KF": 1112887,
            "i7-14790F": 1100000,
            "i9-14900KF": 1257674, "i9-14900K": 1257674,
            // ========== Intel Ultra 200S（酷睿U系列）==========
            "Ultra 5 225F": 695000, "Ultra 5 225": 705783,
            "Ultra 5 230F": 720429, "Ultra 5 230": 730000,
            "Ultra 5 245KF": 883408, "Ultra 5 245K": 894297,
            "Ultra 5 250K": 994297,
            "Ultra 7 265KF": 1151665, "Ultra 7 265K": 1173547,
            "Ultra 7 270K": 1223188,
            "Ultra 9 285K": 1323188,
            "酷睿 U5 225F 盒装": 695000, "酷睿 U5 225 盒装 带核显": 705783,
            "酷睿 U5 230F 盒装": 720429,
            "酷睿 U5 245KF 盒装": 883408,
            "酷睿 U5 250K PLUS 盒装": 994297,
            "酷睿 U7 265KF 盒装": 1151665, "酷睿 U7 265K 盒装": 1173547,
            "酷睿 U7 270K PLUS 盒装": 1223188,
            "酷睿 U9 285K 盒装": 1323188,
            // ========== AMD 锐龙5000 ==========
            "R5-5500": 473613, "R5-5500GT": 595311, "R5-5500X3D": 858251,
            "R5-5600": 599252, "R5-5600X": 599432,
            "R7-5700X": 720412,
            // ========== AMD 锐龙7000 ==========
            "R5-7500F": 732871,
            "R7-7800X3D": 933217,
            // ========== AMD 锐龙9000 ==========
            "R5-9600X": 948398,
            "R7-9700X": 1087080,
            "R9-9900X": 1160675, "R9-9950X": 1384658,
            "R7-9800X 3D": 995755,
            "R7-9850X 3D": 1054932,
            "R9 9950X3D": 1453363
        },
        vga: {
            // ========== NVIDIA RTX 50系列 ==========
            "RTX5090": 1926234,
            "RTX5090D": 1920648,
            "RTX5090D V2": 1890330,
            "RTX5080": 1159305,
            "RTX5070TI": 934393,
            "RTX5070": 771701,
            "RTX5060TI": 518807,
            "RTX5060": 462463,
            "RTX5050": 328487,
            // ========== NVIDIA RTX 40系列 ==========
            "RTX4090": 1399461,
            "RTX4090D": 1260258,
            "RTX4080SUPER": 984293,
            "RTX4080": 969772,
            "RTX4070SUPER": 674561,
            "RTX4070TI": 723928,
            "RTX4070": 544371,
            "RTX4060TI": 425468,
            "RTX4060": 359793,
            // ========== NVIDIA RTX 30系列 ==========
            "RTX3090TI": 910194,
            "RTX3090": 813194,
            "RTX3080TI": 806853,
            "RTX3080": 750771,
            "RTX3070TI": 589739,
            "RTX3070": 534937,
            "RTX3060TI": 463690,
            "RTX3060": 349159,
            "RTX3050": 211116,
            // ========== NVIDIA GTX系列 ==========
            "GTX1660S": 320000,
            "GTX1660": 300000,
            "GTX1650": 250000,
            "GTX1080TI": 447861,
            "GTX1080": 335670,
            "GTX1070TI": 280000,
            "GTX1060": 280000,
            // ========== AMD RX 9000系列 ==========
            "RX9070XT": 999270,
            "RX9070": 900164,
            "RX9070GRE": 712745,
            "RX9060XT": 507824,
            "RX9060": 500000,
            // ========== AMD RX 7000系列 ==========
            "RX7900XTX": 1238361,
            "RX7900XT": 1008653,
            "RX7900GRE": 816334,
            "RX7800XT": 767843,
            "RX7700XT": 617035,
            "RX7650GRE": 414671,
            "RX7600XT": 404353,
            "RX7600": 411871,
            // ========== AMD RX 6000系列 ==========
            "RX6950XT": 865439,
            "RX6900XT": 821045,
            "RX6800XT": 778396,
            "RX6800": 646024,
            "RX6750XT": 535729,
            "RX6750GRE": 510557,
            "RX6700XT": 509487,
            "RX6650XT": 392927,
            "RX6600XT": 383347,
            "RX6600": 330714,
            "RX6500XT": 182031,
            // ========== NVIDIA Quadro系列 ==========
            "Quadro RTX A6000": 450000,
            "Quadro RTX A5500": 400000,
            "Quadro RTX A4500": 350000,
            "Quadro RTX A4000": 490000,
            "Quadro RTX A2000": 250000,
            "Quadro RTX A1000": 150000,
            "Quadro RTX A400": 50000,
            "Quadro RTX 5000": 406200,
            "Quadro RTX 4000": 326171,
            "Quadro RTX 3000": 250000,
            "Quadro RTX 2000": 180000,
            "Quadro RTX 2000-Ada": 300000,
            "Quadro P6000": 425813,
            "Quadro P5000": 308936,
            "Quadro P4000": 242432,
            "Quadro P2000": 160814,
            "Quadro P1000": 80000,
            "Quadro P620": 50000,
            "Quadro P600": 40000,
            "Quadro K6000": 200000,
            "Quadro K620": 30000,
            "Quadro K420": 25000,
            "Quadro K600": 35000,
            "Quadro M4000": 117882,
            "Quadro T600": 90000,
            "Quadro T1000": 120000,
            // ========== Intel Arc系列 ==========
            "B580": 426010,
            "B750": 380000,
            "A770": 350000,
            "A750": 326010,
            "A580": 250000,
            "A380": 137768,
            // ========== NVIDIA TITAN系列 ==========
            "TITAN RTX": 596771,
            "TITAN V": 526259,
            "TITAN Xp": 472426,
            // ========== 其他 ==========
            "GT730": 50000,
            "GT610": 30000,
            "GT1030": 60000,
            // ========== 核显 ==========
            "Intel UHD": 50000,
            "AMD Vega": 80000,
            "AMD Radeon": 70000
        },
        ram: {
            "3200": 98000, "3600": 115000, "5600": 145000,
            "6000": 158000, "6400": 172000, "6800": 185000,
            "7200": 198000, "8000": 220000,
            "DDR3": 42000, "DDR4": 98000, "DDR5": 158000
        },
        ssd: {
            // ========== PCIe 5.0 NVMe ==========
            "PCIe 5.0 2T": 480000, "PCIe 5.0 1T": 450000,
            "PCIe 5.0 512G": 420000, "PCIe 5.0 256G": 380000,
            // ========== PCIe 4.0 NVMe ==========
            "PCIe 4.0 2T": 380000, "PCIe 4.0 1T": 350000,
            "PCIe 4.0 512G": 320000, "PCIe 4.0 256G": 280000,
            // ========== PCIe 3.0 NVMe ==========
            "PCIe 3.0 2T": 200000, "PCIe 3.0 1T": 180000,
            "PCIe 3.0 512G": 160000, "PCIe 3.0 256G": 140000,
            // ========== SATA SSD ==========
            "SATA 2T": 80000, "SATA 1T": 70000,
            "SATA 512G": 60000, "SATA 256G": 50000,
            // ========== 按容量匹配（默认PCIe 4.0）==========
            "2T": 350000, "1T": 320000,
            "512G": 280000, "500G": 280000, "256G": 240000, "128G": 200000,
            // ========== 按速度匹配 ==========
            "7050": 360000, "7250": 375000, "7400": 385000,
            "7000": 340000, "7200": 350000,
            "6700": 300000, "6800": 310000,
            "6300": 299000, "6000": 295000, "5000": 290000,
            "PCIE 4.0": 310000, "PCIE 3.0": 160000, "PCIE 5.0": 450000
        }
    };

    // 配件功耗字典（W瓦）- 基于Intel/AMD/NVIDIA官方数据及网络资料
    const powerConsumption = {
        cpu: {
            // ========== Intel 至强 ==========
            "E5-2666V3": 85,
            // ========== Intel 12代 ==========
            "i3-12100F": 58, "i3-12100": 60,
            "i5-12400F": 65, "i5-12400": 65,
            "i5-12490F": 65,
            "i5-12600KF": 125, "i5-12600K": 125,
            "i7-12700KF": 150, "i7-12700K": 150,
            // ========== Intel 13代 ==========
            "i3-13100F": 58, "i3-13100": 60,
            "i5-13400F": 65, "i5-13400": 65,
            "i5-13600KF": 125, "i5-13600K": 125,
            "i7-13700KF": 150, "i7-13700K": 150,
            // ========== Intel 14代 ==========
            "i3-14100F": 58, "i3-14100": 60,
            "i5-14400F": 65, "i5-14400": 65,
            "i5-14490F": 65,
            "i5-14600KF": 125, "i5-14600K": 125,
            "i7-14700KF": 150, "i7-14700K": 150,
            "i7-14790F": 150,
            "i9-14900KF": 165, "i9-14900K": 165,
            // ========== Intel Ultra 200S（酷睿U系列）==========
            "Ultra 5 225F": 54, "Ultra 5 225": 54,
            "Ultra 5 230F": 59, "Ultra 5 230": 59,
            "Ultra 5 245KF": 105, "Ultra 5 245K": 105,
            "Ultra 5 250K": 125,
            "Ultra 7 265KF": 125, "Ultra 7 265K": 125,
            "Ultra 7 270K": 150,
            "Ultra 9 285K": 125,
            "酷睿 U5 225F 盒装": 54, "酷睿 U5 225 盒装 带核显": 54,
            "酷睿 U5 230F 盒装": 59,
            "酷睿 U5 245KF 盒装": 105,
            "酷睿 U5 250K PLUS 盒装": 125,
            "酷睿 U7 265KF 盒装": 125, "酷睿 U7 265K 盒装": 125,
            "酷睿 U7 270K PLUS 盒装": 150,
            "酷睿 U9 285K 盒装": 125,
            // ========== AMD 锐龙5000 ==========
            "R5-5500": 65, "R5-5500GT": 65, "R5-5500X3D": 60,
            "R5-5600": 65, "R5-5600X": 65,
            "R7-5700X": 80,
            // ========== AMD 锐龙7000 ==========
            "R5-7500F": 65,
            "R7-7800X3D": 120,
            // ========== AMD 锐龙9000 ==========
            "R5-9600X": 120,
            "R7-9700X": 120,
            "R9-9900X": 170, "R9-9950X": 170,
            "R9 9950X3D": 170,
            "R7-9800X 3D": 120, "R7-9850X 3D": 170
        },
        vga: {
            // ========== NVIDIA RTX 50系列 ==========
            "RTX5090": 575, "RTX5090D": 575,
            "RTX5080": 360,
            "RTX5070TI": 300, "RTX5070": 250,
            "RTX5060TI": 180, "RTX5060": 170,
            "RTX5050": 150,
            // ========== NVIDIA RTX 40系列 ==========
            "RTX4090": 450, "RTX4090D": 450,
            "RTX4080SUPER": 320, "RTX4080": 320,
            "RTX4070SUPER": 220, "RTX4070TI": 285, "RTX4070": 200,
            "RTX4060TI": 165, "RTX4060": 115,
            // ========== NVIDIA RTX 30系列 ==========
            "RTX3090TI": 450, "RTX3090": 350,
            "RTX3080TI": 350, "RTX3080": 320,
            "RTX3070TI": 290, "RTX3070": 220,
            "RTX3060TI": 200, "RTX3060": 170, "RTX3050": 130,
            // ========== NVIDIA GTX系列 ==========
            "GTX1660S": 125, "GTX1660": 120,
            "GTX1650": 75, "GTX1080TI": 250,
            "GTX1080": 180, "GTX1070TI": 180, "GTX1060": 120,
            // ========== AMD RX 9000系列 ==========
            "RX9070XT": 304, "RX9070": 220, "RX9070GRE": 220,
            "RX9060XT": 180, "RX9060": 132,
            // ========== AMD RX 7000系列 ==========
            "RX7900XTX": 355, "RX7900XT": 300, "RX7900GRE": 260,
            "RX7800XT": 263, "RX7700XT": 245,
            "RX7650GRE": 170, "RX7600XT": 190, "RX7600": 165,
            // ========== AMD RX 6000系列 ==========
            "RX6950XT": 335, "RX6900XT": 300,
            "RX6800XT": 300, "RX6800": 250,
            "RX6750XT": 250, "RX6750GRE": 170, "RX6700XT": 230,
            "RX6650XT": 176, "RX6600XT": 160, "RX6600": 100,
            "RX6500XT": 107, "RX6400": 53,
            // ========== NVIDIA Quadro系列 ==========
            "Quadro RTX A6000": 300, "Quadro RTX A5500": 230,
            "Quadro RTX A4500": 140, "Quadro RTX A4000": 140,
            "Quadro RTX A2000": 70, "Quadro RTX A1000": 50, "Quadro RTX A400": 50,
            "Quadro RTX 5000": 230, "Quadro RTX 4000": 160,
            "Quadro RTX 3000": 80, "Quadro RTX 2000": 75,
            "Quadro RTX 2000-Ada": 100,
            "Quadro P6000": 250, "Quadro P5000": 180, "Quadro P4000": 105,
            "Quadro P2000": 75, "Quadro P1000": 47, "Quadro P620": 40,
            "Quadro P600": 40, "Quadro K6000": 250, "Quadro K620": 40,
            "Quadro K420": 30, "Quadro K600": 40, "Quadro M4000": 100,
            "Quadro T600": 30, "Quadro T1000": 50,
            // ========== Intel Arc系列 ==========
            "B580": 190, "B750": 180, "A770": 225,
            "A750": 225, "A580": 175, "A380": 75,
            // ========== NVIDIA TITAN系列 ==========
            "TITAN RTX": 280, "TITAN V": 250, "TITAN Xp": 250,
            // ========== 其他 ==========
            "GT730": 30, "GT610": 30, "GT1030": 30,
            "RX6500XT": 107,
            // ========== 核显 ==========
            "Intel UHD": 15, "AMD Vega": 15, "AMD Radeon": 15
        },
        ram: {
            // DDR4 每8GB约3W
            "8G DDR4": 3, "16G DDR4": 5,
            "32G DDR4": 8, "64G DDR4": 12,
            // DDR5 每8GB约4W
            "8G DDR5": 4, "16G DDR5": 6,
            "32G DDR5": 10, "64G DDR5": 15,
            // 默认估算
            "DDR4": 5, "DDR5": 6
        },
        board: {
            // 主板功耗约30-50W
            "Z790": 45, "Z690": 45,
            "B760": 35, "B660": 35,
            "H770": 35,
            "Z890": 45, "B860": 35,
            "X670E": 50, "X670": 50,
            "B650E": 45, "B650": 40,
            "A620":  30,
            "default": 35
        },
        cooler: {
            // 散热器功耗约3-10W
            "双塔": 8, "双塔式": 8,
            "单塔": 5, "单塔式": 5,
            "水冷": 40, "240": 38, "280": 39, "360": 42,
            "下压": 5, "默认": 5
        },
        ssd: {
            // 固态硬盘功耗约3-8W
            "1T": 5, "2T": 7, "4T": 10,
            "500G": 4, "512G": 4,
            "256G": 3, "128G": 2,
            "默认": 4
        },
        hdd: {
            // 机械硬盘约8-12W（读写时）
            "default": 10
        },
        fan: {
            // 每把风扇约2-5W
            "每把": 3
        },
        power: {
            // 电源自身功耗（转换效率约85%时）
            "300W": 15, "350W": 18, "400W": 22,
            "450W": 25, "500W": 30, "550W": 35,
            "600W": 38, "650W": 42, "700W": 45,
            "750W": 50, "800W": 55, "850W": 60,
            "900W": 65, "1000W": 75, "1200W": 90,
            "default": 30
        }
    };

    // 跑分/功耗匹配用的键数组：预先排序一次，避免每次 calc 都重复排序
    const LUDASHI_VGA_KEYS = Object.keys(ludashiScores.vga).sort((a, b) => b.length - a.length);
    const LUDASHI_SSD_KEYS = Object.keys(ludashiScores.ssd).sort((a, b) => b.length - a.length);
    const POWER_VGA_KEYS = Object.keys(powerConsumption.vga).sort((a, b) => b.length - a.length);
    const POWER_SSD_KEYS = Object.keys(powerConsumption.ssd).sort((a, b) => b.length - a.length);

    // 显卡排序已在数据列表中直接维护，运行时不再调整顺序
    function sortPopularVgaModels() {
    }

    // 在页面加载时执行显卡型号排序
    sortPopularVgaModels();

    // 修复数据重复和执行显卡排序的函数
    function fixAndSortData() {
        // 修复显卡数据重复问题
        const seenVga = new Set();
        data.vga = data.vga.filter(item => {
            if (seenVga.has(item.n)) {
                return false; // 删除重复项
            }
            seenVga.add(item.n);
            return true; // 保留唯一项
        });
        
        // 对显卡进行排序
        sortPopularVgaModels();
    }

    // 每次更新数据后调用此函数来修复和排序
    function afterDataUpdate() {
        fixAndSortData();
    }

    // 1. 点击输入框自动触发下拉列表 - 优化版：确保下拉框样式和显示正常
    function match(key){
        let val=document.getElementById(key).value.toLowerCase();
        let box=document.getElementById(key+"-drop");
        const isMobile = document.body.classList.contains('mobile-mode');
        const src = data[key] || [];
        // 一次性算出要展示的行及其在原始数据中的索引，避免逐行 indexOf 造成 O(n²)
        let arr = [];
        if (isMobile && val) {
            // 手机模式：若输入框已选中某配件，展开完整列表并把当前已选配件置顶，保持至重新选择
            const exactIdx = src.findIndex(i => i.n.toLowerCase() === val);
            if (exactIdx >= 0) {
                arr.push({ i: src[exactIdx], idx: exactIdx });
                for (let j = 0; j < src.length; j++) { if (j !== exactIdx) arr.push({ i: src[j], idx: j }); }
            } else {
                for (let j = 0; j < src.length; j++) { if (src[j].n.toLowerCase().includes(val)) arr.push({ i: src[j], idx: j }); }
            }
        } else {
            // 即使输入为空，点击也显示全部列表
            for (let j = 0; j < src.length; j++) { if (!val || src[j].n.toLowerCase().includes(val)) arr.push({ i: src[j], idx: j }); }
        }
        if(arr.length===0){
            box.innerHTML="";
            box.style.display="none";
            return;
        }
        bindDropdownDelegation(key, box);
        // 一次性拼接整张列表，只触发一次 DOM 更新（原来逐行建节点 + 每行 5 个监听器，输入时明显卡顿）
        let html = "";
        for (let n = 0; n < arr.length; n++) {
            const i = arr[n].i, idx = arr[n].idx;
            html += '<div class="dropdown-row" data-idx="' + idx + '">' +
                '<span>' + i.n + '</span>' +
                '<span class="dropdown-price">¥' + i.p + '</span>' +
                '<span class="dropdown-delete" data-type="' + key + '" data-index="' + idx + '">×</span>' +
            '</div>';
        }
        box.innerHTML = html;
        box.style.display="block";
        box.style.zIndex = 999999;
        box.style.position = "absolute";
        box.style.width = document.getElementById(key).offsetWidth + "px";
        
        const input = document.getElementById(key);
        const item = input.closest('.item');
        if (item) {
            item.style.zIndex = 1000;
        }
        
        // 确保下拉列表可以滚动
        box.style.overflowY = "auto";
        box.style.overflowX = "hidden";
    }

    // 下拉列表事件委托：每个下拉框只绑定一次，替代原来“每一行各绑 5 个监听器”的做法
    function bindDropdownDelegation(key, box){
        if (box.dataset.delegated === "1") return;
        box.dataset.delegated = "1";
        let touchStartTime = 0, touchStartY = 0, isScrolling = false;
        const rowOf = (e) => (e.target && e.target.closest) ? e.target.closest('.dropdown-row') : null;

        // 选中该行配件的统一处理：touchend 快路径 + click 兜底（手机/桌面均可点空白区域选中）
        const chooseRow = (row) => {
            if (!row || row.dataset.picked === "1") return;
            const i = data[key][parseInt(row.dataset.idx, 10)];
            if (!i) return;
            row.dataset.picked = "1";
            document.getElementById(key).value = i.n;
            if(key === 'fan'){
                // 风扇按 数量×单价 计价；套装类（含 + / N个 / 副屏 / 霓虹线）数量自动重置为1
                fanUnitPrice = i.p;
                if(/\+|\d+个|副屏|霓虹线/.test(i.n)){
                    fanQty = 1;
                    document.getElementById('fan-qty-num').textContent = fanQty;
                }
                document.getElementById(key+"-p").value = fanUnitPrice * fanQty;
            } else {
                document.getElementById(key+"-p").value = i.p;
            }
            document.getElementById(key).classList.add('selected');
            // 手机模式：高亮所选行并稍延后关闭下拉，给出"已选择该配件"的反馈
            if (document.body.classList.contains('mobile-mode')) {
                row.classList.add('dropdown-row-selected');
                setTimeout(() => { box.style.display = "none"; }, 240);
            } else {
                box.style.display = "none";
            }
            calc();
            saveNow();

            if(key === 'case') showCaseImage(i.n);
            if(key === 'cooler') showCoolerImage(i.n);
            if(key === 'vga') showVgaImage(i.n);
        };

        box.addEventListener('touchstart', function(e) {
            touchStartTime = Date.now();
            touchStartY = e.touches[0].clientY;
            isScrolling = false;
        }, {passive: true});

        box.addEventListener('touchmove', function(e) {
            if (Math.abs(e.touches[0].clientY - touchStartY) > 5) {
                isScrolling = true;
            }
        }, {passive: true});

        box.addEventListener('touchend', function(e) {
            const touchDuration = Date.now() - touchStartTime;
            // 短时间点击且非滚动 → 选中（上滑下滑后再次轻点仍可触发）
            if (!isScrolling && touchDuration < 300) {
                chooseRow(rowOf(e));
            }
        }, {passive: true});

        // 点击事件（桌面 + 手机兜底）：点击该行任意位置（含名称、价格与行内空白区域）均可选中
        box.addEventListener('click', function(e) {
            if (e.target.classList && e.target.classList.contains('dropdown-delete')) {
                e.stopPropagation(); // 删除功能已禁用，仅阻止冒泡
                return;
            }
            chooseRow(rowOf(e));
        });

        // 右键点击显示删除菜单（保留原有功能）
        box.addEventListener('contextmenu', function(e) {
            const row = rowOf(e);
            if (!row) return;
            e.preventDefault();
            // 存储选中的配件信息
            selectedItem.type = key;
            selectedItem.index = parseInt(row.dataset.idx, 10);
            // 显示右键菜单
            const menu = document.getElementById('contextMenu');
            menu.style.display = 'block';
            menu.style.left = `${e.pageX}px`;
            menu.style.top = `${e.pageY}px`;
            // 隐藏下拉框
            box.style.display="none";
        });
    }

    // 删除下拉列表中的配件项
    function deleteDropdownItem(type, index) {
        if (confirm(`确定删除【${data[type][index].n}】吗？`)) {
            // 删除数组中的对应项
            data[type].splice(index, 1);
            // 保存数据
            saveData();
            // 重新渲染下拉列表
            match(type);
        }
    }

    // 删除选中的配件（原有右键菜单删除功能）
    function deleteSelectedItem() {
        if (selectedItem.type && selectedItem.index >= 0) {
            if (confirm(`确定删除【${data[selectedItem.type][selectedItem.index].n}】吗？`)) {
                // 删除数组中的对应项
                data[selectedItem.type].splice(selectedItem.index, 1);
                // 保存数据
                saveData();
                // 重新渲染下拉列表
                match(selectedItem.type);
                // 隐藏右键菜单
                document.getElementById('contextMenu').style.display = 'none';
                // 重置选中状态
                selectedItem = {type: '', index: -1};
            }
        }
        // 隐藏右键菜单
        document.getElementById('contextMenu').style.display = 'none';
    }

    // 点击空白处关闭右键菜单
    document.addEventListener('click', () => {
        document.getElementById('contextMenu').style.display = 'none';
        selectedItem = {type: '', index: -1};
    });

    function hideDrop(key){
        const isMobile = document.body.classList.contains('mobile-mode');
        setTimeout(()=>{
            const drop = document.getElementById(key+"-drop");
            if (drop) {
                drop.style.display = "none";
            }
            const input = document.getElementById(key);
            const item = input.closest('.item');
            if (item) {
                item.style.zIndex = '';
            }
        }, isMobile ? 400 : 150);
    }

    // 发票类型切换功能
    function toggleInvoice(type) {
        const btnPu = document.getElementById('btn-kai-pu');
        const btnZhuan = document.getElementById('btn-kai-zhuan');
        
        if (invoiceType === type) {
            invoiceType = null;
            btnPu.classList.remove('active');
            btnZhuan.classList.remove('active');
        } else {
            invoiceType = type;
            btnPu.classList.remove('active');
            btnZhuan.classList.remove('active');
            if (type === 'pu') {
                btnPu.classList.add('active');
            } else {
                btnZhuan.classList.add('active');
            }
        }
        calc();
    }

    // 截图保存后的处理：电脑端自动打开大图预览，移动端静默保存（都不再弹提示框）
    function showShotPreview(url) {
        let ov = document.getElementById('shotPreview');
        if (!ov) {
            ov = document.createElement('div');
            ov.id = 'shotPreview';
            ov.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.88);display:flex;align-items:center;justify-content:center;padding:10px;box-sizing:border-box;cursor:zoom-out;';
            ov.addEventListener('click', function () { ov.style.display = 'none'; });
            document.body.appendChild(ov);
        }
        ov.innerHTML = '';
        var img = document.createElement('img');
        img.src = url;
        img.style.cssText = 'max-width:100%;max-height:100%;object-fit:contain;background:#fff;box-shadow:0 8px 30px rgba(0,0,0,.5);';
        ov.appendChild(img);
        ov.style.display = 'flex';
    }

    // 轻量提示（1.5 秒后自动淡出，不打断操作）
    function showShotToast(text) {
        var t = document.getElementById('shotToast');
        if (!t) {
            t = document.createElement('div');
            t.id = 'shotToast';
            t.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:100000;background:rgba(0,0,0,.78);color:#fff;font-size:14px;padding:8px 16px;border-radius:18px;pointer-events:none;transition:opacity .3s;';
            document.body.appendChild(t);
        }
        t.textContent = text;
        t.style.opacity = '1';
        clearTimeout(t._timer);
        t._timer = setTimeout(function () { t.style.opacity = '0'; }, 1500);
    }

    // 把截图复制到剪贴板（Clipboard API 只接受 PNG，故单独用 canvas 导出 png）
    function copyShotAsync(canvas) {
        try {
            if (!navigator.clipboard || !window.ClipboardItem || !canvas) return;
            canvas.toBlob(function (blob) {
                if (!blob) return;
                navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
                    .then(function () { showShotToast('截图已复制到剪贴板'); })
                    .catch(function () { showToast('复制到剪贴板失败，请手动保存图片', 'error'); });
            }, 'image/png');
        } catch (e) {
        }
    }

    // 快捷键：连按两下 Ctrl 保存截图，连按两下 Alt 保存配置（500ms 内有效）
    let lastCtrlTime = 0;
    let lastAltTime = 0;
    document.addEventListener('keydown', function (e) {
        const now = Date.now();
        // 避免焦点在输入框时误触发
        const inInput = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA');

        if (e.key === 'Control') {
            if (now - lastCtrlTime < 500) {
                lastCtrlTime = 0;
                if (!inInput) saveScreenshot();
            } else {
                lastCtrlTime = now;
            }
        } else if (e.key === 'Alt') {
            // 阻止 Alt 键激活浏览器菜单栏
            e.preventDefault();
            if (now - lastAltTime < 500) {
                lastAltTime = 0;
                if (!inInput) save();
            } else {
                lastAltTime = now;
            }
        }
    });

    // 手势功能（手机模式）：画勾（✓）或画圈（○），自动执行 保存配置 + 保存截图（自动下载）
    // 说明：网页无法区分手指与指关节，任何单指触控笔画出勾形或闭合圆圈均会触发
    (function(){
        let gPts = [];
        let gTracking = false;
        let gLastFire = 0;

        function resetGesture(){ gPts = []; gTracking = false; }

        // 识别成功后吞掉随后产生的 click，避免笔画落点误触按钮
        function swallowNextClick(){
            const h = function(ev){ ev.stopPropagation(); ev.preventDefault(); };
            document.addEventListener('click', h, true);
            setTimeout(function(){ document.removeEventListener('click', h, true); }, 500);
        }

        document.addEventListener('touchstart', function(e){
            if (!document.body.classList.contains('mobile-mode')) return;
            if (e.touches.length !== 1) { resetGesture(); return; }
            const t = e.touches[0];
            gTracking = true;
            gPts = [{ x: t.clientX, y: t.clientY, t: Date.now() }];
        }, { passive: true });

        document.addEventListener('touchmove', function(e){
            if (!gTracking || e.touches.length !== 1) return;
            const t = e.touches[0];
            const last = gPts[gPts.length - 1];
            if (!last || Math.hypot(t.clientX - last.x, t.clientY - last.y) >= 4) {
                gPts.push({ x: t.clientX, y: t.clientY, t: Date.now() });
                if (gPts.length > 300) gPts.shift();
            }
        }, { passive: true });

        document.addEventListener('touchend', function(){
            if (!gTracking) return;
            const pts = gPts;
            resetGesture();
            if (!document.body.classList.contains('mobile-mode')) return;
            if (pts.length < 8) return;

            const now = Date.now();
            if (now - gLastFire < 3000) return; // 3秒冷却，防重复触发
            const dur = pts[pts.length-1].t - pts[0].t;
            if (dur < 100 || dur > 2500) return;

            // 路径总长需足够，排除普通滑动/点击
            let pathLen = 0;
            for (let i=1;i<pts.length;i++) pathLen += Math.hypot(pts[i].x-pts[i-1].x, pts[i].y-pts[i-1].y);
            if (pathLen < 120) return;

            const start = pts[0], end = pts[pts.length-1];

            // —— 勾形（✓）判定：找最低点作为拐角，拐角须位于笔画中段 ——
            let vi = 0;
            for (let i=1;i<pts.length;i++) if (pts[i].y > pts[vi].y) vi = i;
            const vx = pts[vi];
            const drop = vx.y - start.y;   // 第一段下行深度
            const rise = vx.y - end.y;     // 第二段上行高度
            const dx1 = vx.x - start.x, dx2 = end.x - vx.x;
            const isCheck = vi >= pts.length*0.15 && vi <= pts.length*0.85
                && drop >= 35 && rise >= 35          // 下压、上挑都要够深
                && (end.x - start.x) >= 50           // 整体向右
                && dx1 >= -40 && dx2 >= 25;          // 允许略向左下起笔，第二段须明显向右上伸出

            // —— 公共：笔画包围盒 ——
            let minX=Infinity, maxX=-Infinity, minY=Infinity, maxY=-Infinity;
            for (let i=0;i<pts.length;i++){
                const p=pts[i];
                if(p.x<minX)minX=p.x; if(p.x>maxX)maxX=p.x;
                if(p.y<minY)minY=p.y; if(p.y>maxY)maxY=p.y;
            }
            const w=maxX-minX, h=maxY-minY, dMax=Math.max(w,h);

            // —— 圆圈（○）判定：起终点接近闭合、路径足够绕、四象限都经过 ——
            let isCircle = false;
            if (!isCheck) {
                const closeDist=Math.hypot(end.x-start.x, end.y-start.y);
                if (dMax>=80 && w>=60 && h>=60            // 圈不能太小，排除小抖动
                    && closeDist<=dMax*0.5                // 起终点靠近，基本闭合
                    && pathLen>=dMax*2.5) {               // 路径长度足以绕一圈，排除U形/折线
                    const cx=(minX+maxX)/2, cy=(minY+maxY)/2;
                    let q1=false,q2=false,q3=false,q4=false;
                    for (let i=0;i<pts.length;i++){
                        const p=pts[i];
                        if(p.x>=cx&&p.y<cy)q1=true;
                        else if(p.x>=cx)q4=true;
                        else if(p.y>=cy)q3=true;
                        else q2=true;
                    }
                    isCircle = q1&&q2&&q3&&q4; // 四个象限都有笔画经过才算绕圈
                }
            }

            // —— 横线（← 再 →）判定：先向左画一段，再折返向右滑 ——
            let isLine = false;
            if (!isCheck && !isCircle) {
                let li = 0; // 最左点即折返点
                for (let i=1;i<pts.length;i++) if (pts[i].x < pts[li].x) li = i;
                const leftSeg = start.x - pts[li].x;  // 第一段向左距离
                const rightSeg = end.x - pts[li].x;   // 折返后向右距离
                isLine = w >= 70 && h <= w*0.5       // 整体要够长且基本水平
                    && li >= pts.length*0.15 && li <= pts.length*0.85 // 折返点在中段
                    && leftSeg >= 35 && rightSeg >= 35               // 左右两段都要够长
                    && end.x >= start.x - 10;                        // 终点至少滑回起点附近
            }

            if (!isCheck && !isCircle && !isLine) return;

            gLastFire = now;
            swallowNextClick();
            showToast('识别到' + (isCheck ? '勾选' : (isCircle ? '画圈' : '横线')) + '手势：保存配置并截图下载', 'success', 2500);
            try { save(); } catch(err) { console.error('手势保存配置失败:', err); }
            setTimeout(function(){ try { saveScreenshot(); } catch(err) { console.error('手势截图失败:', err); } }, 150);
        }, { passive: true });

        document.addEventListener('touchcancel', resetGesture, { passive: true });
    })();

    // 保存截图功能
    // 截图专用：¥符号与价格数字使用同一字体、底部对齐；五位以上价格时自动左移/缩小，避免盖住数字
    function applyShotYenStyle(clonedDoc){
        var cvs = clonedDoc.createElement('canvas');
        var ctx = cvs.getContext('2d');
        clonedDoc.querySelectorAll('.item-price').forEach(function(w){
            var yen = w.querySelector('.yen');
            var inp = w.querySelector('input.price');
            if (!yen || !inp) return;
            var cs = clonedDoc.defaultView.getComputedStyle(inp);
            var fw = cs.fontWeight || 'normal';
            var family = cs.fontFamily;
            var baseFs = parseFloat(cs.fontSize) || 16;
            var pr = parseFloat(cs.paddingRight) || 0;
            var br = parseFloat(cs.borderRightWidth) || 0;
            var textStart = 0;
            try {
                ctx.font = fw + ' ' + baseFs + 'px ' + family;
                var textW = ctx.measureText(inp.value || '0').width;
                var iw = w.clientWidth || 0;
                if (iw > 0) textStart = iw - pr - br - textW;
            } catch(e) { textStart = 0; }

            var fs = baseFs;
            var gap = 2;
            var left = 6;
            var yenW = 0;
            try { ctx.font = fw + ' ' + fs + 'px ' + family; yenW = ctx.measureText('¥').width; } catch(e) {}
            // 价格数字较长、可用空间不足时：先左移¥，仍不够再缩小¥字号
            if (textStart > 0 && yenW > 0 && left + yenW + gap > textStart) {
                left = Math.max(1, textStart - yenW - gap);
                if (left + yenW + gap > textStart) {
                    var avail = Math.max(6, textStart - gap - 2);
                    fs = Math.max(10, Math.floor(baseFs * (avail / yenW) * 10) / 10);
                    left = 1;
                }
            }
            // 字号变化后补偿位置，保证¥底部与数字基线保持齐平
            var mt = -10.5;
            if (fs !== baseFs) {
                var shift = function(f){
                    try {
                        ctx.font = fw + ' ' + f + 'px ' + family;
                        var m = ctx.measureText('¥');
                        var asc = m.fontBoundingBoxAscent || f * 0.8;
                        var desc = m.fontBoundingBoxDescent || f * 0.2;
                        return (16 - (asc + desc)) / 2 + asc;
                    } catch(e) { return 0; }
                };
                mt = -10.5 + (shift(baseFs) - shift(fs));
            }
            yen.style.cssText = 'position:absolute;left:' + left + 'px;top:50%;margin-top:' + mt + 'px;' +
                'font-size:' + fs + 'px;line-height:16px;font-family:' + family + ';' +
                'font-weight:bold;color:#2563EB;z-index:1;';
        });
    }

    // 修复截图报错：渐变背景元素宽高不足 1px 时（如 FPS/跑分进度条占比极低），
    // html2canvas 生成的渐变 canvas 会被取整为 0 宽高，触发 createPattern 报错；截图克隆时改为纯色背景
    function applyShotTinyGradientFallback(clonedDoc) {
        try {
            var win = clonedDoc.defaultView || window;
            var nodes = clonedDoc.querySelectorAll('*');
            for (var i = 0; i < nodes.length; i++) {
                var el = nodes[i];
                var rect = el.getBoundingClientRect();
                var tinyW = rect.width > 0 && rect.width < 1.5;
                var tinyH = rect.height > 0 && rect.height < 1.5;
                if (!tinyW && !tinyH) continue;
                var bgImg = '';
                try { bgImg = win.getComputedStyle(el).backgroundImage || ''; } catch (e) { continue; }
                if (bgImg.indexOf('gradient') === -1) continue;
                var solid = '#2563EB';
                if (bgImg.indexOf('7dd3fc') !== -1) solid = '#7dd3fc';
                else if (bgImg.indexOf('BFDBFE') !== -1) solid = '#BFDBFE';
                el.style.setProperty('background-image', 'none', 'important');
                el.style.setProperty('background-color', solid, 'important');
            }
        } catch (e) {}
    }

    // 截图模块按需加载：首屏不解析约 70KB 截图代码，点击截图时再加载 screenshot.js
    let screenshotModulePromise = null;
    let screenshotModuleLoaded = false;
    function loadScreenshotModule() {
        if (screenshotModulePromise) return screenshotModulePromise;
        screenshotModulePromise = new Promise(function(resolve, reject) {
            var s = document.createElement('script');
            s.src = 'screenshot.js';
            s.async = true;
            s.onload = function(){ screenshotModuleLoaded = true; resolve(); };
            s.onerror = function(){ screenshotModulePromise = null; reject(new Error('screenshot module load failed')); };
            document.head.appendChild(s);
        });
        return screenshotModulePromise;
    }
    function _callLazyScreenshot(name, args) {
        return loadScreenshotModule().then(function(){
            if (!screenshotModuleLoaded || typeof window[name] !== 'function') throw new Error('screenshot module unavailable');
            return window[name].apply(window, args);
        }).catch(function(){
            alert('截图功能暂时不可用，请刷新页面重试。如果问题持续，请检查网络连接。');
        });
    }
    function saveScreenshot() {
        return _callLazyScreenshot('saveScreenshot', arguments);
    }
    function saveAnonymousScreenshot() {
        return _callLazyScreenshot('saveAnonymousScreenshot', arguments);
    }

    // 备注栏利润是否被手动调整（null 表示按 6% 自动计算）
    let remarkProfitManual = null;

    // 手动修改备注栏利润：以输入值作为利润，主机总价随之重新计算
    function onRemarkProfitInput(){
        const el = document.getElementById("remark1-p");
        if (!el) return;
        const v = parseFloat(el.value);
        remarkProfitManual = isNaN(v) ? 0 : v;
        calc();
    }

    function calc(){
        let sum=0;
        // 新增other字段到计算列表
        ["cpu","ram","board","cooler","vga","ssd","hdd","case","fan","power","other"].forEach(k=>{
            sum+=parseFloat(document.getElementById(k+"-p").value)||0;
        });
        document.getElementById("total").innerText=sum.toFixed(2);
        // 更新成本合计显示（所有配件成本 + 450元运营成本），根据发票类型上浮
        let costTotal = sum + 450;
        if (invoiceType === 'pu') {
            costTotal = costTotal * 1.025;
        } else if (invoiceType === 'zhuan') {
            costTotal = costTotal * 1.13;
        }
        document.getElementById("costTotal").innerText=Math.round(costTotal);
        // 修改：最终报价四舍五入为整数，去掉小数点（不含开票加价）
        let basePrice = Math.round(sum * 1.06);
        // 根据发票类型应用税率
        let taxRate = 1;
        if (invoiceType === 'pu') {
            taxRate = 1.025;
        } else if (invoiceType === 'zhuan') {
            taxRate = 1.13;
        }
        // 备注栏利润被手动调整后，以手动利润为准：主机总价 =（配件成本 + 手动利润）× 发票税率
        let finalPrice;
        if (remarkProfitManual !== null) {
            finalPrice = Math.round((sum + remarkProfitManual) * taxRate);
        } else {
            finalPrice = Math.round(basePrice * taxRate);
        }

        document.getElementById("final").innerText=`${finalPrice} 元`;

        // 利润率文案：手动调整时不再显示固定的 6%
        const profitRateEl = document.getElementById("profitRateText");
        if (profitRateEl) profitRateEl.innerText = remarkProfitManual !== null ? '手动调整' : '+6%（×1.06）';

        // 计算备注栏利润：主机总价 - 所有配件价格成本（手动调整后保持设定值）
        let remarkProfit = remarkProfitManual !== null ? remarkProfitManual : finalPrice - sum;
        const remarkPriceEl = document.getElementById("remark1-p");
        if (remarkPriceEl && document.activeElement !== remarkPriceEl) remarkPriceEl.value = remarkProfit;

        // 砍一刀优惠：基于不含开票加价的主机总价区间计算优惠金额
        // 5000以内39，5000-7500砍59，7500-10000砍79，10000-15000砍99，15000-20000砍199，20000-25000砍299，
        // 25000-35000砍399，35000-45000砍599，45000-60000砍799，60000以上砍999
        // 手动调整利润时，砍一刀区间按手动报价（不含开票价）计算
        const quoteBase = remarkProfitManual !== null ? sum + remarkProfitManual : basePrice;
        let kanDiscount = 0;
        if (quoteBase < 5000) {
            kanDiscount = 39;
        } else if (quoteBase < 7500) {
            kanDiscount = 59;
        } else if (quoteBase < 10000) {
            kanDiscount = 79;
        } else if (quoteBase < 15000) {
            kanDiscount = 99;
        } else if (quoteBase < 20000) {
            kanDiscount = 199;
        } else if (quoteBase < 25000) {
            kanDiscount = 299;
        } else if (quoteBase < 35000) {
            kanDiscount = 399;
        } else if (quoteBase < 45000) {
            kanDiscount = 599;
        } else if (quoteBase < 60000) {
            kanDiscount = 799;
        } else {
            kanDiscount = 999;
        }
        // 安全保护：砍一刀不得超过不含开票价的 50%，最低砍一刀金额不得低于 0（即价格太小时不砍）
        kanDiscount = Math.min(kanDiscount, Math.floor(quoteBase / 2));
        // 优惠价 = 含开票总价 - 砍一刀金额（砍一刀金额按不含开票价计算，相当于先去开票价再砍、砍完再加回开票价）
        let kanPrice = Math.max(0, finalPrice - kanDiscount);
        document.getElementById("finalDiscount").innerText=`${kanPrice} 元`;
        // 已优惠金额（主机总价与砍一刀优惠价的差价）
        document.getElementById("finalSaved").innerText=`已优惠${finalPrice - kanPrice}元`;

        // 砍一刀左侧发票标记：开启普票/专票后显示“含普票/含专票”
        const invoiceTagEl = document.getElementById("kanInvoiceTag");
        if (invoiceTagEl) {
            if (invoiceType === 'pu') {
                invoiceTagEl.innerText = "含普票";
                invoiceTagEl.style.display = "";
            } else if (invoiceType === 'zhuan') {
                invoiceTagEl.innerText = "含专票";
                invoiceTagEl.style.display = "";
            } else {
                invoiceTagEl.innerText = "";
                invoiceTagEl.style.display = "none";
            }
        }
        
        // 计算鲁大师跑分
        calculateLudashiScore();
        // 计算功耗
        calculatePowerConsumption();
        // 计算游戏帧数
        updateGameFps();
        // 检测主板WIFI
        checkBoardWifi();
    }

    // 检测主板是否带WIFI功能
    function checkBoardWifi() {
        const boardValue = document.getElementById("board").value;
        const wifiWarning = document.getElementById("wifiWarning");
        
        if (boardValue && boardValue.trim() !== "") {
            // 检测主板型号是否包含WIFI关键字（支持多种写法）
            const hasWifi = boardValue.toUpperCase().includes("WIFI") || 
                           boardValue.includes("无线") ||
                           boardValue.includes("WiFi") ||
                           boardValue.includes("Wi-Fi") ||
                           boardValue.includes("WIFI6") ||
                           boardValue.includes("WIFI7") ||
                           boardValue.includes("WIFI6E");
            
            if (hasWifi) {
                wifiWarning.classList.remove("show");
            } else {
                wifiWarning.classList.add("show");
            }
        } else {
            // 如果没有选择主板，隐藏提示
            wifiWarning.classList.remove("show");
        }
    }

    // 计算鲁大师跑分
    function calculateLudashiScore() {
        let totalScore = 0;
        
        // CPU跑分 - 匹配型号（支持空格和破折号互换，支持X 3D转X3D）
        const cpuValue = document.getElementById("cpu").value;
        if (cpuValue) {
            // 特殊处理：AMD R5 5500X3D 盒 跑分上浮20%
            if (cpuValue.includes("AMD R5 5500X3D")) {
                if (ludashiScores.cpu["R5-5500X3D"]) {
                    totalScore += Math.floor(ludashiScores.cpu["R5-5500X3D"] * 1.2);
                }
            } else {
                // 两种归一化写法只依赖 cpuValue，提到循环外避免逐条重复计算
                const cpuValueWithDash = cpuValue.replace(/\s+/g, '-');
                const cpuValueX3D = cpuValue.replace(/X\s+3D/g, 'X3D').replace(/\s+/g, '-');
                for (let cpuModel in ludashiScores.cpu) {
                    // 原始匹配
                    if (cpuValue.includes(cpuModel)) {
                        totalScore += ludashiScores.cpu[cpuModel];
                        break;
                    }
                    // 尝试将cpuValue中的空格替换为-进行匹配
                    if (cpuValueWithDash.includes(cpuModel)) {
                        totalScore += ludashiScores.cpu[cpuModel];
                        break;
                    }
                    // 尝试将cpuModel中的-替换为空格进行匹配
                    const cpuModelWithSpace = cpuModel.replace(/-/g, ' ');
                    if (cpuValue.includes(cpuModelWithSpace)) {
                        totalScore += ludashiScores.cpu[cpuModel];
                        break;
                    }
                    // 尝试将cpuValue中的"X 3D"替换为"X3D"进行匹配（如 R7 9850X 3D -> R7-9850X3D）
                    if (cpuValueX3D.includes(cpuModel)) {
                        totalScore += ludashiScores.cpu[cpuModel];
                        break;
                    }
                }
            }
        }
        
        // 显卡跑分 - 匹配英文数字型号（按型号长度排序，优先匹配更长的型号，支持空格差异）
        const vgaValue = document.getElementById("vga").value;
        if (vgaValue) {
            const vgaModels = LUDASHI_VGA_KEYS;
            for (let vgaModel of vgaModels) {
                // 原始匹配
                if (vgaValue.includes(vgaModel)) {
                    totalScore += ludashiScores.vga[vgaModel];
                    break;
                }
                // 尝试去掉空格后匹配（如 "RX 7650GRE" -> "RX7650GRE"）
                const vgaValueNoSpace = vgaValue.replace(/\s+/g, '');
                const vgaModelNoSpace = vgaModel.replace(/\s+/g, '');
                if (vgaValueNoSpace.includes(vgaModelNoSpace)) {
                    totalScore += ludashiScores.vga[vgaModel];
                    break;
                }
            }
        }
        
        // 内存跑分 - 匹配频率
        const ramValue = document.getElementById("ram").value;
        if (ramValue) {
            for (let ramFreq in ludashiScores.ram) {
                if (ramValue.includes(ramFreq)) {
                    totalScore += ludashiScores.ram[ramFreq];
                    break;
                }
            }
        }
        
        // 固态硬盘跑分 - 匹配容量和速度（按型号长度排序，优先匹配更精确的型号）
        const ssdValue = document.getElementById("ssd").value;
        if (ssdValue) {
            const ssdModels = LUDASHI_SSD_KEYS;
            for (let ssdModel of ssdModels) {
                // 原始匹配
                if (ssdValue.includes(ssdModel)) {
                    totalScore += ludashiScores.ssd[ssdModel];
                    break;
                }
                // 尝试去掉空格后匹配
                const ssdValueNoSpace = ssdValue.replace(/\s+/g, '');
                const ssdModelNoSpace = ssdModel.replace(/\s+/g, '');
                if (ssdValueNoSpace.includes(ssdModelNoSpace)) {
                    totalScore += ludashiScores.ssd[ssdModel];
                    break;
                }
            }
        }
        
        // 机械硬盘跑分 - 固定分数
        const hddValue = document.getElementById("hdd").value;
        if (hddValue && hddValue.trim() !== "") {
            totalScore += 30000; // 机械硬盘固定30000分
        }
        
        // 显示鲁大师跑分（数字 + 进度条，满格按 200 万分计算）
        const ludashiScoreEl = document.getElementById("ludashiScore");
        if (ludashiScoreEl) ludashiScoreEl.innerText = `${totalScore.toLocaleString()} 分`;
        const ludashiFillEl = document.getElementById("ludashiFill");
        if (ludashiFillEl) {
            const pct = Math.max(0, Math.min(100, totalScore / 2000000 * 100));
            ludashiFillEl.style.width = `${Math.round(pct * 10) / 10}%`;
        }
    }

    // 计算配件总功耗
    function calculatePowerConsumption() {
        let totalPower = 0;
        
        // CPU功耗（支持空格和破折号互换，支持X 3D转X3D）
        const cpuValue = document.getElementById("cpu").value;
        if (cpuValue) {
            // 两种归一化写法只依赖 cpuValue，提到循环外避免逐条重复计算
            const cpuValueWithDash = cpuValue.replace(/\s+/g, '-');
            const cpuValueX3D = cpuValue.replace(/X\s+3D/g, 'X3D').replace(/\s+/g, '-');
            for (let cpuModel in powerConsumption.cpu) {
                // 原始匹配
                if (cpuValue.includes(cpuModel)) {
                    totalPower += powerConsumption.cpu[cpuModel];
                    break;
                }
                // 尝试将cpuValue中的空格替换为-进行匹配
                if (cpuValueWithDash.includes(cpuModel)) {
                    totalPower += powerConsumption.cpu[cpuModel];
                    break;
                }
                // 尝试将cpuModel中的-替换为空格进行匹配
                const cpuModelWithSpace = cpuModel.replace(/-/g, ' ');
                if (cpuValue.includes(cpuModelWithSpace)) {
                    totalPower += powerConsumption.cpu[cpuModel];
                    break;
                }
                // 尝试将cpuValue中的"X 3D"替换为"X3D"进行匹配（如 R7 9850X 3D -> R7-9850X3D）
                if (cpuValueX3D.includes(cpuModel)) {
                    totalPower += powerConsumption.cpu[cpuModel];
                    break;
                }
            }
        }
        
        // 显卡功耗（按型号长度排序，优先匹配更长的型号，支持空格差异）
        const vgaValue = document.getElementById("vga").value;
        if (vgaValue) {
            const vgaModels = POWER_VGA_KEYS;
            for (let vgaModel of vgaModels) {
                // 原始匹配
                if (vgaValue.includes(vgaModel)) {
                    totalPower += powerConsumption.vga[vgaModel];
                    break;
                }
                // 尝试去掉空格后匹配（如 "RX 7650GRE" -> "RX7650GRE"）
                const vgaValueNoSpace = vgaValue.replace(/\s+/g, '');
                const vgaModelNoSpace = vgaModel.replace(/\s+/g, '');
                if (vgaValueNoSpace.includes(vgaModelNoSpace)) {
                    totalPower += powerConsumption.vga[vgaModel];
                    break;
                }
            }
        }
        
        // 内存功耗（根据容量估算）
        const ramValue = document.getElementById("ram").value;
        if (ramValue) {
            let ramPower = 0;
            // 匹配内存容量
            const ramMatch = ramValue.match(/(\d+)G/i);
            if (ramMatch) {
                const ramGB = parseInt(ramMatch[1]);
                if (ramValue.includes("DDR5")) {
                    ramPower = Math.ceil(ramGB / 8) * 4; // DDR5每8G约4W
                } else {
                    ramPower = Math.ceil(ramGB / 8) * 3; // DDR4每8G约3W
                }
            } else if (ramValue.includes("DDR5")) {
                ramPower = powerConsumption.ram["DDR5"];
            } else if (ramValue.includes("DDR4")) {
                ramPower = powerConsumption.ram["DDR4"];
            }
            totalPower += ramPower;
        }
        
        // 主板功耗
        const boardValue = document.getElementById("board").value;
        if (boardValue) {
            let found = false;
            for (let boardType in powerConsumption.board) {
                if (boardValue.includes(boardType)) {
                    totalPower += powerConsumption.board[boardType];
                    found = true;
                    break;
                }
            }
            if (!found) {
                totalPower += powerConsumption.board["default"];
            }
        }
        
        // 散热器功耗
        const coolerValue = document.getElementById("cooler").value;
        if (coolerValue) {
            let found = false;
            for (let coolerType in powerConsumption.cooler) {
                if (coolerValue.includes(coolerType)) {
                    totalPower += powerConsumption.cooler[coolerType];
                    found = true;
                    break;
                }
            }
            if (!found) {
                totalPower += powerConsumption.cooler["默认"];
            }
        }
        
        // 固态硬盘功耗（按型号长度排序，优先匹配更精确的型号）
        const ssdValue = document.getElementById("ssd").value;
        if (ssdValue) {
            let found = false;
            const ssdModels = POWER_SSD_KEYS;
            for (let ssdModel of ssdModels) {
                // 原始匹配
                if (ssdValue.includes(ssdModel)) {
                    totalPower += powerConsumption.ssd[ssdModel];
                    found = true;
                    break;
                }
                // 尝试去掉空格后匹配
                const ssdValueNoSpace = ssdValue.replace(/\s+/g, '');
                const ssdModelNoSpace = ssdModel.replace(/\s+/g, '');
                if (ssdValueNoSpace.includes(ssdModelNoSpace)) {
                    totalPower += powerConsumption.ssd[ssdModel];
                    found = true;
                    break;
                }
            }
            if (!found) {
                totalPower += powerConsumption.ssd["默认"];
            }
        }
        
        // 机械硬盘功耗
        const hddValue = document.getElementById("hdd").value;
        if (hddValue && hddValue.trim() !== "") {
            totalPower += powerConsumption.hdd["default"];
        }
        
        // 风扇功耗（每把约3W）
        const fanValue = document.getElementById("fan").value;
        if (fanValue) {
            const fanMatch = fanValue.match(/(\d+)把|(\d+)个/i);
            if (fanMatch) {
                const fanCount = parseInt(fanMatch[1] || fanMatch[2]);
                totalPower += fanCount * powerConsumption.fan["每把"];
            } else {
                // 型号名称无数量标识时，按数量调节器的风扇数量计算功耗
                totalPower += fanQty * powerConsumption.fan["每把"];
            }
        }
        
        // 电源自身功耗（如果用户输入了电源功率）
        const powerValue = document.getElementById("power").value;
        if (powerValue) {
            const powerMatch = powerValue.match(/(\d{3,4})W/i);
            if (powerMatch) {
                let found = false;
                for (let p in powerConsumption.power) {
                    if (powerValue.includes(p)) {
                        totalPower += powerConsumption.power[p];
                        found = true;
                        break;
                    }
                }
                if (!found) {
                    totalPower += powerConsumption.power["default"];
                }
            }
        }
        
        // 显示总功耗
        document.getElementById("totalPower").innerText = `${totalPower} W`;
    }

    // ===================== 游戏帧数测算（按当前配置估算） =====================
    // 显卡游戏性能指数：以 RTX 4060 = 100 为基准的 1080p 原生光栅近似性能
    const FPS_GPU_INDEX = {
        "RTX5090": 290, "RTX5090D": 284, "RTX5080": 205,
        "RTX5070TI": 170, "RTX5070": 140, "RTX5060TI": 116, "RTX5060": 93, "RTX5050": 72,
        "RTX4090": 240, "RTX4090D": 228, "RTX4080SUPER": 196, "RTX4080": 190,
        "RTX4070TISUPER": 172, "RTX4070TI": 158, "RTX4070SUPER": 148, "RTX4070": 132,
        "RTX4060TI": 115, "RTX4060": 100, "RTX4050": 82,
        "RTX3090TI": 172, "RTX3090": 160, "RTX3080TI": 158, "RTX3080": 148,
        "RTX3070TI": 128, "RTX3070": 120, "RTX3060TI": 108, "RTX3060": 88, "RTX3050": 58,
        "RTX2080TI": 132, "RTX2080SUPER": 120, "RTX2080": 112, "RTX2070SUPER": 104,
        "RTX2070": 98, "RTX2060SUPER": 88, "RTX2060": 78,
        "GTX1660SUPER": 70, "GTX1660TI": 70, "GTX1660": 62, "GTX1650SUPER": 55,
        "GTX1650": 48, "GTX1080TI": 92, "GTX1080": 72, "GTX1070TI": 62, "GTX1070": 58, "GTX1060": 45,
        "RX9070XT": 175, "RX9070GRE": 135, "RX9070": 160, "RX9060XT": 112, "RX9060": 100,
        "RX7900XTX": 215, "RX7900XT": 190, "RX7900GRE": 165, "RX7800XT": 150,
        "RX7700XT": 135, "RX7650GRE": 70, "RX7600XT": 98, "RX7600": 95,
        "RX6950XT": 165, "RX6900XT": 158, "RX6800XT": 152, "RX6800": 138,
        "RX6750XT": 120, "RX6750GRE": 115, "RX6700XT": 112, "RX6650XT": 98,
        "RX6600XT": 95, "RX6600": 85, "RX6500XT": 45,
        "B580": 105, "B750": 95, "A770": 88, "A750": 80, "A580": 65, "A380": 45,
        "TITANRTX": 120, "TITANV": 115, "TITANXP": 105,
        "GT1030": 20, "GT730": 12, "GT610": 8,
        "INTELUHD": 12, "AMDVEGA": 25, "AMDRADEON": 22
    };
    const FPS_GPU_KEYS = Object.keys(FPS_GPU_INDEX).sort((a, b) => b.length - a.length);
    const FPS_CPU_KEYS = Object.keys(ludashiScores.cpu).sort((a, b) => b.length - a.length);

    // 每个游戏：base 为 RTX 4060 在 1080p 的显卡参考帧数，cpu 为参考处理器的帧数上限
    // （竞技类游戏以 CPU 上限为主），res 为 1K/2K/4K 的显卡负载系数，cap 为引擎/平台帧数上限
    const FPS_GAMES = [
        { n: "GTA6", ico: "GTA6", style: "background:linear-gradient(135deg,#7c3aed,#f472b6);font-size:9px", img: "PNG_GAMES/gta6.jpg", base: 40.05, res: [1, 0.66, 0.36], cpu: 260, cap: 320 },
        { n: "黑神话悟空", ico: "悟", style: "background:linear-gradient(135deg,#7f1d1d,#b45309)", img: "PNG_GAMES/wukong.jpg", base: 110, res: [1, 0.66, 0.36], cpu: 260, cap: 320 },
        { n: "影之刃零", ico: "影", style: "background:linear-gradient(135deg,#0f172a,#b91c1c)", img: "PNG_GAMES/yingzhiling.jpg", base: 110, res: [1, 0.66, 0.36], cpu: 260, cap: 320 },
        { n: "生化危机9", ico: "RE9", style: "background:linear-gradient(135deg,#14532d,#65a30d);font-size:9px", img: "PNG_GAMES/re9.jpg", base: 106, res: [1, 0.66, 0.36], cpu: 260, cap: 120, amdPenalty: 0.77 },
        { n: "赛博朋克", ico: "2077", style: "background:linear-gradient(135deg,#facc15,#f59e0b);color:#1f2937;font-size:9px", img: "PNG_GAMES/cp2077.jpg", base: 108, res: [1, 0.68, 0.38], cpu: 260, cap: 320 },
        { n: "绝地求生", ico: "PUBG", style: "background:linear-gradient(135deg,#0f766e,#22c55e);font-size:9px", img: "PNG_GAMES/pubg.jpg", base: 300, res: [1, 0.72, 0.42], cpu: 140, cap: 340 },
        { n: "燕云十六声", ico: "燕云", style: "background:linear-gradient(135deg,#44403c,#b45309);font-size:9px", img: "PNG_GAMES/yysls.jpg", base: 300, res: [1, 0.72, 0.42], cpu: 140, cap: 340 },
        { n: "三角洲行动", ico: "DF", style: "background:linear-gradient(135deg,#1e3a8a,#0ea5e9);font-size:9px", img: "PNG_GAMES/delta.jpg", base: 200, res: [1, 0.75, 0.46], cpuW: 0.22, cap: 560, brandRules: true },
        { n: "战地风云", ico: "BF", style: "background:linear-gradient(135deg,#78350f,#b45309);color:#fef3c7;font-size:9px", img: "PNG_GAMES/bf.jpg", base: 200, res: [1, 0.74, 0.46], cpuW: 0.22, cap: 560, brandRules: true },
        { n: "无畏契约", ico: "VAL", style: "background:linear-gradient(135deg,#7f1d1d,#ef4444);font-size:9px", img: "PNG_GAMES/valorant.jpg", ladder: true, cap: 660 },
        { n: "魔兽世界", ico: "WoW", style: "background:linear-gradient(135deg,#1e3a8a,#f59e0b);color:#fff;font-size:8px", img: "PNG_GAMES/wow.jpg", wowLadder: true, cap: 140 },
        { n: "CS2", ico: "CS2", style: "background:linear-gradient(135deg,#0f172a,#475569);font-size:9px", img: "PNG_GAMES/cs2.jpg", base: 620, res: [1, 0.94, 0.88], cpu: 260, cap: 600 },
        { n: "英雄联盟", ico: "LOL", style: "background:linear-gradient(135deg,#1e3a8a,#2563EB);font-size:9px", img: "PNG_GAMES/lol.jpg", base: 700, res: [1, 0.97, 0.94], cpu: 320, cap: 700 },
        { n: "Apex 英雄", ico: "APEX", style: "background:linear-gradient(135deg,#b91c1c,#f97316);font-size:8.5px", img: "PNG_GAMES/apex.jpg", base: 300, res: [1, 0.80, 0.50], cpu: 130, cap: 400 },
        { n: "永劫无间", ico: "永劫", style: "background:linear-gradient(135deg,#0f766e,#b91c1c);font-size:8.5px", img: "PNG_GAMES/naraka.jpg", base: 300, res: [1, 0.80, 0.50], cpu: 130, cap: 400 }
    ];
    // 常见处理器的游戏性能系数（以 R5-5600 / i5-12400F = 1.0 为基准），
    // 弥补跑分无法体现 X3D 大缓存等游戏优势的问题
    const FPS_CPU_GAMING = {
        "R9-9950X3D": 2.08, "R7-9800X3D": 2.05, "R7-7800X3D": 1.86, "R7-5800X3D": 1.55,
        "R7-5700X3D": 1.48, "R5-7500F": 1.15, "R5-7600": 1.18, "R5-9600X": 1.33,
        "R7-9700X": 1.45, "R7-7700": 1.3, "R7-5700X": 1.15, "R7-5800X": 1.05,
        "R9-5900X": 1.1, "R9-5950X": 1.15,
        "R5-5600X": 1.02, "R5-5600G": 0.9, "R5-5600": 1.0,
        "R5-5500X3D": 1.65, "R5-5500GT": 0.9, "R5-5500": 0.95,
        "i5-12490F": 1.03, "i5-12400F": 1.0, "i5-13400F": 1.12, "i5-14400F": 1.15,
        "i5-12600KF": 1.16, "i5-13600KF": 1.3, "i5-14600KF": 1.36,
        "i7-12700KF": 1.27, "i7-13700KF": 1.4, "i7-14700KF": 1.47,
        "i9-14900KF": 1.55, "i9-14900K": 1.55,
        "i5-10400F": 0.82, "i5-11400F": 0.9, "i7-10700F": 0.9,
        "i3-12100F": 0.8, "i3-13100F": 0.84,
        "E5-2673V3": 0.5
    };
    const FPS_CPU_GAMING_KEYS = Object.keys(FPS_CPU_GAMING).sort((a, b) => b.length - a.length);
    const FPS_RES_INDEX = { "1k": 0, "2k": 1, "4k": 2 };
    let fpsResolution = "2k";

    // 实测帧数修正表：特定 CPU + 显卡组合下的实测值（以 1080p 为准），
    // 其他分辨率按该游戏的显卡负载系数等比换算
    const FPS_MEASURED = [
        { cpu: /3400G/, gpu: /VEGA/, games: { "GTA6": 5, "黑神话悟空": 10, "赛博朋克": 10, "绝地求生": 30, "燕云十六声": 20, "三角洲行动": 25, "战地风云": 21, "无畏契约": 80, "魔兽世界": 25, "CS2": 55, "英雄联盟": 90, "Apex 英雄": 41, "永劫无间": 31 } },
        { cpu: /14100F/, gpu: /6500XT/, games: { "无畏契约": 200, "英雄联盟": 250 } },
        { cpu: /5600(?!X|G)/, gpu: /RTX5060(?!TI)/, games: { "三角洲行动": 200 } },
        { cpu: /5500/, gpu: /6500XT/, games: { "英雄联盟": 150, "CS2": 160, "Apex 英雄": 95 } },
        { cpu: /5500(?!X3D|GT)/, gpu: /GT1030/, games: { "无畏契约": 125 } }
    ];

    function getMeasuredFps(g, cpuValue, vgaValue, resIdx) {
        const cpuN = normalizeFpsModel(cpuValue);
        const gpuN = normalizeFpsModel(vgaValue);
        if (!cpuN || !gpuN) return null;
        for (let i = 0; i < FPS_MEASURED.length; i++) {
            const rule = FPS_MEASURED[i];
            if (rule.cpu.test(cpuN) && rule.gpu.test(gpuN) && rule.games[g.n] !== undefined) {
                return Math.round(rule.games[g.n] * (g.res ? (g.res[resIdx] / g.res[0]) : 1));
            }
        }
        return null;
    }

    // 型号归一化：忽略空格、横线、下划线及大小写差异
    function normalizeFpsModel(s) {
        return (s || "").toUpperCase().replace(/[\s\-_.]/g, "");
    }

    // 匹配显卡性能表键名：先按原键名包含匹配，再兼容省略「RX」前缀的写法（如「双敏6500XT 暴雪白色」）
    function matchGpuKey(n, keys) {
        for (let i = 0; i < keys.length; i++) {
            if (n.includes(keys[i])) return keys[i];
        }
        for (let i = 0; i < keys.length; i++) {
            if (/^RX/.test(keys[i]) && n.includes(keys[i].slice(2))) return keys[i];
        }
        return null;
    }

    // 判断是否 AMD 显卡（含省略 RX 前缀的型号），供三角洲的 AMD 显卡系数使用
    function isAmdGpu(vgaValue) {
        const n = normalizeFpsModel(vgaValue);
        if (/RADEON/.test(n)) return true;
        const key = matchGpuKey(n, FPS_GPU_KEYS);
        return !!key && /^RX/.test(key);
    }

    // 显卡性能指数：优先查本地游戏性能表，未收录时回退到鲁大师显卡分换算
    function getGpuFpsIndex(vgaValue) {
        const n = normalizeFpsModel(vgaValue);
        if (!n) return null;
        const key = matchGpuKey(n, FPS_GPU_KEYS);
        if (key) return FPS_GPU_INDEX[key];
        const refScore = ludashiScores.vga["RTX4060"] || 359793;
        for (let i = 0; i < LUDASHI_VGA_KEYS.length; i++) {
            const k = normalizeFpsModel(LUDASHI_VGA_KEYS[i]);
            if (n.includes(k) || (/^RX/.test(k) && n.includes(k.slice(2)))) {
                return Math.max(5, Math.round(ludashiScores.vga[LUDASHI_VGA_KEYS[i]] / refScore * 100));
            }
        }
        return null;
    }

    // 未选独显时（集显配置）：按 CPU 型号判断自带核显，返回核显名称参与帧数/推荐度估算
    function getIgpuFallbackName(cpuValue) {
        const n = normalizeFpsModel(cpuValue);
        if (!n) return null;
        const isIntel = /酷睿|ULTRA|INTEL|I[3579]\d{3,5}/.test(n);
        const isAmd = /锐龙|RYZEN|AMD|R[3579]\d{3,4}/.test(n);
        // 型号名里直接标注了核显/集显
        if (/集显|核显/.test(n)) return isIntel ? "Intel UHD 核显" : "AMD Vega 核显";
        // AMD APU：型号数字后以 G / GT 结尾（3400G、5600G、5600GT、5700G 等）
        if (isAmd && /\d{3,4}G(?:T)?(?:散|盒|中文原盒|$)/.test(n)) return "AMD Vega 核显";
        // Intel 不带 F 的型号自带核显
        if (isIntel && !/F/.test(n)) return "Intel UHD 核显";
        return null;
    }

    // 三角洲行动专用：同级别下 Intel 游戏帧数高于 AMD（Intel 上浮 8%，AMD 下浮 5%）
    function cpuBrandAdjust(n) {
        if (/I3|I5|I7|I9|ULTRA|酷睿|INTEL/.test(n)) return 1.08;
        if (/R3|R5|R7|R9|RYZEN|锐龙|AMD/.test(n)) return 0.95;
        return 1;
    }

    // 无畏契约专用：按 CPU 档位逐级提升帧数（R5-5500 为 200 帧，5600 为 240 帧，高配继续上探，
    // 低于 5500 的档位逐级下探，E5 等老旧平台约 100 帧）
    function valCpuFps(cpuFactor) {
        if (cpuFactor <= 0.55) return 100;
        if (cpuFactor <= 0.75) return 160;
        if (cpuFactor <= 0.95) return 200;
        if (cpuFactor <= 1.02) return 240;
        if (cpuFactor <= 1.10) return 280;
        if (cpuFactor <= 1.18) return 310;
        if (cpuFactor <= 1.30) return 350;
        if (cpuFactor <= 1.45) return 390;
        if (cpuFactor <= 1.60) return 440;
        if (cpuFactor <= 1.86) return 500;
        if (cpuFactor <= 2.05) return 560;
        return 620;
    }

    // 魔兽世界专用：CPU 主导，帧数 30-120 按档位线性提升
    function wowCpuFps(cpuFactor) {
        if (cpuFactor <= 0.55) return 30;
        if (cpuFactor <= 0.75) return 45;
        if (cpuFactor <= 0.95) return 55;
        if (cpuFactor <= 1.02) return 65;
        if (cpuFactor <= 1.10) return 75;
        if (cpuFactor <= 1.18) return 85;
        if (cpuFactor <= 1.30) return 95;
        if (cpuFactor <= 1.45) return 105;
        if (cpuFactor <= 1.65) return 115;
        return 120;
    }
    // 检测 AMD X3D 处理器（大缓存对魔兽世界特别友好）
    function isX3dCpu(cpuValue) {
        if (!cpuValue) return false;
        return /X\s*3D/i.test(cpuValue);
    }

    // CPU 游戏性能系数：优先查游戏性能表，未收录型号按鲁大师 CPU 分换算
    function getCpuFpsFactor(cpuValue) {
        if (!cpuValue || !cpuValue.trim()) return 1;
        const n = normalizeFpsModel(cpuValue);
        // 优先使用游戏性能系数表
        for (let i = 0; i < FPS_CPU_GAMING_KEYS.length; i++) {
            const key = FPS_CPU_GAMING_KEYS[i];
            if (n.includes(normalizeFpsModel(key))) return FPS_CPU_GAMING[key];
        }
        // 未收录型号按鲁大师 CPU 分换算（放大差距）
        for (let i = 0; i < FPS_CPU_KEYS.length; i++) {
            const key = FPS_CPU_KEYS[i];
            if (n.includes(normalizeFpsModel(key))) {
                const factor = Math.pow(ludashiScores.cpu[key] / 600000, 1.4);
                return Math.min(2.2, Math.max(0.3, factor));
            }
        }
        return 0.75;
    }

    function renderFpsRows() {
        const list = document.getElementById("fpsList");
        if (!list || list.dataset.ready === "1") return;
        list.innerHTML = FPS_GAMES.map(function(g) {
            const cacheKey = gameCacheKey(g.img);
            const cached = getCachedImageSrc(cacheKey);
            const remoteUrl = buildGameImgUrl(g.img);
            const src = cached || remoteUrl;
            return '<div class="fps-row">' +
                '<div class="fps-ico" style="' + g.style + '">' +
                    '<span>' + g.ico + '</span>' +
                    '<img src="' + src + '" data-cache-key="' + cacheKey + '" data-remote="' + remoteUrl + '" alt="' + g.n + ' 封面" loading="lazy" crossorigin="anonymous" onerror="if(this.dataset.remote&&this.getAttribute(\'src\')!==this.dataset.remote){this.src=this.dataset.remote;}else{this.remove()}">' +
                '</div>' +
                '<div class="fps-main">' +
                    '<div class="fps-line">' +
                        '<span class="fps-game">' + g.n + '</span>' +
                        '<span class="fps-val empty" data-fps="' + g.n + '"><b>—</b><i>FPS</i></span>' +
                    '</div>' +
                    '<div class="fps-track"><div class="fps-fill"></div></div>' +
                '</div>' +
            '</div>';
        }).join("");
        list.dataset.ready = "1";
        // 异步预拉取未缓存的游戏封面图，存进 IndexedDB 供下次使用（等首屏资源加载完再延迟空闲执行，避免抢带宽）
        var idleCb = window.requestIdleCallback || function(cb){ setTimeout(cb, 1000); };
        var scheduleCoverPreload = function(){
            setTimeout(function(){ idleCb(function(){ preloadGameCovers(); }); }, 3000);
        };
        if (document.readyState === 'complete') scheduleCoverPreload();
        else window.addEventListener('load', scheduleCoverPreload, { once: true });
    }

    // 预拉取未缓存的游戏封面图：fetch 远程 → saveToCache(blob) → 若页面上有对应 img 则即时替换 src
    let gameCoverPreloaded = false;
    async function preloadGameCovers() {
        if (gameCoverPreloaded) return;
        gameCoverPreloaded = true;
        try {
            await Promise.all(FPS_GAMES.map(async function(g) {
                const cacheKey = gameCacheKey(g.img);
                if (hasCachedImage(cacheKey)) return;
                // 先异步查 IndexedDB
                const asyncSrc = await getCachedImageSrcAsync(cacheKey);
                if (asyncSrc) {
                    // IndexedDB 命中，替换当前显示
                    const shown = document.querySelector('img[data-cache-key="' + cacheKey + '"]');
                    if (shown && shown.src !== asyncSrc) shown.src = asyncSrc;
                    return;
                }
                // 真没缓存 → 下载
                const url = buildGameImgUrl(g.img);
                const resp = await fetch(url);
                if (!resp.ok) return;
                const blob = await resp.blob();
                await saveToCache(cacheKey, blob, true);
                const objectURL = URL.createObjectURL(blob);
                imageCache[cacheKey] = { src: objectURL, loaded: true };
                const shown = document.querySelector('img[data-cache-key="' + cacheKey + '"]');
                if (shown && shown.src !== objectURL) shown.src = objectURL;
            }));
        } catch (e) {}
    }

    function setFpsRes(res) {
        fpsResolution = res in FPS_RES_INDEX ? res : "2k";
        document.querySelectorAll(".fps-tab").forEach(function(btn) {
            btn.classList.toggle("active", btn.dataset.res === fpsResolution);
        });
        updateGameFps();
    }

    function updateGameFps() {
        renderFpsRows();
        const vgaEl = document.getElementById("vga");
        const cpuEl = document.getElementById("cpu");
        const cpuValue = cpuEl ? cpuEl.value : "";
        // 未选独显时按 CPU 自带核显估算（集显配置），避免整栏显示「—」
        let vgaValue = vgaEl ? vgaEl.value : "";
        let gpuIndex = getGpuFpsIndex(vgaValue);
        if (gpuIndex === null) {
            const igpuName = getIgpuFallbackName(cpuValue);
            if (igpuName) {
                vgaValue = igpuName;
                gpuIndex = getGpuFpsIndex(igpuName);
            }
        }
        const cpuFactor = getCpuFpsFactor(cpuValue);
        const resIdx = FPS_RES_INDEX[fpsResolution] || 0;
        const hasGpu = gpuIndex !== null;

        // 先算出各游戏帧数，再统一按当前配置的最高帧数作为进度条基准，
        // 保证同样的帧数在各游戏间进度条长度一致
        const vals = FPS_GAMES.map(function(g) {
            if (!hasGpu) return null;
            let fps;
            if (g.ladder) {
                // CPU 主导型（如无畏契约）：以 CPU 档位为主，显卡越强也小幅提升（以 RX6500XT=45 为基准，最高约 +15%）
                const gpuBoost = Math.max(1, 1 + (gpuIndex - 45) / 100 * 0.10);
                fps = valCpuFps(cpuFactor) * gpuBoost * (resIdx === 0 ? 1 : resIdx === 1 ? 0.97 : 0.94);
            } else if (g.wowLadder) {
                // 魔兽世界专用：CPU 主导，X3D 处理器额外 +20 帧
                let base = wowCpuFps(cpuFactor);
                if (isX3dCpu(cpuValue)) base += 20;
                fps = base * (resIdx === 0 ? 1 : resIdx === 1 ? 0.97 : 0.94);
            } else if (g.cpuW !== undefined) {
                // 更吃显卡的游戏（如三角洲行动）：按显卡权重加权，CPU 影响较小
                // 品牌差异（AMD 显卡偏低、Intel CPU 偏高）仅在该游戏生效
                const gpuPerf = (g.brandRules && isAmdGpu(vgaValue) ? gpuIndex * 0.85 : gpuIndex) / 100;
                const cpuPerf = g.brandRules ? cpuFactor * cpuBrandAdjust(normalizeFpsModel(cpuValue)) : cpuFactor;
                fps = g.base * ((1 - g.cpuW) * gpuPerf + g.cpuW * cpuPerf) * g.res[resIdx];
            } else {
                // 显卡端帧数：分辨率只影响显卡部分，CPU 越好也会小幅带动显卡端帧数
                // amdPenalty：仅该游戏对 AMD 显卡打折（如生化危机9，N 卡帧数约比 A 卡高 30%）
                const gIdx = g.amdPenalty && isAmdGpu(vgaValue) ? gpuIndex * g.amdPenalty : gpuIndex;
                const gpuFps = g.base * (gIdx / 100) * g.res[resIdx] * (0.8 + 0.2 * cpuFactor);
                // CPU 端帧数上限：CPU 越好上限成倍提高，竞技类游戏通常由这一项决定
                const cpuFps = g.cpu * cpuFactor * (resIdx === 0 ? 1 : resIdx === 1 ? 0.97 : 0.94);
                fps = Math.min(gpuFps, cpuFps);
            }
            const measured = getMeasuredFps(g, cpuValue, vgaValue, resIdx);
            fps = measured !== null ? measured : Math.round(fps);
            if (g.cap) fps = Math.min(fps, g.cap);
            // 所有配置在 2K 分辨率下的最终显示帧率统一提高 20%
            if (resIdx === FPS_RES_INDEX["2k"]) fps = Math.round(fps * 1.2);
            return fps;
        });
        // 统一比例基准：当前配置下的最高帧数（至少 1，避免除零）
        const barMax = Math.max(1, Math.max.apply(null, vals.filter(function(v) { return v !== null; }).concat(0)));

        FPS_GAMES.forEach(function(g, idx) {
            const valEl = document.querySelector('.fps-val[data-fps="' + g.n + '"]');
            if (!valEl) return;
            const fill = valEl.closest(".fps-row").querySelector(".fps-fill");
            const fps = vals[idx];
            if (fps !== null) {
                valEl.className = "fps-val";
                valEl.innerHTML = "<b>" + fps + "</b><i>FPS</i>";
                fill.style.width = Math.min(100, Math.max(0, fps / barMax * 100)).toFixed(1) + "%";
            } else {
                valEl.className = "fps-val empty";
                valEl.innerHTML = "<b>—</b><i>FPS</i>";
                fill.style.width = "0%";
            }
        });

        // 同步刷新「使用需求推荐度」
        updateRecoPanel();
    }

    // ===================== 使用需求推荐度（按当前配置打星） =====================
    const RECO_ITEMS = [
        { n: "网游", tip: "看 CPU；AMD 同档高一星，有独立显卡加一星" },
        { n: "3A", tip: "看显卡，N 卡同档高一星" },
        { n: "直播", tip: "看 CPU，Intel 同档高一星" },
        { n: "剪辑", tip: "同直播，N 卡 5050 以上加一星" },
        { n: "科研", tip: "固态≥1T=4星（AMD低端U=3星），内存≥64G=5星" },
        { n: "建模", tip: "同剪辑" },
        { n: "渲染", tip: "同 3A" },
        { n: "AI部署", tip: "同 3A，16G 显存以上加两星" }
    ];

    // 是否 Intel 平台（Intel 在直播、剪辑、科研、建模上同档高一星）
    function recoIsIntel(n) {
        return /I3|I5|I7|I9|ULTRA|INTEL|酷睿/.test(n);
    }

    // 是否 AMD 处理器（网游中 AMD 同档比 Intel 高一星）
    function recoIsAmdCpu(n) {
        return /锐龙|RYZEN|R5|R7|R9/.test(n) && !recoIsIntel(n);
    }

    // 是否 N 卡（AI 本地部署依赖 CUDA）
    function recoIsNvidia(vgaValue) {
        const n = normalizeFpsModel(vgaValue);
        if (!n) return false;
        const key = matchGpuKey(n, FPS_GPU_KEYS);
        if (key) return /^(RTX|GTX|GT|TITAN)/.test(key);
        return /RTX|GTX|TITAN|GT\d/.test(n);
    }

    // 显卡显存：从型号名中取「8G / 16G / 24G」等标记，未标注时按 8G 估算
    // 注意避开「GRE」等型号关键字（如 RX7650GRE），只认常见显存容量
    function recoGpuVram(vgaValue) {
        const n = normalizeFpsModel(vgaValue);
        const re = /(\d{1,2})G(?=$|B\d?|D\d|[^0-9A-Z])/g;
        let m;
        while ((m = re.exec(n)) !== null) {
            const v = parseInt(m[1], 10);
            if ([4, 6, 8, 10, 11, 12, 16, 20, 24, 32].indexOf(v) >= 0) return v;
        }
        return 8;
    }

    // 固态容量（T）：识别「512G / 1T / 1TB / 2T」等写法，未标注返回 null
    function recoSsdTB(ssdValue) {
        const n = normalizeFpsModel(ssdValue);
        if (!n) return null;
        const tRe = /(\d{1,2})T/g;
        let m;
        while ((m = tRe.exec(n)) !== null) {
            const v = parseInt(m[1], 10);
            if ([1, 2, 4, 8].indexOf(v) >= 0) return v;
        }
        const gRe = /(\d{3,4})G/g;
        while ((m = gRe.exec(n)) !== null) {
            const v = parseInt(m[1], 10);
            if ([128, 256, 500, 512, 1024, 2048].indexOf(v) >= 0) return v / 1024;
        }
        return null;
    }

    // 内存容量（GB）：支持 32G、16G*2、32G(16*2) 等写法
    function recoRamGB(ramValue) {
        const n = normalizeFpsModel(ramValue);
        if (!n) return null;
        const cands = [];
        let m;
        const re1 = /(\d+)G[*×X](\d+)/g;
        while ((m = re1.exec(n)) !== null) cands.push(parseInt(m[1], 10) * parseInt(m[2], 10));
        const re2 = /(\d+)[*×X](\d+)G/g;
        while ((m = re2.exec(n)) !== null) cands.push(parseInt(m[1], 10) * parseInt(m[2], 10));
        const re3 = /\(\s*(\d+)[*×X](\d+)\s*\)/g;
        while ((m = re3.exec(n)) !== null) cands.push(parseInt(m[1], 10) * parseInt(m[2], 10));
        const re4 = /(\d+)G/g;
        while ((m = re4.exec(n)) !== null) cands.push(parseInt(m[1], 10));
        return cands.length ? Math.max.apply(null, cands) : null;
    }

    // 网游：5500=2、5600=3、9800X3D 及以上=5；AMD 同档比 Intel 高一星
    function recoOnlineStars(cpuFactor, isAmd) {
        const base = cpuFactor >= 1.95 ? 4 : cpuFactor >= 1.45 ? 3 : cpuFactor >= 0.97 ? 2 : 1;
        return isAmd ? Math.min(5, base + 1) : base;
    }

    // 直播 / 科研：Intel 14400F=3、14600KF=4、再往上=5、往下=2；AMD 同档降一星
    function recoCpuWorkStars(cpuFactor, isAmd, nvBonus) {
        let s = cpuFactor >= 1.38 ? 5 : cpuFactor >= 1.36 ? 4 : cpuFactor >= 1.15 ? 3 : 2;
        if (isAmd) s -= 1;
        if (nvBonus) s += 1;
        return Math.max(1, Math.min(5, s));
    }

    // 3A / 渲染：N 卡 5050=3、5060=4、5060 以上=5；AMD 同档降一星
    function recoGpuStars(gpuIndex, isN) {
        if (gpuIndex < 64) return 1;
        const base = gpuIndex >= 116 ? 4 : gpuIndex >= 93 ? 3 : 2;
        return Math.min(5, base + (isN ? 1 : 0));
    }

    function updateRecoPanel() {
        const grid = document.getElementById("recoGrid");
        if (!grid) return;
        const cpuValue = (document.getElementById("cpu") || {}).value || "";
        let vgaValue = (document.getElementById("vga") || {}).value || "";
        const ssdValue = (document.getElementById("ssd") || {}).value || "";
        const ramValue = (document.getElementById("ram") || {}).value || "";

        const cpuFactor = cpuValue.trim() ? getCpuFpsFactor(cpuValue) : null;
        // 未选独显时按 CPU 自带核显评估（集显配置）
        let gpuIndex = getGpuFpsIndex(vgaValue);
        if (gpuIndex === null) {
            const igpuName = getIgpuFallbackName(cpuValue);
            if (igpuName) {
                vgaValue = igpuName;
                gpuIndex = getGpuFpsIndex(igpuName);
            }
        }
        const cpuName = normalizeFpsModel(cpuValue);
        const isAmd = recoIsAmdCpu(cpuName);
        const isN = recoIsNvidia(vgaValue);
        // N 卡且达到 RTX5050 及以上，剪辑/建模各加一星
        const nv5050 = isN && gpuIndex !== null && gpuIndex >= FPS_GPU_INDEX.RTX5050;

        const gpuStars = gpuIndex !== null ? recoGpuStars(gpuIndex, isN) : 1;
        // 是否独立显卡（排除核显）
        const gpuKey = matchGpuKey(normalizeFpsModel(vgaValue), FPS_GPU_KEYS);
        const hasDiscreteGpu = gpuIndex !== null && ["INTELUHD", "AMDVEGA", "AMDRADEON"].indexOf(gpuKey || "") < 0
            && !/核显/.test(normalizeFpsModel(vgaValue));
        // 网游：CPU 分档 + 有独立显卡加一星
        const onlineStars = Math.min(5, (cpuFactor !== null ? recoOnlineStars(cpuFactor, isAmd) : 1) + (hasDiscreteGpu ? 1 : 0));
        // AI：同 3A，16G 显存及以上再加两星
        const aiStars = gpuIndex !== null
            ? Math.min(5, gpuStars + (recoGpuVram(vgaValue) >= 16 ? 2 : 0)) : 1;
        // 科研：固态 ≥1T 给 4 星（AMD 低端 U 即性能系数 <1.15 的型号封顶 3 星）；
        // 低于 1T 在直播基础上扣一星；内存 ≥64G 才能五星
        let officeStars = cpuFactor !== null ? recoCpuWorkStars(cpuFactor, isAmd, false) : 1;
        const ssdTB = recoSsdTB(ssdValue);
        if (ssdTB !== null && ssdTB >= 1) {
            officeStars = (isAmd && cpuFactor !== null && cpuFactor < 1.15) ? 3 : 4;
        }
        else if (ssdTB !== null && ssdTB < 1) officeStars = Math.max(1, officeStars - 1);
        const ramGB = recoRamGB(ramValue);
        officeStars = ramGB !== null && ramGB >= 64 ? 5 : Math.min(4, officeStars);

        // 直播：看 CPU，Intel 同档高一星；i7/i9（含 Ultra 7/9）直接 4 星以上
        // 注意：cpuName 已由 normalizeFpsModel 去掉空格/横线并转大写（如 I712700KF散、中文原盒I914900KF）
        let liveStars = cpuFactor !== null ? recoCpuWorkStars(cpuFactor, isAmd, false) : 1;
        if (/(^|[^A-Z0-9])I[79]\d|ULTRA[79]/.test(cpuName)) liveStars = Math.max(4, liveStars);
        const stars = [
            // 网游：看 CPU，AMD 同档高一星，有独立显卡再加一星
            onlineStars,
            // 3A 游戏：看显卡，N 卡同档高一星
            gpuStars,
            // 直播：看 CPU，Intel 同档高一星
            liveStars,
            // 剪辑：同直播，N 卡 5050 以上加一星
            cpuFactor !== null ? recoCpuWorkStars(cpuFactor, isAmd, nv5050) : 1,
            // 科研：固态 ≥1T 给 4 星，内存 ≥64G 才给 5 星
            officeStars,
            // 建模：同剪辑
            cpuFactor !== null ? recoCpuWorkStars(cpuFactor, isAmd, nv5050) : 1,
            // 渲染：同 3A
            gpuStars,
            // AI 本地部署：同 3A + 大显存加成
            aiStars
        ];

        grid.innerHTML = RECO_ITEMS.map(function (it, i) {
            let starHtml = "";
            for (let j = 1; j <= 5; j++) {
                starHtml += '<span class="' + (j <= stars[i] ? "" : "off") + '">★</span>';
            }
            return '<div class="reco-item" title="' + it.tip + '（' + stars[i] + ' 星）">' +
                '<span class="reco-name">' + it.n + '</span>' +
                '<span class="reco-stars" aria-label="' + it.n + ' ' + stars[i] + ' 星">' + starHtml + '</span>' +
            '</div>';
        }).join("");
    }

    function saveNow(){
        let o={user:document.getElementById("user").value};
        // 新增other字段到保存数据
        ["cpu","ram","board","cooler","vga","ssd","hdd","case","fan","power","other"].forEach(k=>{
            o[k]=document.getElementById(k).value;
            o[k+"p"]=document.getElementById(k+"-p").value;
        });
        // 保存风扇数量与单价
        o.fanQty = fanQty;
        o.fanUnitPrice = fanUnitPrice;
        o.remark1 = document.getElementById("remark1").value;
        o.remark2 = document.getElementById("remark2").value;
        // 保存服务项目勾选状态
        o.services = getSelectedServices();
        localStorage.setItem("last",JSON.stringify(o));
    }

    // 点击「客户名称」：仅保留「其他」默认文案、备注默认模板、服务默认勾选，其余配置全部清除
    function clearConfigOnly(){
        document.getElementById("user").value = "";
        ["cpu","ram","board","cooler","vga","ssd","hdd","case","fan","power"].forEach(k=>{
            document.getElementById(k).value = "";
            document.getElementById(k+"-p").value = "";
            document.getElementById(k).classList.remove('selected');
        });
        // 「其他」栏保留默认文案，价格 0
        document.getElementById("other").value = "不含显示器键盘鼠标耳机，赠品：鼠标垫 不含平台手续费";
        document.getElementById("other-p").value = 0;
        showCaseImage(null);
        showCoolerImage(null);
        showVgaImage(null);
        // 备注恢复默认模板文字
        migrateRemarkDefaults();
        // 服务项目恢复默认勾选
        loadServices(["视频验货/直播装机", "包装盒寄出", "WIN10", "烤机测试"]);
        updateServiceText();
        invoiceType = null;
        const btnPu = document.getElementById('btn-kai-pu');
        const btnZhuan = document.getElementById('btn-kai-zhuan');
        if (btnPu) btnPu.classList.remove('active');
        if (btnZhuan) btnZhuan.classList.remove('active');
        hideUserDropdown();
        remarkProfitManual = null;
        saveNow();
        calc();
    }

    // 备注默认文字迁移：将旧的默认备注文字替换为新版默认文字
    function migrateRemarkDefaults() {
        const newR1 = "6%润：调货装机走线系统调试打包、店铺运营、三年一对一售后";
        const newR2 = "盒装CPU、主板、内存、固态、显卡等包装盒一起发货，运费到付80左右含保价";
        const r1 = document.getElementById("remark1");
        const r2 = document.getElementById("remark2");
        if (r1) r1.value = newR1;
        if (r2) r2.value = newR2;
    }

    // 获取选中的服务项目
    function getSelectedServices() {
        const services = [];
        if (document.getElementById("svc-videolive").checked) services.push("视频验货/直播装机");
        if (document.getElementById("svc-boxing").checked) services.push("包装盒寄出");
        if (document.getElementById("svc-win10").checked) services.push("WIN10");
        if (document.getElementById("svc-win11").checked) services.push("WIN11");
        if (document.getElementById("svc-ubuntu").checked) services.push("Ubuntu");
        if (document.getElementById("svc-design").checked) services.push("安装软件");
        if (document.getElementById("svc-light").checked) services.push("关灯");
        if (document.getElementById("svc-burntest").checked) services.push("烤机测试");
        return services;
    }

    // 更新服务项目勾选状态显示
    function updateServiceText() {
        const services = getSelectedServices();
        // 如果有选中的服务，可以在控制台查看
    }

    // 加载配置时恢复服务项目勾选状态
    function loadServices(services) {
        if (!services || !Array.isArray(services)) return;
        // 向后兼容：如果有旧数据，视频验货或直播装机任一个勾选，就勾选新的合并项
        let videoLiveChecked = services.includes("视频验货/直播装机") || 
                               services.includes("视频验货") || 
                               services.includes("装软件") ||
                               services.includes("直播装机") || 
                               services.includes("包邮");
        
        document.getElementById("svc-videolive").checked = videoLiveChecked;
        document.getElementById("svc-boxing").checked = services.includes("包装盒寄出");
        document.getElementById("svc-win10").checked = services.includes("WIN10");
        document.getElementById("svc-win11").checked = services.includes("WIN11");
        document.getElementById("svc-ubuntu").checked = services.includes("Ubuntu");
        document.getElementById("svc-design").checked = services.includes("安装软件");
        document.getElementById("svc-light").checked = services.includes("关灯");
        document.getElementById("svc-burntest").checked = services.includes("烤机测试");
    }

    // 新增：更新实时日期时间
    function updateDateTime() {
        const now = new Date();
        // 格式化日期时间：YYYY-MM-DD HH:MM:SS
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        const seconds = String(now.getSeconds()).padStart(2, '0');
        
        const formattedTime = `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
        document.getElementById("datetimeDisplay").textContent = formattedTime;
    }

    // 风扇数量调节：风扇价格 = 数量 × 单价
    let fanQty = 7;
    let fanUnitPrice = 20;
    function updateFanTotal(){
        // 仅在选择/输入了风扇型号时按 数量×单价 刷新总价
        if(document.getElementById('fan').value){
            document.getElementById('fan-p').value = fanUnitPrice * fanQty;
        }
    }
    function setFanQty(q){
        fanQty = Math.max(0, Math.min(99, q));
        document.getElementById('fan-qty-num').textContent = fanQty;
        updateFanTotal();
        calc();
        saveNow();
    }
    let fanQtyBound = false;
    function bindFanQty(){
        // 防止重复绑定导致点一次数量变化2次
        if(fanQtyBound) return;
        fanQtyBound = true;
        document.getElementById('fan-qty-minus').addEventListener('click', function(){ setFanQty(fanQty - 1); });
        document.getElementById('fan-qty-plus').addEventListener('click', function(){ setFanQty(fanQty + 1); });
        // 手动修改风扇总价时反推单价，保持 数量×单价 一致
        document.getElementById('fan-p').addEventListener('input', function(){
            if(fanQty > 0){
                const v = parseFloat(this.value);
                if(!isNaN(v)) fanUnitPrice = v / fanQty;
            }
        });
    }

    function setDefaultItems(){
        // 默认风扇：棱镜4 共7把，单把20元，合计140元
        fanQty = 7;
        fanUnitPrice = 20;
        document.getElementById('fan-qty-num').textContent = fanQty;
        bindFanQty();
        const defaults = {
            cooler: { n: "大镰刀 赤兔马单塔六铜管 解热功耗230W", p: 98 },
            case: { n: "黑色海景房", p: 129 },
            fan: { n: "棱镜4", p: 140 },
            power: { n: "宏碁 额定550W 80PLUS铜牌全模组 3C", p: 229 },
            other: { n: "不含显示器键盘鼠标耳机，赠品：鼠标垫 不含平台手续费", p: 0 }
        };
        for (let key in defaults) {
            document.getElementById(key).value = defaults[key].n;
            document.getElementById(key + "-p").value = defaults[key].p;
        }
        calc();
        showCaseImage(defaults.case.n);
        showCoolerImage(defaults.cooler.n);
    }

    // 首屏渲染完成后的空闲时间再启动云同步，避免与首屏渲染、图片加载争抢主线程与网络
    document.addEventListener('DOMContentLoaded', function(){
        var startSync = function(){
            var c = null;
            try { c = JSON.parse(localStorage.getItem('syncConfig')); } catch(e){}
            if (!c || !c.repo || !c.token) return;
            try { if(window.SyncModule && SyncModule.start) SyncModule.start(); } catch(e){}
        };
        if (window.requestIdleCallback) requestIdleCallback(startSync, { timeout: 2000 });
        else setTimeout(startSync, 800);
    }, { once: true });

    async function initPage(){
        // 图片缓存改为浏览器空闲时再读取，不再与首屏表单恢复/算价争抢主线程（图片展示有异步 IndexedDB 兜底）
        var runWhenIdle = window.requestIdleCallback || function(cb){ setTimeout(cb, 300); };
        runWhenIdle(function(){ try { loadCachedImages(); } catch(e){} });
        
        let d=localStorage.getItem("last");
        if(d){
            d=JSON.parse(d);
            document.getElementById("user").value=d.user||"";
            bindFanQty();
            ["cpu","ram","board","cooler","vga","ssd","hdd","case","fan","power","other"].forEach(k=>{
                document.getElementById(k).value=d[k]||"";
                document.getElementById(k+"-p").value=d[k+"p"]||"";
            });
            // 恢复风扇数量与单价（旧存档没有该字段时保持默认 7把×20元）
            if(d.fanQty!==undefined && d.fanQty!==null){
                fanQty=d.fanQty;
                document.getElementById('fan-qty-num').textContent=fanQty;
            }
            if(d.fanUnitPrice){ fanUnitPrice=d.fanUnitPrice; }
            // 加载备注（兼容旧格式和新格式）
            if (d.remark1) {
                document.getElementById("remark1").value = d.remark1;
            }
            if (d.remark2) {
                document.getElementById("remark2").value = d.remark2;
            } else if (d.remark) {
                const parts = d.remark.split('\n');
                if (parts[0]) document.getElementById("remark1").value = parts[0];
                if (parts[1]) document.getElementById("remark2").value = parts[1];
            }
            migrateRemarkDefaults();
            // 加载服务项目勾选状态
            if (d.services) {
                loadServices(d.services);
            }
            calc();
            
            // 如果选择了机箱，显示对应的图片
            const selectedCase = document.getElementById("case").value;
            if(selectedCase) {
                showCaseImage(selectedCase);
            }

            // 如果选择了散热器，显示对应的图片
            const selectedCooler = document.getElementById("cooler").value;
            if(selectedCooler) {
                showCoolerImage(selectedCooler);
            }

            // 如果选择了显卡，显示对应的图片
            const selectedVga = document.getElementById("vga").value;
            if(selectedVga) {
                showVgaImage(selectedVga);
            }
        } else {
            setDefaultItems();
        }
        // 显卡/CPU 型号输入时实时刷新游戏帧数面板（初始帧数已由上方 calc() 计算，无需重复计算）
        ["cpu", "vga"].forEach(function(k){
            const el = document.getElementById(k);
            if (el) el.addEventListener("input", updateGameFps);
        });
        // 初始化客户名称下拉列表
        initUserDropdown();
        
        // 初始化并启动实时日期时间更新（页面隐藏时自动暂停，节省资源）
        updateDateTime();
        var dtTimer = setInterval(updateDateTime, 1000);
        document.addEventListener('visibilitychange', function () {
            if (document.hidden) {
                clearInterval(dtTimer);
                dtTimer = null;
            } else if (!dtTimer) {
                updateDateTime();
                dtTimer = setInterval(updateDateTime, 1000);
            }
        });
        
        // 不再在后台批量预下载全部机箱/散热器/显卡图片（近千张，会长时间占用网络与主线程）。
        // 图片在选中配件时按需下载并缓存；需要全量缓存时，可从“图片缓存”弹窗手动下载。
    }

    // 隐藏首屏加载骨架（性能优化）
    function hidePageLoader() {
        var loader = document.getElementById('pageLoader');
        if (loader) {
            loader.classList.add('pl-hidden');
            setTimeout(function () { if (loader.parentNode) loader.remove(); }, 350);
        }
    }

    // 首屏初始化：DOMContentLoaded 时恢复配置/计算首屏并隐藏加载骨架，不再等待 window.onload 上的图片等资源
    function bootPage() {
        try { initPage(); } finally { hidePageLoader(); }
    }
    if (document.readyState === 'complete') {
        bootPage();
    } else {
        document.addEventListener('DOMContentLoaded', bootPage, { once: true });
    }
    // 页面 load 后的空闲时间再预取截图模块与 html2canvas：不影响首屏速度，又让截图功能随后可用
    (function scheduleScreenshotPrefetch(){
        var prefetch = function(){
            setTimeout(function(){
                var run = function(){
                    loadScreenshotModule().then(function(){
                        if (typeof html2canvas === 'undefined' && typeof ensureHtml2canvas === 'function') return ensureHtml2canvas();
                    }).catch(function(){});
                };
                if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 2000 });
                else run();
            }, 4000);
        };
        if (document.readyState === 'complete') prefetch();
        else window.addEventListener('load', prefetch, { once: true });
    })();

    // 已保存配置列表内存缓存：避免每次保存/加载/刷新下拉都重复 JSON.parse 整套配置列表
    let _savedListRaw = null;
    let _savedListCache = null;
    function getSavedList() {
        let raw = null;
        try { raw = localStorage.getItem("list"); } catch(e) { raw = null; }
        if (_savedListCache && raw === _savedListRaw) return _savedListCache;
        let arr = [];
        if (raw) {
            try {
                const p = JSON.parse(raw);
                if (Array.isArray(p)) arr = p;
            } catch(e) { arr = []; }
        }
        _savedListCache = arr;
        _savedListRaw = raw;
        return arr;
    }
    function setSavedList(list) {
        const raw = JSON.stringify(list);
        localStorage.setItem("list", raw);
        _savedListCache = list;
        _savedListRaw = raw;
    }
    window.getSavedList = getSavedList;
    window.setSavedList = setSavedList;

    function save(){
        try {
            let u=document.getElementById("user").value.trim();
            if(!u){
                showToast("请输入客户名称", "warning");
                return;
            }
            
            // 优先复用内存缓存，避免每次保存都重新解析整份配置列表
            const list = getSavedList().slice();
            
            let o={name:u,time:new Date().toLocaleString()};
            ["cpu","ram","board","cooler","vga","ssd","hdd","case","fan","power","other"].forEach(k=>{
                o[k]=document.getElementById(k).value;
                o[k+"p"]=document.getElementById(k+"-p").value;
            });
            o.remark1 = document.getElementById("remark1").value;
            o.remark2 = document.getElementById("remark2").value;
            o.services = getSelectedServices();
            // 保存风扇数量与单价
            o.fanQty = fanQty;
            o.fanUnitPrice = fanUnitPrice;
            // 自动同步用：唯一ID + 毫秒时间戳（不影响任何现有功能）
            o._ut = Date.now();
            o._id = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2,8);
            list.push(o);
            
            
            try {
                setSavedList(list);
            } catch(e) {
                console.error("保存到 localStorage 失败:",e);
                if(e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED') {
                    const totalSize = estimateLocalStorageSize();
                    
                    if (totalSize > 1024 * 1024 * 1024) {
                        showToast("存储空间已达 1GB 上限", "error", 5000);
                        return;
                    } else {
                        showToast("存储空间不足，正在清理缓存...", "warning");
                        if (clearImageCache()) {
                            try {
                                setSavedList(list);
                                showToast("缓存已清理，保存成功！", "success");
                                initUserDropdown();
                                try { if(window.SyncModule && SyncModule.notifyLocalChanged) SyncModule.notifyLocalChanged(); } catch(e){}
                                return;
                            } catch(e2) {
                                showToast("保存失败：清理后仍空间不足", "error", 5000);
                                return;
                            }
                        } else {
                            showToast("保存失败：无法清理缓存", "error");
                            return;
                        }
                    }
                } else {
                    showToast("保存失败：存储功能不可用", "error");
                    return;
                }
            }
            
            initUserDropdown();
            showToast("保存成功！当前共 " + list.length + " 个配置", "success");
            // 保存成功后触发全自动云同步（防抖 2.5 秒，未配置仓库时自动跳过）
            try { if(window.SyncModule && SyncModule.notifyLocalChanged) SyncModule.notifyLocalChanged(); } catch(e){}
        } catch(e) {
            console.error("保存配置时发生错误:",e);
            showToast("保存失败：系统错误，请重试", "error");
        }
    }
    
    // 估算 localStorage 使用的大小（字节）
    function estimateLocalStorageSize() {
        let totalSize = 0;
        for (let key in localStorage) {
            if (localStorage.hasOwnProperty(key)) {
                totalSize += localStorage[key].length * 2; // UTF-16 编码，每个字符 2 字节
            }
        }
        return totalSize;
    }
    
    // 清理图片缓存（自动清理版本，无确认对话框）
    function clearImageCache() {
        try {
            const STORAGE_KEY = 'tasi_image_cache';
            localStorage.removeItem(STORAGE_KEY);
            // 清空内存缓存
            for (const key in imageCache) {
                delete imageCache[key];
            }
            return true;
        } catch(e) {
            console.error('Failed to clear image cache:', e);
            return false;
        }
    }

    // 保存列表弹窗分页渲染：配置很多时先只渲染第一页，避免一次创建大量 DOM 卡顿
    const LOAD_MODAL_PAGE_SIZE = 100;
    let loadModalRenderedCount = 0;
    function renderLoadModalPage(reset){
        const mlist = document.getElementById("mlist");
        if(!mlist) return;
        const list = getSavedList();
        if(reset){ mlist.innerHTML = ""; loadModalRenderedCount = 0; }
        if(list.length === 0){
            mlist.innerHTML = "<div style='padding:10px;text-align:center;color:#333'>暂无保存</div>";
            return;
        }
        const start = loadModalRenderedCount;
        const end = Math.min(list.length, start + LOAD_MODAL_PAGE_SIZE);
        const oldMore = document.getElementById("loadMoreBtn");
        if(oldMore) oldMore.remove();
        if(end > start){
            let h = "";
            for(let j = start; j < end; j++){
                const i = list[j];
                h += `<div class='modal-item'><div>${i.name}</div><div style='font-size:12px;color:#2563EB'>${i.time}</div><button onclick="load(${j})">加载</button></div>`;
            }
            mlist.insertAdjacentHTML("beforeend", h);
            loadModalRenderedCount = end;
        }
        if(end < list.length){
            const more = document.createElement("button");
            more.id = "loadMoreBtn";
            more.type = "button";
            more.textContent = "加载更多（剩余 " + (list.length - end) + " 条）";
            more.style.cssText = "margin:10px auto;display:block;";
            more.onclick = function(){ renderLoadModalPage(false); };
            mlist.appendChild(more);
        }
    }
    function showLoad(){
        renderLoadModalPage(true);
        document.getElementById("loadModal").style.display="flex";
    }

    function load(idx){
        const list = getSavedList();
        let d = list[idx];
        if(!d) return;
        document.getElementById("user").value=d.name;
        ["cpu","ram","board","cooler","vga","ssd","hdd","case","fan","power","other"].forEach(k=>{
            document.getElementById(k).value=d[k]||"";
            document.getElementById(k+"-p").value=d[k+"p"]||"";
        });
        // 加载备注（兼容旧格式和新格式）
        if (d.remark1) {
            document.getElementById("remark1").value = d.remark1;
        }
        if (d.remark2) {
            document.getElementById("remark2").value = d.remark2;
        } else if (d.remark) {
            const parts = d.remark.split('\n');
            if (parts[0]) document.getElementById("remark1").value = parts[0];
            if (parts[1]) document.getElementById("remark2").value = parts[1];
        }
        migrateRemarkDefaults();
        // 加载服务项目勾选状态
        if (d.services) {
            loadServices(d.services);
        }
        calc();
        
        // 如果加载了机箱，显示对应的图片
        if(d.case) {
            showCaseImage(d.case);
        }

        // 如果加载了散热器，显示对应的图片
        if(d.cooler) {
            showCoolerImage(d.cooler);
        }

        // 如果加载了显卡，显示对应的图片
        if(d.vga) {
            showVgaImage(d.vga);
        }

        saveNow();
        closeModal('loadModal');
        alert("加载成功");
    }

    function closeModal(m){
        document.getElementById(m).style.display="none";
    }

    function reset(skipConfirm){
        if(!skipConfirm && !confirm("确定清空？"))return;
        localStorage.removeItem("last");
        remarkProfitManual = null;
        invoiceType = null;
        const btnPu = document.getElementById('btn-kai-pu');
        const btnZhuan = document.getElementById('btn-kai-zhuan');
        if (btnPu) btnPu.classList.remove('active');
        if (btnZhuan) btnZhuan.classList.remove('active');
        document.getElementById("user").value = "";
        ["cpu","ram","board","cooler","vga","ssd","hdd","case","fan","power","other"].forEach(k=>{
            document.getElementById(k).value = "";
            document.getElementById(k+"-p").value = "";
            document.getElementById(k).classList.remove('selected');
        });
        showCaseImage(null);
        showCoolerImage(null);
        showVgaImage(null);
        setDefaultItems();
    }

    function showUpdate(){
        document.getElementById("updateModal").style.display="flex";
    }

    // 优化更新报价功能：支持中文类目 + 英文类目
    function doUpdate(){
        let t=document.getElementById("updateText").value.trim();
        if(!t){alert("请输入更新内容");return}
        let lines=t.split("\n");
        let updateCount = 0;
        let notFoundList = [];
        
        lines.forEach(line=>{
            // 处理可能的空格问题
            let parts = line.split(",").map(part => part.trim());
            let [typeName,name,price] = parts;
            
            // 验证必要参数
            if(!typeName || !name || !price) return;
            
            // 转换中文类目为英文key
            let type = categoryMap[typeName] || typeName;
            
            // 检查品类是否存在
            if(!data[type]) {
                notFoundList.push(`品类不存在: ${typeName}`);
                return;
            }
            
            // 查找匹配的型号（精确匹配）
            let targetIndex = data[type].findIndex(item => item.n.trim() === name.trim());
            
            if(targetIndex !== -1){
                let newPrice = parseFloat(price);
                
                const specialSsdModels = [
                    "宏碁 N3500 512G NVME PCIE3.0 读3500 TLC",
                    "宏碁 GM7 1T PCIE 4.0 读7200写6300"
                ];
                if (type === "ssd" && specialSsdModels.includes(name.trim())) {
                    newPrice += 50;
                }
                
                data[type][targetIndex].p = newPrice;
                updateCount++;
                
                if (type === "vga" && name.trim() === "技嘉 RTX5070TI GAMING OC 16G 魔鹰") {
                    const msiModelIndex = data[type].findIndex(item => item.n.trim() === "微星-RTX5070Ti 16G VENTUS  3X OC");
                    if (msiModelIndex !== -1) {
                        data[type][msiModelIndex].p = newPrice;
                        updateCount++;
                    }
                }
                
                if (type === "ram" && name.trim() === "金百达 银爵 16G 8x2 3200 D4 C16") {
                    const gwModelIndex = data[type].findIndex(item => item.n.trim() === "光威 天策 16G（8*2）3200 白色 ");
                    if (gwModelIndex !== -1) {
                        data[type][gwModelIndex].p = newPrice + 99;
                        updateCount++;
                    }
                }
                
                if (type === "ram" && name.trim() === "金百达 银爵 32G 16x2 3200 D4 C16") {
                    const gwModelIndex = data[type].findIndex(item => item.n.trim() === "光威 天策 32G（16*2）3200 白色 ");
                    if (gwModelIndex !== -1) {
                        data[type][gwModelIndex].p = newPrice + 99;
                        updateCount++;
                    }
                }
            } else {
                notFoundList.push(`${typeName}: ${name} (型号未找到)`);
            }
        });
        
        // 更新后保存数据到本地
        saveData();
        closeModal('updateModal');
        
        // 提示更新结果
        let message = `报价更新完成！\n成功更新 ${updateCount} 条数据`;
        if(notFoundList.length > 0){
            message += `\n\n未找到的项目：\n${notFoundList.join('\n')}`;
        }
        alert(message);
        
        // 重新计算当前配置总价（如果更新的型号正在使用）
        calc();
        
        // 重新渲染所有下拉列表（更新当前显示的价格）
        ["cpu","ram","board","cooler","vga","ssd","hdd","case","fan","power","other"].forEach(k => {
            const inputVal = document.getElementById(k).value;
            if(inputVal) {
                const item = data[k].find(i => i.n === inputVal);
                if(item) {
                    document.getElementById(k+"-p").value = item.p;
                }
            }
        });
        
        // 数据更新后执行修复和排序
        afterDataUpdate();
    }

    // 优化添加型号功能：添加到列表最前面并永久保存 + 修复添加后不显示问题
    function showAdd(){
        // 清空输入框
        document.getElementById("addType").value = "";
        document.getElementById("addName").value = "";
        document.getElementById("addPrice").value = "";
        document.getElementById("addModal").style.display = "flex";
    }

    function doAdd(){
        const type = document.getElementById("addType").value;
        const name = document.getElementById("addName").value.trim();
        const price = parseFloat(document.getElementById("addPrice").value);

        // 验证输入
        if(!type){
            alert("请选择品类！");
            return;
        }
        if(!name){
            alert("请输入型号名称！");
            return;
        }
        if(isNaN(price) || price < 0){
            alert("请输入有效的价格（非负数）！");
            return;
        }

        // 检查是否已存在相同名称的型号（精确匹配）
        const exists = data[type].some(item => item.n.trim() === name);
        if(exists){
            alert("该型号已存在！");
            return;
        }

        // 添加新型号到列表最前面
        data[type].unshift({n: name, p: price});
        
        // 保存到localStorage永久存储
        saveData();
        
        closeModal('addModal');
        
        // 核心修复：添加完成后主动触发对应品类的下拉列表渲染
        // 先清空对应输入框的内容（避免过滤影响），再触发匹配
        const typeInput = document.getElementById(type);
        const currentValue = typeInput.value;
        typeInput.value = ""; // 清空输入框确保能显示所有选项
        match(type); // 主动触发下拉列表渲染
        typeInput.value = currentValue; // 恢复输入框原有内容
        
        alert("型号添加成功！");

        // 如果是显卡类型，执行排序
        if(type === 'vga') {
            afterDataUpdate();
        }
    }

    // ===================== 改价写文件功能 =====================
    // 直接修改某个配件的价格，并把修改写回 index.html 文件本身（刷新/重开页面后仍然生效）
    // 电脑版 Chrome/Edge 支持 File System Access API：首次写入时选择一次 index.html，之后记住授权；
    // 不支持的浏览器（Firefox/手机/微信内置）自动改为「读取原文件→打补丁→下载替换」方式。
    let peFileHandle = null;

    const PE_CATEGORIES = [["cpu","CPU"],["ram","内存"],["board","主板"],["cooler","散热器"],["fan","风扇"],["power","电源"],["other","其他配件"],["vga","显卡"],["ssd","固态硬盘"],["hdd","机械硬盘"],["case","机箱"]];

    function peOpenDB(){
        return new Promise((res,rej)=>{
            const r = indexedDB.open("priceEditDB",1);
            r.onupgradeneeded = ()=>{ r.result.createObjectStore("h"); };
            r.onsuccess = ()=>res(r.result);
            r.onerror = ()=>rej(r.error);
        });
    }
    async function peSaveHandle(h){
        try{
            const db = await peOpenDB();
            await new Promise((res,rej)=>{ const t=db.transaction("h","readwrite"); t.objectStore("h").put(h,"indexHtml"); t.oncomplete=res; t.onerror=()=>rej(t.error); });
        }catch(e){ /* 记不住句柄不影响本次写入 */ }
    }
    async function peLoadHandle(){
        try{
            const db = await peOpenDB();
            return await new Promise((res)=>{ const t=db.transaction("h","readonly"); const q=t.objectStore("h").get("indexHtml"); q.onsuccess=()=>res(q.result||null); q.onerror=()=>res(null); });
        }catch(e){ return null; }
    }

    function peEsc(s){ return s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"); }

    function showPriceEdit(){
        const typeSel = document.getElementById("peType");
        if(!typeSel.options.length){
            PE_CATEGORIES.forEach(([v,t])=>{ const o=document.createElement("option"); o.value=v; o.textContent=t; typeSel.appendChild(o); });
        }
        document.getElementById("peSearch").value = "";
        peRenderModels();
        peUpdateFileStatus();
        peGhFillInputs();
        document.getElementById("peNewPrice").value = "";
        document.getElementById("peModal").style.display = "flex";
    }

    function peRenderModels(){
        const type = document.getElementById("peType").value;
        // 关键字过滤：忽略空格、不区分大小写（与其他型号匹配规则一致）
        const kw = (document.getElementById("peSearch").value||"").trim().toUpperCase().replace(/\s+/g,"");
        const sel = document.getElementById("peModel");
        sel.innerHTML = "";
        let count = 0;
        (data[type]||[]).forEach(it=>{
            const nn = (it.n||"").toUpperCase().replace(/\s+/g,"");
            if(kw && !nn.includes(kw)) return;
            const o = document.createElement("option");
            o.value = it.n;
            o.textContent = it.n + "（当前 ¥" + it.p + "）";
            sel.appendChild(o);
            count++;
        });
        if(kw && !count){
            const o = document.createElement("option");
            o.disabled = true;
            o.textContent = "无匹配型号";
            sel.appendChild(o);
        }
        sel.title = count ? ("共 " + count + " 个匹配型号") : "";
    }

    // 搜索输入防抖：避免每敲一个字符就重建整份型号下拉
    let peRenderTimer = null;
    function peRenderModelsDebounced(){
        clearTimeout(peRenderTimer);
        peRenderTimer = setTimeout(peRenderModels, 150);
    }

    async function peUpdateFileStatus(){
        const el = document.getElementById("peFileStatus");
        if(!window.showOpenFilePicker){
            el.textContent = "当前浏览器不支持直接写文件（如微信/手机浏览器），确认后需选择原文件并下载替换。建议用电脑版 Chrome/Edge。";
            return;
        }
        const saved = await peLoadHandle();
        if(saved){ el.textContent = "已连接文件：" + (saved.name||"index.html") + "（写入时如需重新授权会再询问一次）"; }
        else{ el.textContent = "首次使用：点「确认改价」后会让你选择本页面对应的 index.html 文件，之后会记住，无需重复选择。"; }
    }

    // 联动改价规则（与既定约定一致），返回 [{type,name,price,rule}]
    function peLinkedChanges(type, name, price){
        const out = [];
        const eq = (a,b)=>a.trim()===b;
        const push = (t,n,price2,rule)=>out.push({type:t,name:n,price:price2,rule});
        if(type==="vga"){
            if(eq(name,"技嘉 RTX5070TI GAMING OC 16G 魔鹰")){
                push("vga","微星-RTX5070Ti 16G VENTUS  3X OC", price, "与魔鹰同价");
            }
            if(eq(name,"七彩虹 RTX5060TI 16G 战斧 DUO 双扇")){
                data.vga.forEach(it=>{
                    const nn = it.n.replace(/\s+/g,"").toUpperCase();
                    if(!nn.includes("RTX5060TI") || !nn.includes("16G")) return;
                    push("vga", it.n, price, "5060TI 16G统价");
                });
            }
            if(eq(name,"七彩虹 RTX5060TI 8G 战斧 DUO 双扇")){
                data.vga.forEach(it=>{
                    const nn = it.n.replace(/\s+/g,"").toUpperCase();
                    if(!nn.includes("RTX5060TI")) return;
                    if(!/^微星[\s-]?/.test(it.n)) return;
                    const m = nn.match(/(\d+)G/);
                    if(m ? m[1]==="8" : true) push("vga", it.n, price+199, "微星8G=战斧+199");
                });
            }
            if(eq(name,"七彩虹 RTX5060 8G 战斧 DUO 双扇")){
                push("vga","华硕 PRIME RTX5060 8G 大师三风扇黑色", price+600, "华硕PRIME5060=战斧+600");
                data.vga.forEach(it=>{
                    const nn = it.n.replace(/\s+/g,"").toUpperCase();
                    if(!nn.includes("RTX5060") || nn.includes("RTX5060TI")) return;
                    if(!/^微星-/.test(it.n)) return;
                    push("vga", it.n, price+100, "微星5060 8G=战斧+100");
                });
            }
            if(eq(name,"磐镭 RTX3050 8GD6 BLACK 双风扇 黑鳞甲") || eq(name,"磐镭 RTX3050 6GD6 BLACK 双风扇 黑鳞甲")){
                const ref8 = data.vga.find(i=>i.n.trim()==="磐镭 RTX3050 8GD6 BLACK 双风扇 黑鳞甲");
                const ref6 = data.vga.find(i=>i.n.trim()==="磐镭 RTX3050 6GD6 BLACK 双风扇 黑鳞甲");
                const price8 = eq(name,"磐镭 RTX3050 8GD6 BLACK 双风扇 黑鳞甲") ? price : (ref8 ? ref8.p : price);
                const price6 = eq(name,"磐镭 RTX3050 6GD6 BLACK 双风扇 黑鳞甲") ? price : (ref6 ? ref6.p : price);
                data.vga.forEach(it=>{
                    if(eq(it.n,"磐镭 RTX3050 8GD6 BLACK 双风扇 黑鳞甲")) return;
                    if(eq(it.n,"磐镭 RTX3050 6GD6 BLACK 双风扇 黑鳞甲")) return;
                    const nn = it.n.replace(/\s+/g,"").toUpperCase();
                    if(!nn.includes("RTX3050")) return;
                    if(eq(it.n,"华硕 RTX3050 6G DUAL 雪豹 黑色")) push("vga", it.n, Math.ceil((price6+350)/10)*10, "华硕3050雪豹=磐镭6GD6+350向上取整");
                    else if(/(^|[^\d])6G/.test(it.n)) push("vga", it.n, price6+300, "3050 6G统价=磐镭6GD6+300");
                    else push("vga", it.n, price8+350, "3050统价=磐镭黑鳞甲+350");
                });
            }
        }
        if(type==="ram"){
            if(eq(name,"金百达 银爵 16G 8x2 3200 D4 C16")){
                push("ram","光威 天策 16G（8*2）3200 白色 ", price+99, "与银爵16G同价+99");
                push("ram","阿斯加特 弗雷 16G 8*2 3200 黑甲", price, "与银爵16G同价");
            }
            if(eq(name,"金百达 银爵 32G 16x2 3200 D4 C16")){
                push("ram","光威 天策 32G（16*2）3200 白色 ", price+99, "与银爵32G同价+99");
                push("ram","阿斯加特 弗雷 32G 16*2 3200 黑甲", price, "与银爵32G同价");
            }
            if(eq(name,"金百达 银爵 32G 16x2 3600 D4 C18")){
                push("ram","海盗船 复仇者CMK 32G（16GX2）-D4-3600HZ", price+49, "海盗船CMK=银爵3600+49");
                push("ram","金泰克-D4-文曲星-64G（32GX2）-3200", price*2+299, "文曲星64G=银爵3600×2+299");
                push("ram","阿斯加特 DDR4 64G（32X2）3200", price*2+299, "阿斯加特64G=银爵3600×2+299");
                push("ram","光威 天策 64G（32*2）3200 白色 ", price*2+299, "天策64G=银爵3600×2+299");
            }
        }
        return out;
    }

    async function applyPriceEdit(){
        const type = document.getElementById("peType").value;
        const name = document.getElementById("peModel").value;
        const newPrice = parseFloat(document.getElementById("peNewPrice").value);
        if(!name){ alert("请选择型号！"); return; }
        if(isNaN(newPrice) || newPrice < 0){ alert("请输入有效的价格（非负数）！"); return; }
        const item = data[type].find(i=>i.n===name);
        if(!item){ alert("型号未找到！"); return; }

        // 汇总所有改动（主改动 + 联动），同名只保留第一条
        const changes = [{type: type, name: name, newP: newPrice}];
        peLinkedChanges(type, name, newPrice).forEach(l=>{
            if(l.type===type && l.name===name) return;
            const it = data[l.type].find(i=>i.n.trim()===l.name.trim());
            if(!it) return; // 联动型号不存在则跳过
            if(changes.some(c=>c.type===l.type && c.name===it.n)) return;
            changes.push({type: l.type, name: it.n, newP: l.price});
        });

        // 应用到内存数据并生成报告
        const reportLines = [];
        changes.forEach(c=>{
            const it = data[c.type].find(i=>i.n===c.name);
            c.oldP = it.p;
            it.p = c.newP;
            reportLines.push(c.name + "：" + c.oldP + " → " + c.newP);
        });

        // 更新界面：已选中配件的价格框同步刷新 + 重新计算 + 修复排序
        saveData();
        ["cpu","ram","board","cooler","vga","ssd","hdd","case","fan","power","other"].forEach(k=>{
            const v = document.getElementById(k).value;
            if(v){
                const it = data[k].find(i=>i.n===v);
                if(it) document.getElementById(k+"-p").value = it.p;
            }
        });
        calc();
        afterDataUpdate();
        closeModal('peModal');

        // 写入：GitHub 仓库（如已配置）+ 本地 index.html 文件
        const ghCfg = peGhGetCfg();
        let ghMsg = null, ghOk = false;
        if(ghCfg){
            const gh = await peWriteToGithub(changes, ghCfg);
            ghOk = gh.ok; ghMsg = gh.msg;
        }
        const localResult = await peWriteToFile(changes, !ghOk);
        alert("改价完成！\n\n" + reportLines.join("\n") + "\n\n" + (ghMsg ? ghMsg + "\n\n" : "") + localResult + "\n\n提醒：下次运行爬虫 update_prices.py 会覆盖手动改价。");
    }

    // 用「型号名→p值」的正则给文件文本打补丁，只改匹配行的价格
    function pePatchText(text, changes){
        const misses = [];
        changes.forEach(c=>{
            const re = new RegExp('(\\{\\s*n:\\s*"' + peEsc(c.name) + '"\\s*,\\s*p:\\s*)(\\d+(?:\\.\\d+)?)');
            if(re.test(text)){
                text = text.replace(re, (m, pre)=> pre + c.newP);
            }else{
                misses.push(c.name);
            }
        });
        return {text: text, misses: misses};
    }

    async function peWriteToFile(changes, allowPrompt){
        if(allowPrompt === undefined) allowPrompt = true;
        let handle = peFileHandle;
        let how = "已连接文件";
        if(!handle && window.showOpenFilePicker){
            const saved = await peLoadHandle();
            if(saved){
                try{
                    const opt = {mode:"readwrite"};
                    let perm = await saved.queryPermission(opt);
                    if(perm !== "granted" && allowPrompt) perm = await saved.requestPermission(opt);
                    if(perm === "granted"){ handle = saved; how = "上次连接的文件"; }
                }catch(e){ /* 授权失败则走重新选择 */ }
            }
        }
        if(!handle && allowPrompt && window.showOpenFilePicker){
            try{
                const picks = await window.showOpenFilePicker({
                    multiple: false,
                    types: [{description: "HTML 文件", accept: {"text/html": [".html",".htm"]}}]
                });
                handle = picks[0];
                const txt = await (await handle.getFile()).text();
                if(!txt.includes("defaultData")){
                    alert("所选文件里没有找到报价数据（defaultData），请重新选择本页面所在的 index.html！");
                    return "未写入文件。注意：内存中的价格已更新，但刷新后会丢失！";
                }
                peFileHandle = handle;
                peSaveHandle(handle);
                how = "新选择的文件";
            }catch(e){
                if(e && e.name === "AbortError") return "已取消文件选择，未写入文件。注意：内存中的价格已更新，但刷新后会丢失！";
                handle = null;
            }
        }
        if(handle){
            try{
                const text = await (await handle.getFile()).text();
                const r = pePatchText(text, changes);
                const w = await handle.createWritable();
                await w.write(r.text);
                await w.close();
                return "已写入文件：" + (handle.name||"index.html") + "（" + how + "），刷新页面后依然生效。"
                    + (r.misses.length ? "\n\n⚠ 以下型号在文件中未找到，未写入：\n" + r.misses.join("\n") : "");
            }catch(e){
                return "写入文件失败：" + (e && e.message ? e.message : e) + "。注意：内存中的价格已更新，但刷新后会丢失！";
            }
        }
        if(!allowPrompt) return "本地文件未写入（未连接本地文件）。";
        // 浏览器不支持直接写文件：读原文件→打补丁→下载替换
        if(!confirm("当前浏览器无法直接写文件。将让你选择原 index.html 文件，然后下载打好补丁的新文件，请用其替换原文件（同目录、同名）。是否继续？")){
            return "已取消。注意：内存中的价格已更新，但刷新后会丢失！";
        }
        return await pePickAndDownload(changes);
    }

    function pePickAndDownload(changes){
        return new Promise(resolve=>{
            const inp = document.createElement("input");
            inp.type = "file";
            inp.accept = ".html,.htm";
            inp.onchange = ()=>{
                const f = inp.files[0];
                if(!f){ resolve("已取消。注意：内存中的价格已更新，但刷新后会丢失！"); return; }
                const r = new FileReader();
                r.onload = ()=>{
                    try{
                        const res = pePatchText(String(r.result), changes);
                        const blob = new Blob([res.text], {type:"text/html"});
                        const a = document.createElement("a");
                        a.href = URL.createObjectURL(blob);
                        a.download = "index.html";
                        document.body.appendChild(a);
                        a.click();
                        setTimeout(()=>{ URL.revokeObjectURL(a.href); a.remove(); }, 1000);
                        resolve("已下载打好补丁的 index.html，请手动将其移动到原位置替换旧文件。"
                            + (res.misses.length ? "\n\n⚠ 以下型号未找到，未写入：\n" + res.misses.join("\n") : ""));
                    }catch(e){
                        resolve("处理失败：" + (e && e.message ? e.message : e) + "。注意：内存中的价格已更新，但刷新后会丢失！");
                    }
                };
                r.onerror = ()=>resolve("读取文件失败。注意：内存中的价格已更新，但刷新后会丢失！");
                r.readAsText(f);
            };
            inp.click();
        });
    }

    // ===================== 改价写入 GitHub 仓库 =====================
    // 通过 GitHub Contents API 直接更新仓库里的 index.html（Pages 约 1 分钟后自动发布）
    function peGhGetCfg(){
        try{ return JSON.parse(localStorage.getItem("peGithubCfg")) || null; }catch(e){ return null; }
    }
    function peGhFillInputs(){
        const cfg = peGhGetCfg() || {};
        document.getElementById("peGhRepo").value = cfg.repo || "tas1985/tas1985.github.io";
        document.getElementById("peGhBranch").value = cfg.branch || "main";
        document.getElementById("peGhPath").value = cfg.path || "index.html";
        document.getElementById("peGhToken").value = cfg.token || "";
        peGhStatusRefresh();
    }
    function peGhSaveCfg(){
        const cfg = {
            repo: document.getElementById("peGhRepo").value.trim(),
            branch: document.getElementById("peGhBranch").value.trim() || "main",
            path: document.getElementById("peGhPath").value.trim() || "index.html",
            token: document.getElementById("peGhToken").value.trim()
        };
        if(!cfg.repo || !cfg.token){ alert("请填写仓库名和 Token！"); return; }
        localStorage.setItem("peGithubCfg", JSON.stringify(cfg));
        peGhStatusRefresh();
        alert("GitHub 配置已保存（仅保存在本机浏览器中）");
    }
    function peGhClearCfg(){
        localStorage.removeItem("peGithubCfg");
        peGhFillInputs();
    }
    function peGhStatusRefresh(){
        const el = document.getElementById("peGhStatus");
        if(!el) return;
        const cfg = peGhGetCfg();
        if(cfg && cfg.token){
            el.textContent = "GitHub 已配置：" + cfg.repo + "（分支 " + cfg.branch + "）→ 改价将同时提交到线上仓库";
            el.style.color = "#16a34a";
        }else{
            el.textContent = "GitHub 未配置：改价只写入本地文件。展开下方设置填写 Token 后可同时写入线上仓库。";
            el.style.color = "#6b7280";
        }
    }
    function peUtf8ToB64(str){
        const bytes = new TextEncoder().encode(str);
        let bin = "";
        for(let i=0;i<bytes.length;i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin);
    }
    function peB64ToUtf8(b64){
        const bin = atob(b64.replace(/\s/g,""));
        const bytes = new Uint8Array(bin.length);
        for(let i=0;i<bin.length;i++) bytes[i] = bin.charCodeAt(i);
        return new TextDecoder().decode(bytes);
    }
    async function peWriteToGithub(changes, cfg){
        try{
            const api = "https://api.github.com/repos/" + cfg.repo + "/contents/" + cfg.path.replace(/^\/+/,"");
            const headers = {
                "Authorization": "Bearer " + cfg.token,
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28"
            };
            // 1. 读取远端文件（拿 sha + 最新内容）
            const getRes = await fetch(api + "?ref=" + encodeURIComponent(cfg.branch), { headers: headers });
            if(!getRes.ok){
                const why = getRes.status===401 ? "Token 无效或过期" : getRes.status===404 ? "仓库/分支/文件路径不对" : getRes.status===403 ? "Token 无 Contents 写权限或触发速率限制" : "HTTP " + getRes.status;
                return { ok:false, msg:"GitHub 读取失败（" + why + "）" };
            }
            const meta = await getRes.json();
            const remoteText = peB64ToUtf8(meta.content || "");
            // 2. 对远端最新内容打补丁
            const r = pePatchText(remoteText, changes);
            // 3. 提交
            const putRes = await fetch(api, {
                method: "PUT",
                headers: headers,
                body: JSON.stringify({
                    message: "改价: " + changes.map(c => c.name + " " + c.oldP + "->" + c.newP).join("; "),
                    content: peUtf8ToB64(r.text),
                    sha: meta.sha,
                    branch: cfg.branch
                })
            });
            if(!putRes.ok){
                return { ok:false, msg:"GitHub 写入失败（HTTP " + putRes.status + "，请检查 Token 权限或稍后重试）" };
            }
            return { ok:true, msg:"已提交到 GitHub 仓库 " + cfg.repo + "（分支 " + cfg.branch + "），GitHub Pages 约 1 分钟后自动更新线上页面。"
                + (r.misses.length ? "\n⚠ 远端文件中未找到以下型号，未写入：\n" + r.misses.join("\n") : "") };
        }catch(e){
            return { ok:false, msg:"GitHub 写入异常：" + (e && e.message ? e.message : e) };
        }
    }

    // 新增清空单个配件栏目的功能
    function clearItem(key) {
        document.getElementById(key).value = "";
        document.getElementById(key + "-p").value = "";
        document.getElementById(key).classList.remove('selected');
        calc(); // 重新计算总价
        saveNow(); // 保存当前状态
        // 隐藏下拉框（如果显示的话）
        document.getElementById(key + "-drop").style.display = "none";

        // 如果是机箱，清空图片
        if(key === 'case') {
            showCaseImage(null);
        }

        // 如果是散热器，清空图片
        if(key === 'cooler') {
            showCoolerImage(null);
        }

        // 如果是显卡，清空图片
        if(key === 'vga') {
            showVgaImage(null);
        }
    }

    // ========== 客户名称下拉列表功能 ==========
    // 懒加载优化：只缓存名称列表，点击输入框时仅渲染前 30 条匹配项，滚动到底部再加载更多，避免大量名称一次性渲染导致卡顿
    const USER_DROPDOWN_PAGE_SIZE = 30;
    let userNamesCache = [];
    let userDropdownRenderedCount = 0;
    let userDropdownEventsBound = false;

    // 刷新客户名称缓存（不再一次性构建全部 DOM）
    // 按每个客户名称的最新更新时间(_ut)倒序排列，最近更新的排在最前面
    function initUserDropdown() {
        const list = getSavedList();
        // 为每个客户名称记录最新的更新时间 _ut
        const nameLatestTime = {};
        list.forEach(item => {
            const name = item.name;
            if (!name || !name.trim()) return;
            const t = item._ut || 0;
            if (!nameLatestTime[name] || t > nameLatestTime[name]) {
                nameLatestTime[name] = t;
            }
        });
        // 按最新更新时间倒序排列
        userNamesCache = Object.keys(nameLatestTime).sort((a, b) => nameLatestTime[b] - nameLatestTime[a]);
        const dropdown = document.getElementById("userDropdown");
        if (dropdown) {
            dropdown.innerHTML = "";
            userDropdownRenderedCount = 0;
        }
        bindUserDropdownEvents();
    }

    // 事件委托：下拉容器上只绑定一次监听，替代给每条选项绑定事件
    function bindUserDropdownEvents() {
        if (userDropdownEventsBound) return;
        const dropdown = document.getElementById("userDropdown");
        if (!dropdown) return;
        userDropdownEventsBound = true;

        // 从事件目标定位到选项 div（选项是下拉容器的直接子元素）
        function getItem(e) {
            const t = e.target;
            return (t && t.tagName === "DIV" && t.parentNode === dropdown) ? t : null;
        }
        function pickItem(item) {
            const name = item.getAttribute("data-name");
            document.getElementById("user").value = name;
            dropdown.style.display = "none";
            loadConfigByName(name);
        }

        // 移动端触摸事件处理
        let touchStartTime = 0;
        let touchStartY = 0;
        let isScrolling = false;

        dropdown.addEventListener('touchstart', function(e) {
            touchStartTime = Date.now();
            touchStartY = e.touches[0].clientY;
            isScrolling = false;
        }, {passive: true});

        dropdown.addEventListener('touchmove', function(e) {
            if (Math.abs(e.touches[0].clientY - touchStartY) > 5) {
                isScrolling = true;
            }
        }, {passive: true});

        dropdown.addEventListener('touchend', function(e) {
            const touchDuration = Date.now() - touchStartTime;
            const item = getItem(e);
            if (item && !isScrolling && touchDuration < 300) {
                pickItem(item);
            }
        }, {passive: true});

        // 桌面端点击事件
        dropdown.addEventListener('mousedown', function(e) {
            const item = getItem(e);
            if (item && !('ontouchstart' in window)) {
                pickItem(item);
            }
        });

        // 滚动到底部时懒加载下一页
        dropdown.addEventListener('scroll', function() {
            if (dropdown.scrollTop + dropdown.clientHeight >= dropdown.scrollHeight - 30) {
                renderUserDropdownItems(false);
            }
        }, {passive: true});
    }

    // 按当前输入渲染匹配项（reset=true 重新渲染第一页，false 追加下一页）
    function renderUserDropdownItems(reset) {
        const dropdown = document.getElementById("userDropdown");
        if (reset) {
            dropdown.innerHTML = "";
            userDropdownRenderedCount = 0;
        }
        const inputVal = document.getElementById("user").value.toLowerCase();
        const matches = inputVal
            ? userNamesCache.filter(name => name.toLowerCase().includes(inputVal))
            : userNamesCache;
        const start = userDropdownRenderedCount;
        const end = Math.min(matches.length, start + USER_DROPDOWN_PAGE_SIZE);

        const fragment = document.createDocumentFragment();
        for (let i = start; i < end; i++) {
            const div = document.createElement("div");
            div.innerText = matches[i];
            div.setAttribute("data-name", matches[i]);
            fragment.appendChild(div);
        }
        dropdown.appendChild(fragment);
        userDropdownRenderedCount = end;
    }

    // 根据客户名称加载对应的配置单
    function loadConfigByName(name) {
        const list = getSavedList();
        // 从后往前找最新的同名配置（配置按保存顺序追加）
        let config = null;
        for (let i = list.length - 1; i >= 0; i--) {
            if (list[i].name === name) { config = list[i]; break; }
        }
        
        if(config) {
            document.getElementById("user").value = config.name;
            ["cpu","ram","board","cooler","vga","ssd","hdd","case","fan","power","other"].forEach(k=>{
                document.getElementById(k).value = config[k] || "";
                document.getElementById(k+"-p").value = config[k+"p"] || "";
            });
            // 恢复风扇数量与单价（旧配置单没有该字段时保持当前值）
            if(config.fanQty!==undefined && config.fanQty!==null){
                fanQty=config.fanQty;
                document.getElementById('fan-qty-num').textContent=fanQty;
            }
            if(config.fanUnitPrice){ fanUnitPrice=config.fanUnitPrice; }
            // 加载备注（兼容旧格式和新格式）
            if (config.remark1) {
                document.getElementById("remark1").value = config.remark1;
            }
            if (config.remark2) {
                document.getElementById("remark2").value = config.remark2;
            } else if (config.remark) {
                const parts = config.remark.split('\n');
                if (parts[0]) document.getElementById("remark1").value = parts[0];
                if (parts[1]) document.getElementById("remark2").value = parts[1];
            }
            migrateRemarkDefaults();
            // 加载服务项目勾选状态
            if (config.services) {
                loadServices(config.services);
            }
            remarkProfitManual = null;
            calc();
            saveNow();
            
            // 如果加载了机箱，显示对应的图片
            if(config.case) {
                showCaseImage(config.case);
            }

            // 如果加载了散热器，显示对应的图片
            if(config.cooler) {
                showCoolerImage(config.cooler);
            }

            // 如果加载了显卡，显示对应的图片
            if(config.vga) {
                showVgaImage(config.vga);
            }

            alert(`成功加载【${name}】的配置单`);
        } else {
            alert(`未找到【${name}】的配置单`);
        }
    }

    // 显示客户名称下拉列表
    function showUserDropdown() {
        const dropdown = document.getElementById("userDropdown");
        // 先按当前输入懒渲染第一页匹配项，有选项才显示
        renderUserDropdownItems(true);
        if (dropdown.children.length > 0) {
            dropdown.style.display = "block";
            dropdown.style.zIndex = 999999;
            // 设置.user的z-index，确保下拉列表可以覆盖其他元素
            const userContainer = document.querySelector('.user');
            if (userContainer) {
                userContainer.style.zIndex = 1000;
            }
        }
    }

    // 过滤客户名称下拉列表
    function filterUserDropdown() {
        const inputVal = document.getElementById("user").value.toLowerCase();
        const dropdown = document.getElementById("userDropdown");

        // 手机模式下若因 onclick 延迟/未触发导致下拉列表未显示，输入时自动弹出
        if (inputVal && userNamesCache.length > 0 && dropdown.style.display !== "block") {
            dropdown.style.display = "block";
            dropdown.style.zIndex = 999999;
            const userContainer = document.querySelector('.user');
            if (userContainer) {
                userContainer.style.zIndex = 1000;
            }
        }

        // 直接从缓存渲染前 30 条匹配项（替代遍历全部 DOM 节点）
        renderUserDropdownItems(true);
    }

    // 隐藏客户名称下拉列表
    function hideUserDropdown() {
        const isMobile = document.body.classList.contains('mobile-mode');
        setTimeout(() => {
            document.getElementById("userDropdown").style.display = "none";
            // 恢复.user的z-index
            const userContainer = document.querySelector('.user');
            if (userContainer) {
                userContainer.style.zIndex = '';
            }
        }, isMobile ? 400 : 150);
    }

    // 清空客户名称输入框的功能（仅清空客户名称，不清空当前配置单）
    function clearUserInput() {
        document.getElementById("user").value = "";
    }

    // ========== 手机操作模式 ==========
    // 激活幽灵点击屏蔽层（350ms），防止手机触摸下拉项后合成的点击穿透到下方按钮
    function activateMobileClickShield() {
        const shield = document.getElementById('mobileClickShield');
        if (!shield) return;
        shield.classList.add('active');
        setTimeout(function(){ shield.classList.remove('active'); }, 380);
    }
    // 全局监听：手机模式下，任何下拉选项（.dropdown div / .user-dropdown div）上的touchend，激活屏蔽层
    (function installMobileDropdownShield(){
        document.addEventListener('touchend', function(e){
            if (!document.body.classList.contains('mobile-mode')) return;
            const t = e.target;
            if (!t) return;
            const inDrop = t.closest && (t.closest('.dropdown div') || t.closest('.user-dropdown div'));
            if (inDrop) {
                activateMobileClickShield();
            }
        }, {passive: true});
    })();
    // 手机模式：给配件名称标签插入/移除铅笔图标（真实元素，截图克隆时整体移除）
    function syncLabelEditIcons(isMobile){
        if(isMobile === undefined) isMobile = document.body.classList.contains('mobile-mode');
        if(isMobile){
            document.querySelectorAll('.item:not(.has-service) > .item-label').forEach(function(label){
                if(label.querySelector('.label-edit-icon')) return;
                var s = document.createElement('span');
                s.className = 'label-edit-icon';
                s.textContent = '✎';
                label.appendChild(s);
            });
        } else {
            document.querySelectorAll('.label-edit-icon').forEach(function(el){ el.remove(); });
        }
    }
    // 一键切换手机模式 / 切换回原模式
    function toggleMobileMode() {
        const body = document.body;
        body.classList.toggle('mobile-mode');
        const isMobile = body.classList.contains('mobile-mode');
        syncLabelEditIcons(isMobile);
        // 清除密码弹窗可能遗留的内联 overflow:hidden，否则页面会被锁死无法滑动
        if (body.style.overflow === 'hidden') { body.style.overflow = ''; }
        const btn = document.getElementById('mobileToggleBtn');
        if (btn) {
            btn.innerHTML = isMobile ? '💻' : '📱';
            btn.title = isMobile ? '退出手机模式' : '切换到手机模式';
        }
        // 手机模式下价格输入框唤起数字小键盘，便于手指修改价格数字
        document.querySelectorAll('input.price').forEach(function(inp){
            if(isMobile){ inp.setAttribute('inputmode','decimal'); }
            else { inp.removeAttribute('inputmode'); }
        });
        // 切换后重新计算总价，确保主机总价显示同步
        try { calc(); } catch(e) {}
        if (!isMobile) { try { closePriceQuick(); } catch(e) {} }
    }

    // 手机模式：点击价格栏弹出快捷改价条（默认全选数字，便于一次删除或修改）
    var _pqTarget = null;
    function openPriceQuick(inp){
        try { closeNameQuick(); } catch(e) {}
        _pqTarget = inp;
        var bar = document.getElementById('priceQuickBar');
        var qi = document.getElementById('priceQuickInput');
        var title = document.getElementById('priceQuickTitle');
        var row = inp.closest('.item');
        var label = row ? row.querySelector('.item-label') : null;
        var name = label ? label.textContent.replace(/[✎\s\u00a0]+/g, '') : '';
        title.textContent = name ? ('修改「' + name + '」价格') : '修改价格';
        qi.value = inp.value || '';
        bar.style.display = 'block';
        var selectAll = function(){
            try { qi.focus(); qi.setSelectionRange(0, qi.value.length); } catch(e) {}
        };
        selectAll();
        setTimeout(selectAll, 100);
    }
    function syncPriceQuick(){
        if(!_pqTarget) return;
        var qi = document.getElementById('priceQuickInput');
        _pqTarget.value = qi.value;
        try {
            if (typeof _pqTarget.oninput === 'function') { _pqTarget.oninput(); } else { calc(); }
        } catch(e) {}
    }
    function clearPriceQuick(){
        var qi = document.getElementById('priceQuickInput');
        qi.value = '';
        syncPriceQuick();
        try { qi.focus(); } catch(e) {}
    }
    function closePriceQuick(){
        var bar = document.getElementById('priceQuickBar');
        if(bar) bar.style.display = 'none';
        var qi = document.getElementById('priceQuickInput');
        if(qi) { try { qi.blur(); } catch(e) {} }
        _pqTarget = null;
    }

    // 手机模式：配件名称快捷编辑条（点击左侧配件名打开，误触×清空后可重新输入名称）
    var _nqTarget = null;
    function openNameQuick(inp){
        if(!inp) return;
        try { closePriceQuick(); } catch(e) {}
        _nqTarget = inp;
        var bar = document.getElementById('nameQuickBar');
        var qi = document.getElementById('nameQuickInput');
        var title = document.getElementById('nameQuickTitle');
        var key = inp.id || '';
        var row = inp.closest('.item');
        var label = row ? row.querySelector('.item-label') : null;
        var name = label ? label.textContent.replace(/[✎\s\u00a0]+/g, '') : '';
        title.textContent = name ? ('修改「' + name + '」配件名称') : '输入配件名称';
        var drop = document.getElementById(key + '-drop');
        if(drop) drop.style.display = 'none';
        qi.value = inp.value || '';
        bar.style.display = 'block';
        var selectAll = function(){
            try { qi.focus(); qi.setSelectionRange(0, qi.value.length); } catch(e) {}
        };
        selectAll();
        setTimeout(selectAll, 100);
    }
    function syncNameQuick(){
        if(!_nqTarget) return;
        var qi = document.getElementById('nameQuickInput');
        if(qi) _nqTarget.value = qi.value;
    }
    function clearNameQuick(){
        var qi = document.getElementById('nameQuickInput');
        qi.value = '';
        syncNameQuick();
        try { qi.focus(); } catch(e) {}
    }
    function closeNameQuick(){
        var bar = document.getElementById('nameQuickBar');
        if(bar) bar.style.display = 'none';
        if(_nqTarget){
            var inp = _nqTarget;
            var key = inp.id;
            var val = inp.value || '';
            var hit = null;
            try {
                var list = (typeof data !== 'undefined' && data[key]) ? data[key] : [];
                for (var i = 0; i < list.length; i++) { if (list[i].n === val) { hit = list[i]; break; } }
            } catch(e) {}
            if(hit){ inp.classList.add('selected'); } else { inp.classList.remove('selected'); }
            // 名称能精确匹配到型号时才同步对应图片，自定义文字保持原图片不动
            if(hit && key === 'case') showCaseImage(hit.n);
            if(hit && key === 'cooler') showCoolerImage(hit.n);
            if(hit && key === 'vga') showVgaImage(hit.n);
            try { calc(); } catch(e) {}
            try { saveNow(); } catch(e) {}
        }
        var qi = document.getElementById('nameQuickInput');
        if(qi) { try { qi.blur(); } catch(e) {} }
        _nqTarget = null;
    }
    (function(){
        // 点击左侧配件名 → 打开改名条（仅手机模式）
        document.addEventListener('click', function(e){
            if(!document.body.classList.contains('mobile-mode')) return;
            var t = e.target;
            if(!t || !t.closest) return;
            var label = t.closest('.item-label');
            if(!label || label.closest('.user')) return;
            var row = label.closest('.item');
            if(!row || row.classList.contains('has-service')) return;
            var inp = row.querySelector('input.combo');
            if(!inp) return;
            e.preventDefault();
            openNameQuick(inp);
        }, true);
        // 点击改名条以外的区域时收起
        document.addEventListener('touchstart', function(e){
            var bar = document.getElementById('nameQuickBar');
            if(!bar || bar.style.display === 'none') return;
            if(bar.contains(e.target)) return;
            closeNameQuick();
        }, {passive:true});
        document.addEventListener('mousedown', function(e){
            var bar = document.getElementById('nameQuickBar');
            if(!bar || bar.style.display === 'none') return;
            if(bar.contains(e.target)) return;
            closeNameQuick();
        });
        // 手机键盘弹出时把改名条顶到键盘上方
        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', function(){
                var bar = document.getElementById('nameQuickBar');
                if(!bar || bar.style.display === 'none') return;
                var hidden = Math.max(0, window.innerHeight - window.visualViewport.height - window.visualViewport.offsetTop);
                bar.style.bottom = (12 + hidden) + 'px';
            });
        }
    })();
    (function(){
        function intercept(e){
            if(!document.body.classList.contains('mobile-mode')) return;
            var t = e.target;
            if(!t || !t.closest) return;
            var inp = t.closest('input.price');
            if(!inp) return;
            e.preventDefault();
            e.stopPropagation();
            openPriceQuick(inp);
        }
        document.addEventListener('touchstart', intercept, {passive:false, capture:true});
        document.addEventListener('mousedown', intercept, true);
        // 点击快捷改价条以外的区域时收起
        document.addEventListener('touchstart', function(e){
            var bar = document.getElementById('priceQuickBar');
            if(!bar || bar.style.display === 'none') return;
            if(bar.contains(e.target)) return;
            closePriceQuick();
        }, {passive:true});
        document.addEventListener('mousedown', function(e){
            var bar = document.getElementById('priceQuickBar');
            if(!bar || bar.style.display === 'none') return;
            if(bar.contains(e.target)) return;
            closePriceQuick();
        });
    })();
    // 手机键盘弹出时把快捷改价条顶到键盘上方
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', function(){
            var bar = document.getElementById('priceQuickBar');
            if(!bar || bar.style.display === 'none') return;
            var hidden = Math.max(0, window.innerHeight - window.visualViewport.height - window.visualViewport.offsetTop);
            bar.style.bottom = (12 + hidden) + 'px';
        });
    }

    // 云同步模块按需加载：首屏不解析同步代码，仅在已配置云同步、保存配置或打开同步弹窗时加载 sync.js
    let syncModulePromise = null;
    function loadSyncModule() {
        if (syncModulePromise) return syncModulePromise;
        syncModulePromise = new Promise(function(resolve, reject) {
            var s = document.createElement('script');
            s.src = 'sync.js';
            s.async = true;
            s.onload = function(){ resolve(window.SyncModule); };
            s.onerror = function(){ syncModulePromise = null; reject(new Error('sync module load failed')); };
            document.head.appendChild(s);
        });
        return syncModulePromise;
    }
    window.SyncModule = (function(){
        var methods = ['open','close','backMain','showSend','showReceive','showSettings','saveSettings','renderSendScope','doSend','doFetch','doImport','start','setAuto','syncNow','notifyLocalChanged'];
        var stub = {};
        methods.forEach(function(name){
            stub[name] = function(){
                var args = arguments;
                if (name === 'notifyLocalChanged') {
                    try { if (!localStorage.getItem('syncConfig')) return; } catch(e) { return; }
                }
                loadSyncModule().then(function(real){
                    if (real && typeof real[name] === 'function') return real[name].apply(real, args);
                }).catch(function(){});
            };
        });
        return stub;
    })();
