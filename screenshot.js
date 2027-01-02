    let html2canvasPromise = null;
    // 按需加载 html2canvas：首屏不加载（约 198KB），点击截图时才加载；本地失败回退 CDN
    function ensureHtml2canvas() {
        if (typeof html2canvas !== 'undefined') return Promise.resolve(window.html2canvas);
        if (html2canvasPromise) return html2canvasPromise;
        html2canvasPromise = new Promise(function(resolve, reject) {
            function loadFromCdn() {
                var cdnScript = document.createElement('script');
                cdnScript.src = 'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js';
                cdnScript.async = true;
                cdnScript.onload = function() {
                    window.html2canvasLoaded = true;
                    resolve(window.html2canvas);
                };
                cdnScript.onerror = function() {
                    html2canvasPromise = null;
                    reject(new Error('html2canvas load failed'));
                };
                document.head.appendChild(cdnScript);
            }
            var script = document.createElement('script');
            script.src = 'html2canvas.min.js';
            script.async = true;
            script.onload = function() {
                window.html2canvasLoaded = true;
                resolve(window.html2canvas);
            };
            script.onerror = loadFromCdn;
            document.head.appendChild(script);
        });
        return html2canvasPromise;
    }

    async function saveScreenshot() {
        const btn = document.querySelector('.btn-screenshot');
        const originalText = btn ? btn.innerText : '';
        // html2canvas 按需加载（首屏不加载，减少关键路径资源与主线程占用）
        if (typeof html2canvas === 'undefined') {
            if (btn) { btn.innerText = '正在准备...'; btn.disabled = true; }
            try {
                await ensureHtml2canvas();
            } catch (e) {
                if (btn) { btn.innerText = originalText; btn.disabled = false; }
                alert('截图功能暂时不可用，请刷新页面重试。如果问题持续，请检查网络连接。');
                return;
            }
        }

        // 显示提示信息
        btn.innerText = '正在生成...';
        btn.disabled = true;

        try {
            // 获取要截图的容器
            const container = document.querySelector('.container');

            // 按钮容器隐藏与容器布局调整全部在 onclone 的克隆文档中完成，
            // 不再改动线上 DOM，避免触发整页强制重排导致手机端点击后先卡一下

            // 渲染入口：双rAF确保"正在生成..."按钮状态先绘制一帧，再开始阻塞式渲染；
            // setTimeout兜底后台标签页rAF停摆的场景（两者只执行一次）
            let renderStarted = false;
            const startRender = function() {
                if (renderStarted) return;
                renderStarted = true;
                html2canvas(container, {
                backgroundColor: '#f5f5f7',
                scale: 1.5, // 降为1.5倍，画布面积减44%，渲染提速明显，肉眼差别极小
                useCORS: true, // 允许跨域图片
                logging: false, // 关闭日志
                allowTaint: false, // 禁止污染canvas，否则toBlob导出会报Tainted canvases错误
                foreignObjectRendering: false, // 使用html2canvas原生渲染方式，避免偏移
                removeContainer: true, // 自动移除临时容器
                imageTimeout: 5000, // 图片加载超时时间缩短到5秒，避免网络慢时白等
                windowWidth: 1200, // 强制以桌面宽度渲染，确保手机端截图也是电脑模式布局（宽屏才显示右侧帧数栏）
                // 移除手动设置的宽高和坐标，让html2canvas自动计算
                onclone: function(clonedDoc) {
                    // 在克隆的文档中调整样式
                    // 移除手机模式，确保截图按电脑模式效果生成
                    clonedDoc.body.classList.remove('mobile-mode');
                    // 移除手机模式下的配件名铅笔编辑图标，避免出现在配置单图片里
                    clonedDoc.querySelectorAll('.label-edit-icon').forEach(function(el){ el.remove(); });
                    // 移除右上角同步状态指示灯，任何截图（含手机模式）都不输出
                    clonedDoc.querySelectorAll('#autoSyncState, .auto-sync-state').forEach(function(el){ el.remove(); });
                    // 强制桌面左右排布，保证截图里帧数栏在配置单右侧
                    clonedDoc.body.classList.add('shot-desktop');
                    // 强制 fps-panel 高度 = container-main(配置单卡片)高度，截图底边精确对齐
                    const cm = clonedDoc.querySelector('.container-main');
                    const fp = clonedDoc.querySelector('.fps-panel');
                    if (cm && fp) fp.style.maxHeight = cm.scrollHeight + 'px';
                    const clonedContainer = clonedDoc.querySelector('.container');
                    const clonedRemark = clonedDoc.querySelector('.remark-input');
                    
                    // emoji灰度结果缓存：相同emoji只处理一次
                    const emojiCache = {};
                    // 将图标转换为灰色（修复截图时filter不生效的问题）
                    const iconGraySpans = clonedDoc.querySelectorAll('.icon-gray');
                    iconGraySpans.forEach(function(span) {
                        // SVG图标：补齐宽高后序列化为data URL图片（无固有尺寸会导致html2canvas渲染空白）
                        const svgIcon = span.querySelector('svg');
                        if (svgIcon) {
                            const svgClone = svgIcon.cloneNode(true);
                            svgClone.setAttribute('width', '22');
                            svgClone.setAttribute('height', '22');
                            const svgStr = new XMLSerializer().serializeToString(svgClone);
                            const svgUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgStr);
                            span.innerHTML = `<img src="${svgUrl}" width="22" height="22" style="width:22px;height:22px;vertical-align:middle;margin-right:4px;" />`;
                        }
                        // 使用canvas+CSS filter快速生成灰度emoji（比像素遍历快数倍）
                        const emoji = span.textContent || span.innerText;
                        if (emoji && emoji.length > 0) {
                            let grayEmojiUrl = emojiCache[emoji];
                            if (!grayEmojiUrl) {
                                const canvas = clonedDoc.createElement('canvas');
                                const ctx = canvas.getContext('2d');
                                canvas.width = 48;
                                canvas.height = 48;
                                ctx.font = '36px serif';
                                ctx.textAlign = 'center';
                                ctx.textBaseline = 'middle';
                                ctx.filter = 'grayscale(1)'; // CSS filter方式，比手动像素遍历快很多
                                ctx.fillText(emoji, canvas.width / 2, canvas.height / 2);
                                grayEmojiUrl = canvas.toDataURL('image/png');
                                emojiCache[emoji] = grayEmojiUrl;
                            }
                            span.innerHTML = `<img src="${grayEmojiUrl}" style="width:22px;height:22px;vertical-align:middle;margin-right:4px;" />`;
                        }
                        
                        // 移除所有filter样式，避免干扰canvas生成的灰度图片
                        span.style.filter = 'none';
                        span.style.webkitFilter = 'none';
                        span.style.MozFilter = 'none';
                        span.style.msFilter = 'none';
                        span.style.OFilter = 'none';
                        span.style.fontSize = '22px';
                        span.style.padding = '0';
                        span.style.borderRadius = '0';
                        span.style.opacity = '1';
                    });
                    
                    // 确保容器宽度和高度正确（修复手机端截不全的问题）
                    if (clonedContainer) {
                        clonedContainer.style.width = '100%';
                        clonedContainer.style.maxWidth = '760px';
                        clonedContainer.style.minWidth = '320px';
                        clonedContainer.style.display = 'block';
                        clonedContainer.style.margin = '0 auto';
                        clonedContainer.style.height = 'auto';
                        clonedContainer.style.minHeight = 'auto';
                        clonedContainer.style.overflow = 'visible';
                        clonedContainer.style.position = 'static';
                    }

                    // 手机模式与电脑模式统一：截图时压缩右栏与标题宽度（内联 !important，避免被手机模式样式/媒体查询覆盖）
                    if (clonedContainer) {
                        clonedContainer.style.setProperty('width', '946px', 'important');
                        clonedContainer.style.setProperty('min-width', '946px', 'important');
                        clonedContainer.style.setProperty('max-width', '946px', 'important');
                        clonedContainer.style.setProperty('display', 'flex', 'important');
                        clonedContainer.style.setProperty('flex-wrap', 'wrap', 'important');
                    }
                    const clonedFpsPanel = clonedDoc.querySelector('.fps-panel');
                    if (clonedFpsPanel) {
                        clonedFpsPanel.style.setProperty('flex', '0 0 170px', 'important');
                        clonedFpsPanel.style.setProperty('width', '170px', 'important');
                        clonedFpsPanel.style.setProperty('min-width', '170px', 'important');
                        clonedFpsPanel.style.setProperty('padding', '6px', 'important');
                        clonedFpsPanel.style.setProperty('position', 'static', 'important');
                        clonedFpsPanel.style.setProperty('margin-top', '0', 'important');
                    }

                    // 确保备注栏样式正确
                    if (clonedRemark) {
                        clonedRemark.style.whiteSpace = 'pre-wrap';
                        clonedRemark.style.wordWrap = 'break-word';
                        clonedRemark.style.overflow = 'hidden';
                        clonedRemark.style.height = 'auto';
                        clonedRemark.style.minHeight = '36px';
                        clonedRemark.style.maxHeight = '150px';
                        clonedRemark.style.maxWidth = '100%';
                        clonedRemark.style.width = '100%';
                        clonedRemark.style.display = 'block';
                        clonedRemark.style.resize = 'none';
                        clonedRemark.style.lineHeight = '18px';
                        clonedRemark.style.padding = '4px 8px';
                        clonedRemark.style.boxSizing = 'border-box';
                        // 确保备注栏高度能够显示所有内容（不产生空白行）
                        const remarkText = clonedRemark.value || clonedRemark.innerText || '';
                        // 创建临时元素计算实际高度（使用克隆文档，避免影响原始文档）
                        const tempDiv = clonedDoc.createElement('div');
                        tempDiv.style.position = 'absolute';
                        tempDiv.style.visibility = 'hidden';
                        tempDiv.style.whiteSpace = 'pre-wrap';
                        tempDiv.style.wordWrap = 'break-word';
                        tempDiv.style.lineHeight = '18px';
                        tempDiv.style.padding = '4px 8px';
                        tempDiv.style.fontSize = '12px';
                        tempDiv.style.width = clonedRemark.offsetWidth + 'px';
                        tempDiv.textContent = remarkText;
                        clonedDoc.body.appendChild(tempDiv);
                        const actualHeight = Math.max(tempDiv.offsetHeight, 36);
                        clonedDoc.body.removeChild(tempDiv);
                        clonedRemark.style.height = actualHeight + 'px';
                    }
                    
                    // 直接为所有输入框设置正确的背景色（彻底修复截图显示错误）
                    const comboInputs = clonedDoc.querySelectorAll('input.combo');
                    comboInputs.forEach(function(input) {
                        input.style.backgroundColor = '#fff';
                        input.style.background = '#fff';
                    });
                    
                    const priceInputs = clonedDoc.querySelectorAll('input.price');
                    priceInputs.forEach(function(input) {
                        input.style.backgroundColor = '#fff';
                        input.style.background = '#fff';
                    });
                    
                    // 移除所有动画效果和边框，修复布局问题
                    const style = clonedDoc.createElement('style');
                    style.textContent = `
                        * {
                            animation: none !important;
                            transition: none !important;
                            float: none !important;
                        }
                        html, body {
                            width: 100% !important;
                            max-width: 100% !important;
                            min-width: 320px !important;
                            height: auto !important;
                            min-height: 100% !important;
                            display: block !important;
                            overflow: visible !important;
                        }
                        .container {
                            width: 100% !important;
                            max-width: 760px !important;
                            min-width: 320px !important;
                            display: block !important;
                            margin: 0 auto !important;
                            box-shadow: 0 4px 6px rgba(37,99,235,0.08), 0 8px 25px rgba(37,99,235,0.15) !important;
                            border: none !important;
                            border-radius: 10px !important;
                            overflow: visible !important;
                        }
                        .item {
                            display: flex !important;
                            flex-direction: row !important;
                            align-items: center !important;
                            width: 100% !important;
                            max-width: 100% !important;
                            height: auto !important;
                            min-height: auto !important;
                            margin-bottom: 8px !important;
                            padding: 4px !important;
                            background: #fff !important;
                            border-radius: 6px !important;
                            border: 1px solid rgba(37,99,235,0.5) !important;
                            box-shadow: 0 1px 3px rgba(0,0,0,0.04), 0 1px 2px rgba(37,99,235,0.06) !important;
                            overflow: visible !important;
                        }
                        .user {
                            display: flex !important;
                            align-items: center !important;
                            gap: 8px !important;
                            margin-bottom: 8px !important;
                            padding: 4px !important;
                            background: #fff !important;
                            border-radius: 6px !important;
                            border: 1px solid rgba(37,99,235,0.5) !important;
                            box-shadow: 0 1px 3px rgba(0,0,0,0.04), 0 1px 2px rgba(37,99,235,0.06) !important;
                            overflow: visible !important;
                        }
                        .item-label {
                            width: 80px !important;
                            flex-shrink: 0 !important;
                            font-weight: bold !important;
                            font-size: 20px !important;
                            text-align: right !important;
                            padding-right: 5px !important;
                            line-height: 28px !important;
                            display: flex !important;
                            align-items: center !important;
                            justify-content: flex-end !important;
                        }
                        .icon-gray {
                            display: inline-block !important;
                            margin-right: 4px !important;
                            line-height: 1 !important;
                            font-size: 22px !important;
                            filter: grayscale(100%) saturate(0%) brightness(0.5) contrast(1.2) !important;
                            -webkit-filter: grayscale(100%) saturate(0%) brightness(0.5) contrast(1.2) !important;
                            -moz-filter: grayscale(100%) saturate(0%) brightness(0.5) !important;
                            -ms-filter: grayscale(100%) saturate(0%) brightness(0.5) !important;
                            -o-filter: grayscale(100%) saturate(0%) brightness(0.5) !important;
                        }
                        .item-input {
                            flex: 1 !important;
                            position: relative !important;
                            min-width: 0 !important;
                        }
                        .item-price {
                            width: 80px !important;
                            flex-shrink: 0 !important;
                            position: relative !important;
                        }
                        .total {
                            box-shadow: 0 4px 12px rgba(37,99,235,0.15), 0 2px 6px rgba(0,0,0,0.06) !important;
                            border: 3px solid #2563EB !important;
                        }
                        .total::before {
                            display: none !important;
                        }
                        .dropdown {
                            display: none !important;
                        }
                        .clear-btn {
                            display: none !important;
                        }
                        .user-clear-btn {
                            display: none !important;
                        }
                        .dropdown-delete {
                            display: none !important;
                        }
                        .btn-screenshot {
                            display: none !important;
                        }
                        .invoice-btn-row,
                        .sync-footer-row,
                        .auto-sync-state {
                            display: none !important;
                        }
                        .title {
                            box-shadow: 0 2px 8px rgba(37,99,235,0.15), 0 1px 3px rgba(0,0,0,0.05) !important;
                            border: 2px solid #2563EB !important;
                            background: #fff !important;
                            color: #2563EB !important;
                        }
                        .datetime-display {
                            box-shadow: 0 1px 3px rgba(0,0,0,0.04), 0 1px 2px rgba(37,99,235,0.06) !important;
                            border: 1px solid rgba(37,99,235,0.5) !important;
                            background: #fff !important;
                            color: #333 !important;
                            height: 36px !important;
                            padding: 6px 12px !important;
                            display: flex !important;
                            align-items: center !important;
                            box-sizing: border-box !important;
                        }
                        /* 客户名称输入框 - 与时间栏高度一致 */
                        #user {
                            height: 36px !important;
                            padding: 6px 25px 6px 8px !important;
                            box-sizing: border-box !important;
                            font-size: 14px !important;
                            line-height: 1.4 !important;
                            font-weight: normal !important;
                            background: #fff !important;
                            color: #333 !important;
                            border: 1px solid rgba(37,99,235,0.4) !important;
                            border-radius: 4px !important;
                        }
                        input.combo {
                            width: 100% !important;
                            max-width: 100% !important;
                            box-sizing: border-box !important;
                            font-size: 14px !important;
                            font-family: "Microsoft YaHei", "微软雅黑", Arial, sans-serif !important;
                            font-weight: 600 !important;
                            line-height: 1.5 !important;
                            background-color: #fff !important;
                            background: #fff !important;
                            color: #333 !important;
                            border: 1px solid rgba(37,99,235,0.4) !important;
                            border-radius: 4px !important;
                            padding: 8px 25px 8px 8px !important;
                            box-shadow: inset 0 1px 3px rgba(0,0,0,0.03) !important;
                        }
                        input.price {
                            width: 100% !important;
                            max-width: 100% !important;
                            box-sizing: border-box !important;
                            font-size: 16px !important;
                            font-family: "Microsoft YaHei", "微软雅黑", Arial, sans-serif !important;
                            font-weight: normal !important;
                            line-height: 1.5 !important;
                            background-color: #fff !important;
                            background: #fff !important;
                            color: #333 !important;
                            border: 1px solid rgba(37,99,235,0.4) !important;
                            border-radius: 4px !important;
                            text-align: right !important;
                            padding: 8px 8px 8px 20px !important;
                            box-shadow: inset 0 1px 3px rgba(0,0,0,0.03) !important;
                        }
                        select {
                            width: 100% !important;
                            max-width: 100% !important;
                        }
                        textarea.remark-input {
                            width: 100% !important;
                            max-width: 100% !important;
                            min-height: 40px !important;
                            max-height: 120px !important;
                            height: auto !important;
                            white-space: pre-wrap !important;
                            word-break: break-all !important;
                            overflow: auto !important;
                            resize: vertical !important;
                            flex: none !important;
                            align-self: flex-start !important;
                            line-height: 20px !important;
                            padding: 6px 10px !important;
                            box-sizing: border-box !important;
                            font-family: "Microsoft YaHei", Arial !important;
                            font-size: 15px !important;
                        }
                        .item:has(.remark-input) {
                            display: flex !important;
                            flex-direction: row !important;
                            flex-wrap: wrap !important;
                            align-items: flex-start !important;
                            width: 100% !important;
                            overflow: visible !important;
                        }
                        .item:has(.remark-input) .item-label {
                            width: 80px !important;
                            flex-shrink: 0 !important;
                        }
                        .item:has(.remark-input) .remark-input {
                            flex: 1 !important;
                            min-width: 0 !important;
                            min-height: 40px !important;
                            max-height: 120px !important;
                            height: auto !important;
                            line-height: 20px !important;
                            white-space: pre-wrap !important;
                            word-wrap: break-word !important;
                            overflow: auto !important;
                            resize: vertical !important;
                            padding: 6px 10px !important;
                            box-sizing: border-box !important;
                        }
                        .item.has-service:has(.remark-input) {
                            flex-wrap: wrap !important;
                        }
                        .item.has-service:has(.remark-input) .remark-container {
                            flex: 1 !important;
                            width: calc(100% - 90px) !important;
                        }
                        .item.has-service:has(.remark-input) .remark-input {
                            width: 100% !important;
                        }
                        .item:has(.remark-input) .btn-screenshot {
                            width: 100px !important;
                            flex-shrink: 0 !important;
                            align-self: flex-start !important;
                        }
                        .btn-screenshot {
                            display: none !important;
                        }
                        .invoice-btn-row,
                        .sync-footer-row,
                        .auto-sync-state {
                            display: none !important;
                        }
                        /* 修复配件列表字体大小不一的问题 - 确保所有文字元素字体统一 */
                        .user input, .item input, .combo {
                            font-size: 16px !important;
                            font-family: "Microsoft YaHei", "微软雅黑", Arial, sans-serif !important;
                            font-weight: 600 !important;
                            line-height: 1.6 !important;
                            color: #333 !important;
                            background: #fff !important;
                        }
                        /* 价格输入框保持白色背景 */
                        input.price {
                            font-size: 16px !important;
                            font-family: "Microsoft YaHei", "微软雅黑", Arial, sans-serif !important;
                            font-weight: normal !important;
                            line-height: 1.6 !important;
                            color: #333 !important;
                            background: #fff !important;
                            background-color: #fff !important;
                        }
                        /* 客户名称输入框 */
                        #user {
                            color: #333 !important;
                            background: #fff !important;
                            font-size: 14px !important;
                            line-height: 1.4 !important;
                            font-weight: normal !important;
                            height: 36px !important;
                            padding: 6px 25px 6px 8px !important;
                            box-sizing: border-box !important;
                            border: 1px solid rgba(37,99,235,0.4) !important;
                            border-radius: 4px !important;
                        }
                        /* 确保时间显示栏与输入框高度一致 */
                        .datetime-display {
                            height: 36px !important;
                            padding: 6px 12px !important;
                            display: flex !important;
                            align-items: center !important;
                            box-sizing: border-box !important;
                        }
                        .user label, .item-label {
                            font-size: 20px !important;
                            font-family: "Microsoft YaHei", "微软雅黑", Arial, sans-serif !important;
                            font-weight: bold !important;
                            line-height: 1.5 !important;
                        }
                        /* 确保下拉列表中的文字也统一 */
                        .dropdown div {
                            font-size: 14px !important;
                            font-family: "Microsoft YaHei", "微软雅黑", Arial, sans-serif !important;
                        }
                        /* 覆盖selected状态的字体大小，确保所有输入框字体统一 */
                        input.combo.selected {
                            font-size: 16px !important;
                            font-weight: 600 !important;
                        }
                        /* 确保客户名称区域正确显示 */
                        .user {
                            display: flex !important;
                            flex-direction: row !important;
                            align-items: center !important;
                            gap: 8px !important;
                            margin-bottom: 8px !important;
                            padding: 4px !important;
                            background: #fff !important;
                            border: 1px solid rgba(37,99,235,0.5) !important;
                            border-radius: 6px !important;
                            box-shadow: 0 1px 3px rgba(0,0,0,0.04), 0 1px 2px rgba(37,99,235,0.06) !important;
                            width: 100% !important;
                        }
                        .user label {
                            width: 80px !important;
                            font-weight: bold !important;
                            font-size: 18px !important;
                            color: #2563EB !important;
                            text-align: center !important;
                            white-space: nowrap !important;
                        }
                        .user-input-container {
                            flex: 1 !important;
                            position: relative !important;
                            min-width: 0 !important;
                        }
                        /* 禁用所有hover和focus状态效果 */
                        input:focus, input:hover, select:focus, select:hover {
                            box-shadow: none !important;
                            outline: none !important;
                        }
                        /* 按钮栏整体隐藏（原来靠改动线上DOM实现，现移至克隆文档，避免整页重排） */
                        .all-btn-container {
                            display: none !important;
                        }
                        /* 移除移动端特有的样式，确保截图在手机端正确显示 */
                        @media screen and (max-width: 480px) {
                            html, body, .container {
                                width: 480px !important;
                                min-width: 480px !important;
                                max-width: 480px !important;
                                height: auto !important;
                                min-height: 100% !important;
                                overflow: visible !important;
                            }
                            .item-label {
                                width: 80px !important;
                                font-size: 20px !important;
                            }
                            .item-price {
                                width: 80px !important;
                            }
                            .user, .item {
                                height: auto !important;
                                min-height: auto !important;
                                overflow: visible !important;
                            }
                        }
                    `;
                    clonedDoc.head.appendChild(style);
                    applyShotTinyGradientFallback(clonedDoc);
                    applyShotYenStyle(clonedDoc);
                }
            }).then(canvas => {
                // 生成文件名（使用当前日期时间）
                const now = new Date();
                const year = now.getFullYear();
                const month = String(now.getMonth() + 1).padStart(2, '0');
                const day = String(now.getDate()).padStart(2, '0');
                const hours = String(now.getHours()).padStart(2, '0');
                const minutes = String(now.getMinutes()).padStart(2, '0');
                const seconds = String(now.getSeconds()).padStart(2, '0');
                const fileName = `配置单_${year}${month}${day}_${hours}${minutes}${seconds}.jpg`;

                // 性能优化：html2canvas scale:1.5 + container宽946px 输出宽度约1419px，
                // 仅当输出宽度与目标差距较大时才做二次缩放，避免大尺寸canvas重复绘制
                const srcW = (canvas && canvas.width > 0) ? canvas.width : 760;
                const srcH = (canvas && canvas.height > 0) ? canvas.height : 1200;
                const targetW = 1419; // 与scale:1.5下container宽946px的输出基本一致
                let outCanvas = canvas;
                if (Math.abs(srcW - targetW) > 80) {
                    const scaleRatio = targetW / srcW;
                    const scaledHeight = Math.max(1, Math.round(srcH * scaleRatio));
                    outCanvas = document.createElement('canvas');
                    outCanvas.width = targetW;
                    outCanvas.height = scaledHeight;
                    const rctx = outCanvas.getContext('2d', { willReadFrequently: true });
                    rctx.fillStyle = '#f5f5f7';
                    rctx.fillRect(0, 0, targetW, scaledHeight);
                    rctx.drawImage(canvas, 0, 0, srcW, srcH, 0, 0, targetW, scaledHeight);
                }

                // 转换为图片并下载
                outCanvas.toBlob(function(blob) {
                    // 恢复按钮状态
                    btn.innerText = originalText;
                    btn.disabled = false;

                    if (!blob) {
                        alert('图片生成失败，请重试');
                        return;
                    }

                    // 创建下载链接
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = fileName;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);

                    // 电脑端自动打开截图预览并复制；移动端下载后轻提示成功
                    if (document.body.classList.contains('mobile-mode')) {
                        showShotToast('截图已保存');
                        setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
                    } else {
                        showShotPreview(url);
                        copyShotAsync(outCanvas);
                        setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
                    }
                }, 'image/jpeg', 0.9); // JPEG质量0.9，编码更快、文件更小，肉眼几乎无差别
            }).catch(error => {
                console.error('保存截图失败:', error);
                btn.innerText = originalText;
                btn.disabled = false;
                alert('截图失败：' + (error && error.message ? error.message : String(error)) + '\n请刷新页面重试');
            });
            };
            requestAnimationFrame(function() { requestAnimationFrame(startRender); });
            setTimeout(startRender, 300);
        } catch (error) {
            console.error('截图失败:', error);
            btn.innerText = originalText;
            btn.disabled = false;
            alert('截图失败：' + error.message + '\n请刷新页面重试');
        }
    }

    // 匿名截图功能
    async function saveAnonymousScreenshot() {
        const btn = document.querySelector('.btn-anonymous');
        const originalText = btn ? btn.innerText : '';
        if (typeof html2canvas === 'undefined') {
            if (btn) { btn.innerText = '正在准备...'; btn.disabled = true; }
            try {
                await ensureHtml2canvas();
            } catch (e) {
                if (btn) { btn.innerText = originalText; btn.disabled = false; }
                alert('截图功能暂时不可用，请刷新页面重试。如果问题持续，请检查网络连接。');
                return;
            }
        }

        btn.innerText = '正在生成...';
        btn.disabled = true;

        try {
            const container = document.querySelector('.container');

            // 按钮容器隐藏与容器布局调整全部在 onclone 的克隆文档中完成，
            // 不再改动线上 DOM，避免触发整页强制重排导致手机端点击后先卡一下

            // 渲染入口：双rAF确保"正在生成..."按钮状态先绘制一帧，再开始阻塞式渲染；
            // setTimeout兜底后台标签页rAF停摆的场景（两者只执行一次）
            let renderStarted = false;
            const startRender = function() {
                if (renderStarted) return;
                renderStarted = true;
                html2canvas(container, {
                backgroundColor: '#f5f5f7',
                scale: 1.5,
                useCORS: true,
                logging: false,
                allowTaint: true,
                foreignObjectRendering: false,
                removeContainer: true,
                imageTimeout: 5000,
                windowWidth: 1200, // 强制以桌面宽度渲染，确保手机端截图也是电脑模式布局（宽屏才显示右侧帧数栏）
                onclone: function(clonedDoc) {
                    // 记录是否来自手机端（手机端截图游戏名字号稍大，避免缩到看不清）
                    const _wasMobile = clonedDoc.body.classList.contains('mobile-mode');
                    // 移除手机模式，确保截图按电脑模式效果生成
                    clonedDoc.body.classList.remove('mobile-mode');
                    // 移除手机模式下的配件名铅笔编辑图标，避免出现在配置单图片里
                    clonedDoc.querySelectorAll('.label-edit-icon').forEach(function(el){ el.remove(); });
                    // 移除右上角同步状态指示灯，任何截图（含手机模式）都不输出
                    clonedDoc.querySelectorAll('#autoSyncState, .auto-sync-state').forEach(function(el){ el.remove(); });
                    // 强制桌面左右排布，保证截图里帧数栏在配置单右侧
                    clonedDoc.body.classList.add('shot-desktop');
                    if (_wasMobile) clonedDoc.body.classList.add('shot-mobile');
                    // 强制 fps-panel 高度 = container-main(配置单卡片)高度，截图底边精确对齐
                    const cm = clonedDoc.querySelector('.container-main');
                    const fp = clonedDoc.querySelector('.fps-panel');
                    if (cm && fp) fp.style.maxHeight = cm.scrollHeight + 'px';
                    const clonedContainer = clonedDoc.querySelector('.container');
                    const clonedRemark = clonedDoc.querySelector('.remark-input');
                    
                    // emoji灰度结果缓存：相同emoji只处理一次
                    const emojiCache = {};
                    // 将图标转换为灰色
                    const iconGraySpans = clonedDoc.querySelectorAll('.icon-gray');
                    iconGraySpans.forEach(function(span) {
                        // SVG图标：补齐宽高后序列化为data URL图片（无固有尺寸会导致html2canvas渲染空白）
                        const svgIcon = span.querySelector('svg');
                        if (svgIcon) {
                            const svgClone = svgIcon.cloneNode(true);
                            svgClone.setAttribute('width', '22');
                            svgClone.setAttribute('height', '22');
                            const svgStr = new XMLSerializer().serializeToString(svgClone);
                            const svgUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgStr);
                            span.innerHTML = `<img src="${svgUrl}" width="22" height="22" style="width:22px;height:22px;vertical-align:middle;margin-right:4px;" />`;
                        }
                        const emoji = span.textContent || span.innerText;
                        if (emoji && emoji.length > 0) {
                            let grayEmojiUrl = emojiCache[emoji];
                            if (!grayEmojiUrl) {
                                const canvas = clonedDoc.createElement('canvas');
                                const ctx = canvas.getContext('2d');
                                canvas.width = 48;
                                canvas.height = 48;
                                ctx.font = '36px serif';
                                ctx.textAlign = 'center';
                                ctx.textBaseline = 'middle';
                                ctx.filter = 'grayscale(1)'; // CSS filter方式，比手动像素遍历快很多
                                ctx.fillText(emoji, canvas.width / 2, canvas.height / 2);
                                grayEmojiUrl = canvas.toDataURL('image/png');
                                emojiCache[emoji] = grayEmojiUrl;
                            }
                            span.innerHTML = `<img src="${grayEmojiUrl}" style="width:22px;height:22px;vertical-align:middle;margin-right:4px;" />`;
                        }
                        
                        span.style.filter = 'none';
                        span.style.webkitFilter = 'none';
                        span.style.MozFilter = 'none';
                        span.style.msFilter = 'none';
                        span.style.OFilter = 'none';
                        span.style.fontSize = '22px';
                        span.style.padding = '0';
                        span.style.borderRadius = '0';
                        span.style.opacity = '1';
                    });
                    
                    // 匿名化处理：隐藏标题中的58508218（仅替换文本节点，保留 .subtitle 等子元素结构）
                    const title = clonedDoc.querySelector('.title');
                    if (title) {
                        title.childNodes.forEach(function(node) {
                            if (node.nodeType === Node.TEXT_NODE) {
                                node.textContent = node.textContent.replace(/58508218/g, '');
                            }
                        });
                    }
                    
                    // 匿名化处理：配件价格替换为???
                    const priceInputs = clonedDoc.querySelectorAll('input.price');
                    priceInputs.forEach(function(input) {
                        input.value = '???';
                    });
                    
                    // 匿名化处理：总价仅显示第一位数字，其余替换为X（原价与砍一刀优惠价均打码）
                    function maskPrice(el){
                        if(!el) return;
                        const originalText = el.textContent;
                        const match = originalText.match(/(\d+)(\s*元)/);
                        if (match) {
                            const digits = match[1];
                            const suffix = match[2];
                            if (digits.length > 0) {
                                const firstDigit = digits[0];
                                const maskedDigits = firstDigit + 'X'.repeat(digits.length - 1);
                                el.textContent = maskedDigits + suffix;
                            }
                        }
                    }
                    maskPrice(clonedDoc.querySelector('#final'));
                    maskPrice(clonedDoc.querySelector('#finalDiscount'));
                    
                    // 匿名化处理：配件总价隐藏
                    const totalPrice = clonedDoc.querySelector('#total');
                    if (totalPrice) {
                        totalPrice.textContent = '???.??';
                    }

                    // 匿名化处理：成本合计隐藏
                    const costTotal = clonedDoc.querySelector('#costTotal');
                    if (costTotal) {
                        costTotal.textContent = '???';
                    }
                    
                    if (clonedContainer) {
                        clonedContainer.style.width = '100%';
                        clonedContainer.style.maxWidth = '760px';
                        clonedContainer.style.minWidth = '320px';
                        clonedContainer.style.display = 'block';
                        clonedContainer.style.margin = '0 auto';
                        clonedContainer.style.height = 'auto';
                        clonedContainer.style.minHeight = 'auto';
                        clonedContainer.style.overflow = 'visible';
                        clonedContainer.style.position = 'static';
                    }

                    // 手机模式与电脑模式统一：截图时压缩右栏与标题宽度（内联 !important，避免被手机模式样式/媒体查询覆盖）
                    if (clonedContainer) {
                        clonedContainer.style.setProperty('width', '946px', 'important');
                        clonedContainer.style.setProperty('min-width', '946px', 'important');
                        clonedContainer.style.setProperty('max-width', '946px', 'important');
                        clonedContainer.style.setProperty('display', 'flex', 'important');
                        clonedContainer.style.setProperty('flex-wrap', 'wrap', 'important');
                    }
                    const clonedFpsPanel = clonedDoc.querySelector('.fps-panel');
                    if (clonedFpsPanel) {
                        clonedFpsPanel.style.setProperty('flex', '0 0 170px', 'important');
                        clonedFpsPanel.style.setProperty('width', '170px', 'important');
                        clonedFpsPanel.style.setProperty('min-width', '170px', 'important');
                        clonedFpsPanel.style.setProperty('padding', '6px', 'important');
                        clonedFpsPanel.style.setProperty('position', 'static', 'important');
                        clonedFpsPanel.style.setProperty('margin-top', '0', 'important');
                    }

                    if (clonedRemark) {
                        clonedRemark.style.whiteSpace = 'pre-wrap';
                        clonedRemark.style.wordWrap = 'break-word';
                        clonedRemark.style.overflow = 'hidden';
                        clonedRemark.style.height = 'auto';
                        clonedRemark.style.minHeight = '36px';
                        clonedRemark.style.maxHeight = '150px';
                        clonedRemark.style.maxWidth = '100%';
                        clonedRemark.style.width = '100%';
                        clonedRemark.style.display = 'block';
                        clonedRemark.style.resize = 'none';
                        clonedRemark.style.lineHeight = '18px';
                        clonedRemark.style.padding = '4px 8px';
                        clonedRemark.style.boxSizing = 'border-box';
                        const remarkText = clonedRemark.value || clonedRemark.innerText || '';
                        const tempDiv = clonedDoc.createElement('div');
                        tempDiv.style.position = 'absolute';
                        tempDiv.style.visibility = 'hidden';
                        tempDiv.style.whiteSpace = 'pre-wrap';
                        tempDiv.style.wordWrap = 'break-word';
                        tempDiv.style.lineHeight = '18px';
                        tempDiv.style.padding = '4px 8px';
                        tempDiv.style.fontSize = '12px';
                        tempDiv.style.width = clonedRemark.offsetWidth + 'px';
                        tempDiv.textContent = remarkText;
                        clonedDoc.body.appendChild(tempDiv);
                        const actualHeight = Math.max(tempDiv.offsetHeight, 36);
                        clonedDoc.body.removeChild(tempDiv);
                        clonedRemark.style.height = actualHeight + 'px';
                    }
                    
                    const comboInputs = clonedDoc.querySelectorAll('input.combo');
                    comboInputs.forEach(function(input) {
                        input.style.backgroundColor = '#fff';
                        input.style.background = '#fff';
                    });
                    
                    const priceInputs2 = clonedDoc.querySelectorAll('input.price');
                    priceInputs2.forEach(function(input) {
                        input.style.backgroundColor = '#fff';
                        input.style.background = '#fff';
                    });
                    
                    const style = clonedDoc.createElement('style');
                    style.textContent = `
                        * {
                            animation: none !important;
                            transition: none !important;
                            float: none !important;
                        }
                        html, body {
                            width: 100% !important;
                            max-width: 100% !important;
                            min-width: 320px !important;
                            height: auto !important;
                            min-height: 100% !important;
                            display: block !important;
                            overflow: visible !important;
                        }
                        .container {
                            width: 100% !important;
                            max-width: 760px !important;
                            min-width: 320px !important;
                            display: block !important;
                            margin: 0 auto !important;
                            box-shadow: 0 4px 6px rgba(37,99,235,0.08), 0 8px 25px rgba(37,99,235,0.15) !important;
                            border: none !important;
                            border-radius: 10px !important;
                            overflow: visible !important;
                        }
                        .item {
                            display: flex !important;
                            flex-direction: row !important;
                            align-items: center !important;
                            width: 100% !important;
                            max-width: 100% !important;
                            height: auto !important;
                            min-height: auto !important;
                            margin-bottom: 8px !important;
                            padding: 4px !important;
                            background: #fff !important;
                            border-radius: 6px !important;
                            border: 1px solid rgba(37,99,235,0.5) !important;
                            box-shadow: 0 1px 3px rgba(0,0,0,0.04), 0 1px 2px rgba(37,99,235,0.06) !important;
                            overflow: visible !important;
                        }
                        .user {
                            display: flex !important;
                            align-items: center !important;
                            gap: 8px !important;
                            margin-bottom: 8px !important;
                            padding: 4px !important;
                            background: #fff !important;
                            border-radius: 6px !important;
                            border: 1px solid rgba(37,99,235,0.5) !important;
                            box-shadow: 0 1px 3px rgba(0,0,0,0.04), 0 1px 2px rgba(37,99,235,0.06) !important;
                            overflow: visible !important;
                        }
                        .item-label {
                            width: 80px !important;
                            flex-shrink: 0 !important;
                            font-weight: bold !important;
                            font-size: 20px !important;
                            text-align: right !important;
                            padding-right: 5px !important;
                            line-height: 28px !important;
                            display: flex !important;
                            align-items: center !important;
                            justify-content: flex-end !important;
                        }
                        .icon-gray {
                            display: inline-block !important;
                            margin-right: 4px !important;
                            line-height: 1 !important;
                            font-size: 22px !important;
                            filter: grayscale(100%) saturate(0%) brightness(0.5) contrast(1.2) !important;
                            -webkit-filter: grayscale(100%) saturate(0%) brightness(0.5) contrast(1.2) !important;
                            -moz-filter: grayscale(100%) saturate(0%) brightness(0.5) contrast(1.2) !important;
                            -ms-filter: grayscale(100%) saturate(0%) brightness(0.5) contrast(1.2) !important;
                            -o-filter: grayscale(100%) saturate(0%) brightness(0.5) contrast(1.2) !important;
                        }
                        .item-input {
                            flex: 1 !important;
                            position: relative !important;
                            min-width: 0 !important;
                        }
                        .item-price {
                            width: 80px !important;
                            flex-shrink: 0 !important;
                            position: relative !important;
                        }
                        .total {
                            box-shadow: 0 4px 12px rgba(37,99,235,0.15), 0 2px 6px rgba(0,0,0,0.06) !important;
                            border: 3px solid #2563EB !important;
                        }
                        .total::before {
                            display: none !important;
                        }
                        .dropdown {
                            display: none !important;
                        }
                        .clear-btn {
                            display: none !important;
                        }
                        .user-clear-btn {
                            display: none !important;
                        }
                        .dropdown-delete {
                            display: none !important;
                        }
                        .btn-screenshot {
                            display: none !important;
                        }
                        .invoice-btn-row,
                        .sync-footer-row,
                        .auto-sync-state {
                            display: none !important;
                        }
                        .screenshot-btn-container {
                            display: none !important;
                        }
                        .title {
                            box-shadow: 0 2px 8px rgba(37,99,235,0.15), 0 1px 3px rgba(0,0,0,0.05) !important;
                            border: 2px solid #2563EB !important;
                            background: #fff !important;
                            color: #2563EB !important;
                        }
                        .datetime-display {
                            box-shadow: 0 1px 3px rgba(0,0,0,0.04), 0 1px 2px rgba(37,99,235,0.06) !important;
                            border: 1px solid rgba(37,99,235,0.5) !important;
                            background: #fff !important;
                            color: #333 !important;
                            height: 36px !important;
                            padding: 6px 12px !important;
                            display: flex !important;
                            align-items: center !important;
                            box-sizing: border-box !important;
                        }
                        /* 客户名称输入框 - 与时间栏高度一致 */
                        #user {
                            height: 36px !important;
                            padding: 6px 25px 6px 8px !important;
                            box-sizing: border-box !important;
                            font-size: 14px !important;
                            line-height: 1.4 !important;
                            font-weight: normal !important;
                            background: #fff !important;
                            color: #333 !important;
                            border: 1px solid rgba(37,99,235,0.4) !important;
                            border-radius: 4px !important;
                        }
                        input.combo {
                            width: 100% !important;
                            max-width: 100% !important;
                            box-sizing: border-box !important;
                            font-size: 14px !important;
                            font-family: "Microsoft YaHei", "微软雅黑", Arial, sans-serif !important;
                            font-weight: 600 !important;
                            line-height: 1.5 !important;
                            background-color: #fff !important;
                            background: #fff !important;
                            color: #333 !important;
                            border: 1px solid rgba(37,99,235,0.4) !important;
                            border-radius: 4px !important;
                            padding: 8px 25px 8px 8px !important;
                            box-shadow: inset 0 1px 3px rgba(0,0,0,0.03) !important;
                        }
                        input.price {
                            width: 100% !important;
                            max-width: 100% !important;
                            box-sizing: border-box !important;
                            font-size: 16px !important;
                            font-family: "Microsoft YaHei", "微软雅黑", Arial, sans-serif !important;
                            font-weight: normal !important;
                            line-height: 1.5 !important;
                            background-color: #fff !important;
                            background: #fff !important;
                            color: #333 !important;
                            border: 1px solid rgba(37,99,235,0.4) !important;
                            border-radius: 4px !important;
                            text-align: right !important;
                            padding: 8px 8px 8px 20px !important;
                            box-shadow: inset 0 1px 3px rgba(0,0,0,0.03) !important;
                        }
                        select {
                            width: 100% !important;
                            max-width: 100% !important;
                        }
                        textarea.remark-input {
                            width: 100% !important;
                            max-width: 100% !important;
                            min-height: 40px !important;
                            max-height: 120px !important;
                            height: auto !important;
                            white-space: pre-wrap !important;
                            word-break: break-all !important;
                            overflow: auto !important;
                            resize: vertical !important;
                            flex: none !important;
                            align-self: flex-start !important;
                            line-height: 20px !important;
                            padding: 6px 10px !important;
                            box-sizing: border-box !important;
                            font-family: "Microsoft YaHei", Arial !important;
                            font-size: 15px !important;
                        }
                        .item:has(.remark-input) {
                            display: flex !important;
                            flex-direction: row !important;
                            flex-wrap: wrap !important;
                            align-items: flex-start !important;
                            width: 100% !important;
                            overflow: visible !important;
                        }
                        .item:has(.remark-input) .item-label {
                            width: 80px !important;
                            flex-shrink: 0 !important;
                        }
                        .item:has(.remark-input) .remark-input {
                            flex: 1 !important;
                            min-width: 0 !important;
                            min-height: 40px !important;
                            max-height: 120px !important;
                            height: auto !important;
                            line-height: 20px !important;
                            white-space: pre-wrap !important;
                            word-wrap: break-word !important;
                            overflow: auto !important;
                            resize: vertical !important;
                            padding: 6px 10px !important;
                            box-sizing: border-box !important;
                        }
                        .item.has-service:has(.remark-input) {
                            flex-wrap: wrap !important;
                        }
                        .item.has-service:has(.remark-input) .remark-container {
                            flex: 1 !important;
                            width: calc(100% - 90px) !important;
                        }
                        .item.has-service:has(.remark-input) .remark-input {
                            width: 100% !important;
                        }
                        .item:has(.remark-input) .btn-screenshot {
                            width: 100px !important;
                            flex-shrink: 0 !important;
                            align-self: flex-start !important;
                        }
                        .btn-screenshot {
                            display: none !important;
                        }
                        .invoice-btn-row,
                        .sync-footer-row,
                        .auto-sync-state {
                            display: none !important;
                        }
                        .user input, .item input, .combo {
                            font-size: 16px !important;
                            font-family: "Microsoft YaHei", "微软雅黑", Arial, sans-serif !important;
                            font-weight: 600 !important;
                            line-height: 1.6 !important;
                            color: #333 !important;
                            background: #fff !important;
                        }
                        input.price {
                            font-size: 16px !important;
                            font-family: "Microsoft YaHei", "微软雅黑", Arial, sans-serif !important;
                            font-weight: normal !important;
                            line-height: 1.6 !important;
                            color: #333 !important;
                            background: #fff !important;
                            background-color: #fff !important;
                        }
                        #user {
                            color: #333 !important;
                            background: #fff !important;
                            font-size: 14px !important;
                            line-height: 1.4 !important;
                            height: 36px !important;
                            padding: 6px 25px 6px 8px !important;
                            box-sizing: border-box !important;
                            border: 1px solid rgba(37,99,235,0.4) !important;
                            border-radius: 4px !important;
                        }
                        /* 确保时间显示栏与输入框高度一致 */
                        .datetime-display {
                            height: 36px !important;
                            padding: 6px 12px !important;
                            display: flex !important;
                            align-items: center !important;
                            box-sizing: border-box !important;
                        }
                        .user label, .item-label {
                            font-size: 20px !important;
                            font-family: "Microsoft YaHei", "微软雅黑", Arial, sans-serif !important;
                            font-weight: bold !important;
                            line-height: 1.5 !important;
                        }
                        .dropdown div {
                            font-size: 14px !important;
                            font-family: "Microsoft YaHei", "微软雅黑", Arial, sans-serif !important;
                        }
                        input.combo.selected {
                            font-size: 16px !important;
                            font-weight: 600 !important;
                        }
                        .user {
                            display: flex !important;
                            flex-direction: row !important;
                            align-items: center !important;
                            gap: 8px !important;
                            margin-bottom: 8px !important;
                            padding: 4px !important;
                            background: #fff !important;
                            border: 1px solid rgba(37,99,235,0.5) !important;
                            border-radius: 6px !important;
                            box-shadow: 0 1px 3px rgba(0,0,0,0.04), 0 1px 2px rgba(37,99,235,0.06) !important;
                            width: 100% !important;
                        }
                        .user label {
                            width: 80px !important;
                            font-weight: bold !important;
                            font-size: 18px !important;
                            color: #2563EB !important;
                            text-align: center !important;
                            white-space: nowrap !important;
                        }
                        .user-input-container {
                            flex: 1 !important;
                            position: relative !important;
                            min-width: 0 !important;
                        }
                        input:focus, input:hover, select:focus, select:hover {
                            box-shadow: none !important;
                            outline: none !important;
                        }
                        /* 按钮栏整体隐藏（原来靠改动线上DOM实现，现移至克隆文档，避免整页重排） */
                        .all-btn-container {
                            display: none !important;
                        }
                        @media screen and (max-width: 480px) {
                            html, body, .container {
                                width: 480px !important;
                                min-width: 480px !important;
                                max-width: 480px !important;
                                height: auto !important;
                                min-height: 100% !important;
                                overflow: visible !important;
                            }
                            .item-label {
                                width: 80px !important;
                                font-size: 20px !important;
                            }
                            .item-price {
                                width: 80px !important;
                            }
                            .user, .item {
                                height: auto !important;
                                min-height: auto !important;
                                overflow: visible !important;
                            }
                        }
                    `;
                    clonedDoc.head.appendChild(style);
                    applyShotTinyGradientFallback(clonedDoc);
                    applyShotYenStyle(clonedDoc);
                }
            }).then(canvas => {
                const now = new Date();
                const year = now.getFullYear();
                const month = String(now.getMonth() + 1).padStart(2, '0');
                const day = String(now.getDate()).padStart(2, '0');
                const hours = String(now.getHours()).padStart(2, '0');
                const minutes = String(now.getMinutes()).padStart(2, '0');
                const seconds = String(now.getSeconds()).padStart(2, '0');
                const fileName = `匿名配置单_${year}${month}${day}_${hours}${minutes}${seconds}.jpg`;

                // 性能优化：html2canvas scale:1.5 + container宽946px 输出宽度约1419px，
                // 仅当输出宽度与目标差距较大时才做二次缩放，避免大尺寸canvas重复绘制
                const srcW = (canvas && canvas.width > 0) ? canvas.width : 760;
                const srcH = (canvas && canvas.height > 0) ? canvas.height : 1200;
                const targetW = 1419; // 与scale:1.5下container宽946px的输出基本一致
                let outCanvas = canvas;
                if (Math.abs(srcW - targetW) > 80) {
                    const scaleRatio = targetW / srcW;
                    const scaledHeight = Math.max(1, Math.round(srcH * scaleRatio));
                    outCanvas = document.createElement('canvas');
                    outCanvas.width = targetW;
                    outCanvas.height = scaledHeight;
                    const rctx = outCanvas.getContext('2d', { willReadFrequently: true });
                    rctx.fillStyle = '#f5f5f7';
                    rctx.fillRect(0, 0, targetW, scaledHeight);
                    rctx.drawImage(canvas, 0, 0, srcW, srcH, 0, 0, targetW, scaledHeight);
                }

                outCanvas.toBlob(function(blob) {
                    btn.innerText = originalText;
                    btn.disabled = false;

                    if (!blob) {
                        alert('图片生成失败，请重试');
                        return;
                    }
                    
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = fileName;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);

                    // 电脑端自动打开截图预览并复制；移动端下载后轻提示成功
                    if (document.body.classList.contains('mobile-mode')) {
                        showShotToast('截图已保存');
                        setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
                    } else {
                        showShotPreview(url);
                        copyShotAsync(outCanvas);
                        setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
                    }
                }, 'image/jpeg', 0.9); // JPEG质量0.9，编码更快、文件更小
            }).catch(error => {
                console.error('匿名截图失败:', error);
                btn.innerText = originalText;
                btn.disabled = false;
                alert('匿名截图失败：' + (error && error.message ? error.message : String(error)) + '\n请刷新页面重试');
            });
            };
            requestAnimationFrame(function() { requestAnimationFrame(startRender); });
            setTimeout(startRender, 300);
        } catch (error) {
            console.error('匿名截图失败:', error);
            btn.innerText = originalText;
            btn.disabled = false;
            alert('匿名截图失败：' + error.message + '\n请刷新页面重试');
        }
    }
