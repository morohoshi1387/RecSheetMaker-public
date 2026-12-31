document.addEventListener('DOMContentLoaded', () => {
    const dropZone = document.getElementById('drop-zone');
    const fileInput = document.getElementById('file-input');
    const listItems = document.getElementById('list-items');
    const actionsArea = document.getElementById('actions-area');
    const templateInput = document.getElementById('template-input');
    const templateFileNameDisplay = document.getElementById('template-filename');
    const fillerNameInput = document.getElementById('filler-name-input');
    const exportBtn = document.getElementById('export-btn');
    const clearBtn = document.getElementById('clear-btn');
    const loadingOverlay = document.getElementById('loading-overlay');
    const completeOverlay = document.getElementById('complete-overlay');
    const completeMessage = document.getElementById('complete-message');

    // 解析データを保持する配列
    let videoData = [];
    let totalFramesSum = 0;
    // テンプレートファイルのハンドル（showOpenFilePickerで取得）
    let templateFileHandle = null;

    // ドラッグ＆ドロップのイベント設定
    dropZone.addEventListener('click', () => fileInput.click());

    dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.classList.add('drag-over');
    });

    ['dragleave', 'drop'].forEach(eventName => {
        dropZone.addEventListener(eventName, () => {
            dropZone.classList.remove('drag-over');
        });
    });

    dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        const files = e.dataTransfer.files;
        if (files.length > 0) {
            handleFiles(Array.from(files));
        }
    });

    fileInput.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            handleFiles(Array.from(e.target.files));
            // 同じファイルを再度選択できるようにリセット
            e.target.value = '';
        }
    });

    // 記入者氏名の入力イベント
    fillerNameInput.addEventListener('input', updateExportButtonState);

    // テンプレート選択のイベント設定
    // showOpenFilePickerが使える場合はハンドルを取得し、保存先の初期ディレクトリに利用する
    const templateSelectLabel = document.querySelector('label[for="template-input"]');
    if ('showOpenFilePicker' in window) {
        // showOpenFilePicker対応: labelのクリックでファイルピッカーを開く
        templateSelectLabel.addEventListener('click', async (e) => {
            e.preventDefault();
            try {
                const pickerOptions = {
                    types: [{
                        description: 'Excel Workbook',
                        accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] }
                    }],
                    multiple: false
                };

                if (templateFileHandle) {
                    pickerOptions.startIn = templateFileHandle;
                }

                const [handle] = await window.showOpenFilePicker(pickerOptions);
                templateFileHandle = handle;
                templateFileNameDisplay.textContent = handle.name;
                updateExportButtonState();
            } catch (err) {
                // ユーザーがキャンセルした場合は何もしない
                if (err.name !== 'AbortError') {
                    console.error('Template select error:', err);
                }
            }
        });
    } else {
        // フォールバック: 従来のinput[type=file]を使用
        templateInput.addEventListener('change', (e) => {
            if (e.target.files.length > 0) {
                templateFileNameDisplay.textContent = e.target.files[0].name;
                updateExportButtonState();
            } else {
                templateFileNameDisplay.textContent = 'テンプレートが選択されていません';
                updateExportButtonState();
            }
        });
    }

    // ボタンのイベント設定
    exportBtn.addEventListener('click', exportToTemplate);
    clearBtn.addEventListener('click', clearList);

    /**
     * 複数ファイルの処理
     * @param {File[]} files 
     */
    async function handleFiles(files) {
        actionsArea.style.display = 'flex';
        loadingOverlay.style.display = 'flex';

        // 同時実行数の制限 (ブラウザ負荷軽減のため)
        const CONCURRENCY_LIMIT = 50;
        const results = [];
        const executing = [];

        try {
            for (const file of files) {
                if (!file.type.match('video.*') && !file.name.endsWith('.mov')) {
                    console.warn(`Skipping non-video file: ${file.name}`);
                    continue;
                }

                const p = processSingleFile(file).then(res => {
                    // 完了したPromiseをexecuting配列から削除
                    executing.splice(executing.indexOf(p), 1);
                    return res;
                });

                results.push(p);
                executing.push(p);

                // 実行中の処理が上限に達したら、どれか1つ終わるまで待つ
                if (executing.length >= CONCURRENCY_LIMIT) {
                    await Promise.race(executing);
                }
            }

            // 残りの処理を全て待機
            await Promise.all(results);
        } catch (err) {
            console.error('Error processing files:', err);
        } finally {
            loadingOverlay.style.display = 'none';
        }
    }

    /**
     * 単一ファイルの処理とUI生成
     * @param {File} file 
     */
    function processSingleFile(file) {
        return new Promise((resolve) => {
            const id = Math.random().toString(36).substr(2, 9);

            // UI行の生成
            const row = document.createElement('div');
            row.className = 'result-item';
            row.id = `item-${id}`;
            row.innerHTML = `
                <span class="col-name" title="${file.name}">${file.name}</span>
                <span class="col-duration">--+--</span>
                <span class="col-frames">--</span>
                <span class="col-sec">-- sec</span>
                <div class="col-status">
                    <span class="status-tag status-loading">解析中...</span>
                </div>
            `;

            // リストの先頭に追加
            listItems.insertBefore(row, listItems.firstChild);

            const durationEl = row.querySelector('.col-duration');
            const framesEl = row.querySelector('.col-frames');
            const secEl = row.querySelector('.col-sec');
            const statusTag = row.querySelector('.status-tag');

            // シーク型バイナリ解析を試行
            // ファイル全体を読み込まず、必要な部分(moovアトム)だけを探して読む
            getMovDurationBinary(file)
                .then(binaryDuration => {
                    if (binaryDuration > 0) {
                        displayResult(file.name, binaryDuration, durationEl, framesEl, secEl, statusTag);
                        resolve();
                        return;
                    }
                    // バイナリ解析失敗時は従来のvideoタグ方式にフォールバック（念のため）
                    fallbackToVideoElement(file, durationEl, framesEl, secEl, statusTag, resolve);
                })
                .catch(err => {
                    console.error('Binary parsing error:', err);
                    fallbackToVideoElement(file, durationEl, framesEl, secEl, statusTag, resolve);
                });
        });
    }

    function fallbackToVideoElement(file, durationEl, framesEl, secEl, statusTag, resolve) {
        const video = document.createElement('video');
        video.preload = 'metadata';

        video.onloadedmetadata = function () {
            window.URL.revokeObjectURL(video.src);
            const duration = video.duration;
            if (isNaN(duration) || duration === Infinity) {
                updateUIError(statusTag, 'ERR_METADATA');
                resolve();
                return;
            }
            displayResult(file.name, duration, durationEl, framesEl, secEl, statusTag);
            resolve();
        };

        video.onerror = function () {
            updateUIError(statusTag, 'ERR_LOAD_FAILED');
            resolve();
        };

        video.src = URL.createObjectURL(file);
    }

    function displayResult(fileName, duration, durationEl, framesEl, secEl, statusTag) {
        const FPS = 24;
        const totalFrames = Math.round(duration * FPS);
        const seconds = Math.floor(totalFrames / FPS);
        const frames = totalFrames % FPS;
        const durationStr = `${seconds}+${frames}`;

        statusTag.textContent = '完了';
        statusTag.className = 'status-tag status-success';

        durationEl.textContent = durationStr;
        framesEl.textContent = totalFrames.toLocaleString();
        secEl.textContent = `${duration.toFixed(3)} sec`;

        // データを配列に追加
        videoData.push({
            'ファイル名': fileName.replace(/\.[^/.]+$/, ""),
            '尺 (秒+コマ)': durationStr,
            '総フレーム数': totalFrames,
            '総秒数': duration.toFixed(3)
        });

        // 合計の更新
        totalFramesSum += totalFrames;
        updateTotalDisplay();
        updateExportButtonState();
    }

    /**
     * ファイル名から分類カテゴリを判定
     * @param {string} fileName 拡張子なしのファイル名
     * @returns {string} カテゴリ ('01', '02', 'T', 'S', 'Other')
     */
    function getCategory(fileName) {
        const lastHyphenIndex = fileName.lastIndexOf('-');
        if (lastHyphenIndex === -1) return 'Other';

        const suffix = fileName.substring(lastHyphenIndex + 1);

        if (suffix === '01') return '01';
        if (/^\d{2,}$/.test(suffix) && parseInt(suffix) >= 2) return '02';
        if (/^T\d+$/.test(suffix)) return 'T';
        if (/^[SM]\d+$/.test(suffix)) return 'S';

        return 'Other';
    }

    function updateTotalDisplay() {
        const totalArea = document.getElementById('total-area');
        const summaryArea = document.getElementById('summary-area');
        const totalDurationEl = document.getElementById('total-duration');
        const totalFramesEl = document.getElementById('total-frames');
        const totalSecEl = document.getElementById('total-sec');

        if (videoData.length > 0) {
            totalArea.style.display = 'grid';
            summaryArea.style.display = 'grid';

            const FPS = 24;
            const seconds = Math.floor(totalFramesSum / FPS);
            const frames = totalFramesSum % FPS;

            totalDurationEl.textContent = `${seconds}+${frames}`;
            totalFramesEl.textContent = totalFramesSum.toLocaleString();
            totalSecEl.textContent = `${(totalFramesSum / FPS).toFixed(3)} sec`;

            // カテゴリ別の集計
            const stats = {
                '01': { count: 0, frames: 0 },
                '02': { count: 0, frames: 0 },
                'T': { count: 0, frames: 0 },
                'S': { count: 0, frames: 0 }
            };

            videoData.forEach(item => {
                const cat = getCategory(item['ファイル名']);
                if (stats[cat]) {
                    stats[cat].count++;
                    stats[cat].frames += item['総フレーム数'];
                }
            });

            // 表示の更新
            for (const key in stats) {
                const countEl = document.getElementById(`count-${key}`);
                const durationEl = document.getElementById(`duration-${key}`);
                const s = Math.floor(stats[key].frames / FPS);
                const f = stats[key].frames % FPS;

                countEl.textContent = stats[key].count;
                durationEl.textContent = `${s}+${f}`;
            }
        } else {
            totalArea.style.display = 'none';
            summaryArea.style.display = 'none';
        }
    }

    function updateUIError(statusTag, code = 'ERROR') {
        statusTag.textContent = code;
        statusTag.setAttribute('title', '解析に失敗しました');
        statusTag.className = 'status-tag status-error';
    }

    /**
     * Excelテンプレートへの出力
     */
    async function exportToTemplate() {
        const hasTemplate = templateFileHandle !== null || templateInput.files.length > 0;
        if (videoData.length === 0 || !hasTemplate) return;

        // 保存先の選択前に、同期処理だけでファイル名を確定する。
        videoData.sort((a, b) => a['ファイル名'].localeCompare(b['ファイル名'], undefined, { numeric: true, sensitivity: 'base' }));
        const today = new Date();
        const mmdd = (today.getMonth() + 1).toString().padStart(2, '0') +
            today.getDate().toString().padStart(2, '0');
        let filePrefix = 'MOV_Duration';
        const firstFileName = videoData[0]['ファイル名'];
        const underscoreIndex = firstFileName.indexOf('_');
        if (underscoreIndex !== -1) {
            const beforeUnderscore = firstFileName.substring(0, underscoreIndex);
            const afterUnderscore = firstFileName.substring(underscoreIndex + 1);
            const match = afterUnderscore.match(/^([0-9a-zA-Z]+)/);
            if (match) {
                filePrefix = `${beforeUnderscore}_${match[1]}`;
            }
        }
        const fileName = `${filePrefix}_${mmdd}.xlsx`;

        // ユーザー操作が有効なうちに保存先を取得する（getFile等のawaitより前）。
        let saveHandle = null;
        if ('showSaveFilePicker' in window) {
            const saveOptions = {
                suggestedName: fileName,
                types: [{
                    description: 'Excel Workbook',
                    accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] }
                }]
            };
            if (templateFileHandle) {
                saveOptions.startIn = templateFileHandle;
            }
            try {
                saveHandle = await window.showSaveFilePicker(saveOptions);
            } catch (err) {
                if (err.name === 'AbortError') return;
                console.error('File save error:', err);
                alert(`保存先を選択できませんでした。\n${err.message}`);
                return;
            }
        }

        // テンプレートファイルの取得（showOpenFilePicker or input[type=file]）
        let templateFile;
        if (templateFileHandle) {
            templateFile = await templateFileHandle.getFile();
        } else if (templateInput.files[0]) {
            templateFile = templateInput.files[0];
        }
        if (videoData.length === 0 || !templateFile) return;

        const reader = new FileReader();

        reader.onload = async (e) => {
            const arrayBuffer = e.target.result;
            const workbook = new ExcelJS.Workbook();

            try {
                await workbook.xlsx.load(arrayBuffer);
                const worksheet = workbook.worksheets[0]; // 最初のシートを使用

                // A-K列の幅をテンプレートの値に合わせて明示的に設定（レイアウト崩れ防止）


                // 横幅を1ページに収める設定（縦は自動）
                worksheet.pageSetup.fitToPage = true;
                worksheet.pageSetup.fitToWidth = 1;
                worksheet.pageSetup.fitToHeight = 0; // 0 = 自動

                // I2セルに今日の日付を書き込む (M月D日 形式)
                const formattedDate = `${today.getMonth() + 1}月${today.getDate()}日`;
                worksheet.getCell('I2').value = formattedDate;

                // I3セルに記入者氏名を書き込む
                worksheet.getCell('I3').value = fillerNameInput.value;

                // ファイル名から特定の箇所を抽出してE3（話数）に書き込む
                // ルール: 最初の _ の直後にある連続した英数字（順序は問わない）
                if (videoData.length > 0) {
                    const firstFileName = videoData[0]['ファイル名'];
                    const underscoreIndex = firstFileName.indexOf('_');
                    if (underscoreIndex !== -1) {
                        const afterUnderscore = firstFileName.substring(underscoreIndex + 1);
                        // 英数字以外の文字または末尾までを抽出
                        const match = afterUnderscore.match(/^([0-9a-zA-Z]+)/);
                        if (match) {
                            worksheet.getCell('E3').value = match[1];
                        }
                    }
                }

                // カテゴリ別の集計
                const stats = {
                    '01': { count: 0, frames: 0, countCell: 'I6', durationCell: 'J6' },
                    '02': { count: 0, frames: 0, countCell: 'I7', durationCell: 'J7' },
                    'T': { count: 0, frames: 0, countCell: 'I8', durationCell: 'J8' },
                    'S': { count: 0, frames: 0, countCell: 'I9', durationCell: 'J9' }
                };

                const FPS = 24;
                videoData.forEach(item => {
                    const cat = getCategory(item['ファイル名']);
                    if (stats[cat]) {
                        stats[cat].count++;
                        stats[cat].frames += item['総フレーム数'];
                    }
                });

                // 合計尺をJ5に書き込む
                const totalS = Math.floor(totalFramesSum / FPS);
                const totalF = totalFramesSum % FPS;
                worksheet.getCell('J5').value = `${totalS}+${totalF}`;

                // 集計結果をセルに書き込む
                for (const key in stats) {
                    const s = Math.floor(stats[key].frames / FPS);
                    const f = stats[key].frames % FPS;
                    worksheet.getCell(stats[key].countCell).value = stats[key].count;
                    worksheet.getCell(stats[key].durationCell).value = `${s}+${f}`;
                }

                // --- テンプレート情報の収集（Page 2をマスターとして複製するため） ---
                const masterRowStyles = {}; // 2ページ目（43-78行目）をマスターにする
                const masterRowValues = {};
                // 結合セルはPowerShellでの調査に基づき固定設定 (C44:E44, C45:D45 等)
                const masterMergedCells = [
                    { sRow: 1, sCol: 'C', eRow: 1, eCol: 'E' }, // C44:E44
                    { sRow: 2, sCol: 'C', eRow: 2, eCol: 'D' }  // C45:D45
                ];

                // 2ページ目のヘッダーとデータエリア（43-78行目）を取得
                for (let r = 0; r < 36; r++) {
                    const absRow = 43 + r;
                    const row = worksheet.getRow(absRow);
                    masterRowStyles[r] = {
                        height: row.height,
                        cells: {}
                    };
                    masterRowValues[r] = [];
                    for (let c = 1; c <= 11; c++) {
                        const cell = row.getCell(c);
                        masterRowStyles[r].cells[c] = JSON.parse(JSON.stringify(cell.style || {})); // スタイルのコピー
                        masterRowValues[r][c] = cell.value;
                    }
                }

                // テンプレートのページセットアップをそのまま保持する（上書きしない）

                // --- 2ページ目以降のブロック構築 ---
                const totalBlocks = Math.ceil(videoData.length / 60);
                for (let b = 1; b < totalBlocks; b++) {
                    const blockStartRow = 43 + (b - 1) * 36;
                    for (let r = 0; r < 36; r++) {
                        const targetAbsRow = blockStartRow + r;
                        const row = worksheet.getRow(targetAbsRow);

                        // 高さとスタイル、値の設定
                        if (masterRowStyles[r].height !== undefined && masterRowStyles[r].height !== null) {
                            row.height = masterRowStyles[r].height;
                        }
                        for (let c = 1; c <= 11; c++) {
                            const cell = row.getCell(c);
                            cell.style = masterRowStyles[r].cells[c];
                            // ヘッダー部分（最初の5行）のみ値をコピー
                            if (r < 5) {
                                cell.value = masterRowValues[r][c];
                            }
                        }
                    }
                    // 結合セルの適用（既存の結合との競合を避ける）
                    masterMergedCells.forEach(m => {
                        const sRow = blockStartRow + m.sRow;
                        const eRow = blockStartRow + m.eRow;
                        try {
                            worksheet.mergeCells(`${m.sCol}${sRow}:${m.eCol}${eRow}`);
                        } catch (e) {
                            // 既に結合されている場合はスキップ
                        }
                    });
                }

                // テンプレートの改ページ設定をそのまま保持する（上書きしない）

                // --- 改ページの強制挿入 ---
                // 1ページ目の終わり (42行目)
                const firstPageLastRow = worksheet.getRow(42);
                firstPageLastRow.addPageBreak();

                // 2ページ目以降の終わり (各ブロックの36行目)
                for (let b = 1; b < totalBlocks; b++) {
                    const blockStartRow = 43 + (b - 1) * 36;
                    const blockEndRowIndex = blockStartRow + 35; // 43+35=78, etc.
                    const blockEndRow = worksheet.getRow(blockEndRowIndex);
                    blockEndRow.addPageBreak();
                }

                // --- データ書き込み ---
                videoData.forEach((data, i) => {
                    const blockIndex = Math.floor(i / 60);
                    const itemInBlock = i % 60;
                    const isRightCol = itemInBlock >= 30;
                    const rowIndexInCol = itemInBlock % 30;

                    // 書き込み開始行: Block 0 は 12, Block 1以降は 48 (43+5), 84 (43+36+5)...
                    let blockStartDataRow = (blockIndex === 0) ? 12 : 43 + (blockIndex - 1) * 36 + 5;
                    const targetRow = blockStartDataRow + rowIndexInCol;

                    const filenameCol = isRightCol ? 9 : 4; // I(9) or D(4)
                    const durationCol = isRightCol ? 10 : 5; // J(10) or E(5)

                    const row = worksheet.getRow(targetRow);
                    row.getCell(filenameCol).value = data['ファイル名'];
                    row.getCell(durationCol).value = data['尺 (秒+コマ)'];
                });

                // 印刷範囲を設定（データがある最後のページの区切り線まで）
                // 1ページ目の終わり: 42行目
                // 2ページ目以降: 1ブロックあたり36行追加
                // totalBlocks >= 1 なので、以下の式で最終行が求まる
                const lastPrintRow = 42 + (totalBlocks - 1) * 36;
                worksheet.pageSetup.printArea = `A1:K${lastPrintRow}`;

                // 書き出し
                const buffer = await workbook.xlsx.writeBuffer();
                const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });

                // 保存処理
                if (saveHandle) {
                    const writable = await saveHandle.createWritable();
                    await writable.write(blob);
                    await writable.close();
                    showCompleteMessage(saveHandle.name);
                } else {
                    // フォールバック: 従来のダウンロード実行
                    const url = window.URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = fileName;
                    a.click();
                    window.URL.revokeObjectURL(url);
                    // 完了メッセージを表示
                    showCompleteMessage(fileName);
                }

            } catch (err) {
                console.error('Excel processing error:', err);
                const errorName = err.name || 'UnknownError';
                const errorMessage = err.message || '不明なエラーが発生しました。';
                alert(`Excelファイルの処理中にエラーが発生しました。\nエラーコード: ${errorName}\n内容: ${errorMessage}`);
            }
        };

        reader.readAsArrayBuffer(templateFile);
    }

    /**
     * リストをクリア
     */
    function clearList() {
        videoData = [];
        totalFramesSum = 0;
        listItems.innerHTML = '';
        actionsArea.style.display = 'none';
        document.getElementById('summary-area').style.display = 'none';
        // 入力類もリセット
        fileInput.value = '';
        templateInput.value = '';
        templateFileHandle = null;
        templateFileNameDisplay.textContent = 'テンプレートが選択されていません';
        fillerNameInput.value = '';
        updateExportButtonState();
        updateTotalDisplay();
    }

    /**
     * 完了メッセージをオーバーレイで表示
     * @param {string} excelFileName Excelファイル名
     */
    function showCompleteMessage(excelFileName) {
        completeMessage.textContent = `${excelFileName} を書き出しました。`;
        completeOverlay.style.display = 'flex';
        // クリックで閉じる
        const closeHandler = () => {
            completeOverlay.style.display = 'none';
            completeOverlay.removeEventListener('click', closeHandler);
        };
        completeOverlay.addEventListener('click', closeHandler);
    }

    /**
     * アトムのヘッダーだけを読み、親領域内に収まるか検証する
     * size=1は64bit拡張サイズ、size=0はファイル末尾までを表す
     * @returns {Promise<{type: string, dataStart: number, end: number} | null>}
     */
    async function readAtomHeader(file, offset, parentEnd) {
        if (parentEnd - offset < 8) return null;

        const buffer = await file.slice(offset, offset + 8).arrayBuffer();
        if (buffer.byteLength !== 8) return null;
        const view = new DataView(buffer);
        let size = view.getUint32(0);
        const type = getString(view, 4, 4);
        let headerSize = 8;

        if (size === 1) {
            headerSize = 16;
            if (parentEnd - offset < headerSize) return null;
            const extendedBuffer = await file.slice(offset + 8, offset + 16).arrayBuffer();
            if (extendedBuffer.byteLength !== 8) return null;
            const extendedView = new DataView(extendedBuffer);
            size = extendedView.getUint32(0) * 2 ** 32 + extendedView.getUint32(4);
        } else if (size === 0) {
            size = file.size - offset;
        }

        // 前進できないサイズ、精度を失うサイズ、親領域を超えるサイズは拒否する
        if (!Number.isSafeInteger(size) || size < headerSize || size > parentEnd - offset) {
            return null;
        }
        return { type, dataStart: offset + headerSize, end: offset + size };
    }

    /**
     * moov内のアトムをたどり、mvhdの尺情報だけを読む
     * @returns {Promise<{timescale: number, duration: number} | null>}
     */
    async function findMvhd(file, searchStart, searchEnd) {
        let offset = searchStart;
        while (offset < searchEnd) {
            const atom = await readAtomHeader(file, offset, searchEnd);
            if (!atom) return null;

            if (atom.type === 'mvhd') {
                // version 1でも尺情報はペイロード先頭32バイト内にある
                const buffer = await file.slice(atom.dataStart, Math.min(atom.dataStart + 32, atom.end)).arrayBuffer();
                const view = new DataView(buffer);
                if (view.byteLength < 4) return null;
                const version = view.getUint8(0);
                let timescale, duration;
                if (version === 0 && view.byteLength >= 20) {
                    timescale = view.getUint32(12);
                    duration = view.getUint32(16);
                } else if (version === 1 && view.byteLength >= 32) {
                    timescale = view.getUint32(20);
                    const high = view.getUint32(24);
                    const low = view.getUint32(28);
                    duration = high * 2 ** 32 + low;
                } else {
                    return null;
                }

                return timescale > 0 && duration > 0 && Number.isSafeInteger(duration)
                    ? { timescale, duration }
                    : null;
            }
            offset = atom.end;
        }
        return null;
    }

    /**
     * バイナリ解析によるMOV/MP4の尺取得
     * ファイル先頭からアトムのサイズをたどり、配置によらずmoovを探す
     * 映像・音声本体やmoov全体は読み込まない
     */
    async function getMovDurationBinary(file) {
        if (!Number.isSafeInteger(file.size) || file.size < 8) return 0;
        let offset = 0;
        while (offset < file.size) {
            const atom = await readAtomHeader(file, offset, file.size);
            if (!atom) return 0;
            if (atom.type === 'moov') {
                const result = await findMvhd(file, atom.dataStart, atom.end);
                if (result) return result.duration / result.timescale;
            }
            offset = atom.end;
        }
        return 0;
    }

    function getString(view, offset, length) {
        let str = '';
        for (let i = 0; i < length; i++) {
            str += String.fromCharCode(view.getUint8(offset + i));
        }
        return str;
    }

    /**
     * 書き出しボタンの有効/無効を更新
     */
    function updateExportButtonState() {
        const hasFiles = videoData.length > 0;
        const hasTemplate = templateFileHandle !== null || (templateInput.files && templateInput.files.length > 0);
        const hasFillerName = fillerNameInput.value.trim() !== '';

        exportBtn.disabled = !(hasFiles && hasTemplate && hasFillerName);
    }
});
