const $ = (selector) => document.querySelector(selector);
const fileInput = $('#fileInput');
const dropzone = $('#dropzone');
const uploadPrompt = $('#uploadPrompt');
const previewWrap = $('#previewWrap');
const preview = $('#preview');
const removeImage = $('#removeImage');
const analyzeButton = $('#analyzeButton');
const emptyResult = $('#emptyResult');
const loadingResult = $('#loadingResult');
const resultContent = $('#resultContent');
const errorMessage = $('#errorMessage');
const historyList = $('#historyList');
const settingsDialog = $('#settingsDialog');
const STORAGE_KEYS = { history: 'foodHistory', profile: 'foodProfile', obsidian: 'foodObsidianFolder', weight: 'foodWeightHistory', exercise: 'foodExerciseHistory' };
const vaultDb = new Promise((resolve, reject) => {
  if (!('indexedDB' in window)) return resolve(null);
  const request = indexedDB.open('food-app-settings', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('handles');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
let selectedFile = null;
let mode = 'meal';
let lastResult = null;
let activeHistoryId = null;
let lastTimestamp = null;
let directoryHandle = null;
let recognition = null;

const readJSON = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
};
const profile = () => readJSON(STORAGE_KEYS.profile, {});
const history = () => readJSON(STORAGE_KEYS.history, []);
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
const today = () => new Date().toLocaleDateString('sv-SE');
const localDay = (value) => value ? new Date(value).toLocaleDateString('sv-SE') : '';

function setFile(file) {
  if (!file) return;
  if (!file.type.startsWith('image/')) return showError('請選擇圖片檔案。');
  if (file.size > 10 * 1024 * 1024) return showError('圖片大小不能超過 10MB。');
  if (preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
  selectedFile = file;
  preview.src = URL.createObjectURL(file);
  uploadPrompt.classList.add('hidden');
  previewWrap.classList.remove('hidden');
  analyzeButton.disabled = false;
  clearError();
}

function clearFile() {
  selectedFile = null;
  fileInput.value = '';
  if (preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
  preview.src = '';
  previewWrap.classList.add('hidden');
  uploadPrompt.classList.remove('hidden');
  analyzeButton.disabled = true;
}

function showError(message) { errorMessage.textContent = message; errorMessage.classList.remove('hidden'); }
function clearError() { errorMessage.classList.add('hidden'); errorMessage.textContent = ''; }
function setView(view) {
  emptyResult.classList.toggle('hidden', view !== 'empty');
  loadingResult.classList.toggle('hidden', view !== 'loading');
  resultContent.classList.toggle('hidden', view !== 'result');
}
const itemRow = (label, value, unit = 'g') => `<div class="macro"><p>${label}</p><strong>${value}</strong> <span>${unit}</span></div>`;

function renderResult(result, { persist = true } = {}) {
  result = {
    confidence: 0, calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, sodium: 0, sugar: 0, saturatedFat: 0,
    serving: '份量未提供', servingGrams: 0, cookingMethod: '', volumeEstimate: '', referenceObjects: [],
    hiddenCaloriesNote: '', healthFlags: [], suggestions: [], allergyWarnings: [], items: [], recipeIngredients: [], recipeSteps: [],
    ...result,
  };
  lastResult = result;
  const ingredients = result.items?.length
    ? `<div class="ingredient-list"><h4>組成估算</h4>${result.items.map((item) => `<div class="ingredient"><span>${escapeHtml(item.name)}${item.amount ? ` · ${escapeHtml(item.amount)}` : ''}</span><span>${item.calories} kcal</span></div>`).join('')}</div>` : '';
  const flags = result.healthFlags?.length ? `<div class="flag-list">${result.healthFlags.map((flag) => `<span class="health-flag">${escapeHtml(flag)}</span>`).join('')}</div>` : '';
  const suggestions = result.suggestions?.length ? `<div class="suggestions"><h4>小幅調整建議</h4><ul>${result.suggestions.map((tip) => `<li>${escapeHtml(tip)}</li>`).join('')}</ul></div>` : '';
  const allergies = result.allergyWarnings?.length ? `<div class="allergy-note"><strong>留意過敏 / 忌口</strong><ul>${result.allergyWarnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join('')}</ul></div>` : '';
  const recipe = result.recipeSteps?.length ? `<div class="recipe-block"><h4>${escapeHtml(result.recipeTitle || '簡易食譜')} · 約 ${result.prepMinutes || '—'} 分鐘</h4><p><strong>食材：</strong>${result.recipeIngredients.map(escapeHtml).join('、')}</p><ol>${result.recipeSteps.map((step) => `<li>${escapeHtml(step)}</li>`).join('')}</ol></div>` : '';
  const label = result.labelFound ? `<p class="result-note"><strong>包裝標示估讀：</strong>${escapeHtml(result.labelData || '有發現標示，請對照包裝確認數字。')}</p>` : '';
  resultContent.innerHTML = `
    <div class="result-title-row"><div><h3>${escapeHtml(result.dishName)}</h3><p class="serving">${result.mealType && result.mealType !== '未指定' ? `${escapeHtml(result.mealType)} · ` : ''}${escapeHtml(result.serving)}${result.servingGrams ? ` · 約 ${result.servingGrams} g` : ''}${result.fullness ? ` · 飽足 ${result.fullness}/5` : ''}</p></div><span class="confidence">影像信心 ${result.confidence}%</span></div>
    <div class="calorie-main"><strong>${result.calories}</strong><span>kcal 估算</span></div>
    <div class="macro-grid">${itemRow('蛋白質', result.protein)}${itemRow('碳水', result.carbs)}${itemRow('脂肪', result.fat)}${itemRow('膳食纖維', result.fiber)}${itemRow('糖', result.sugar)}${itemRow('飽和脂肪', result.saturatedFat)}</div>
    <div class="sodium-row"><strong>鈉</strong><span>${result.sodium} mg</span></div>
    <div class="cooking-row"><strong>烹調推測：</strong>${escapeHtml(result.cookingMethod || '未能確認')}</div>
    ${result.volumeEstimate ? `<p class="volume-note"><strong>份量 / 參照物：</strong>${escapeHtml(result.volumeEstimate)}${result.referenceObjects?.length ? ` · 看見 ${result.referenceObjects.map(escapeHtml).join('、')}` : ''}</p>` : ''}
    ${result.hiddenCaloriesNote ? `<p class="hidden-calories"><strong>隱藏熱量提醒：</strong>${escapeHtml(result.hiddenCaloriesNote)}</p>` : ''}
    ${flags}${ingredients}${label}${recipe}${allergies}${suggestions}<p class="result-note">💡 ${escapeHtml(result.note)}</p>
    <div class="refine-box"><label for="refineInput"><strong>補充細節，修正這次估算</strong></label><div class="refine-row"><input id="refineInput" type="text" placeholder="例如：只吃半碗飯，炸雞去皮" /><button id="refineButton" type="button">更新估算</button></div></div>
    <div class="result-actions"><button id="saveObsidianButton" type="button" class="outline-button">${directoryHandle ? '存入 Obsidian 日記' : '下載 Obsidian Markdown'}</button><button id="copyResultButton" type="button" class="text-button">複製摘要</button></div>`;
  $('#refineButton').addEventListener('click', refineResult);
  $('#saveObsidianButton').addEventListener('click', saveResultToObsidian);
  $('#copyResultButton').addEventListener('click', copyResult);
  setView('result');
  if (persist) saveHistory(result);
}

function saveHistory(result) {
  const timestamp = new Date($('#consumedAt').value || Date.now()).toISOString();
  const dateObject = new Date(timestamp);
  const entry = { ...result, id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`, timestamp, day: dateObject.toLocaleDateString('sv-SE'), logType: result.logType || 'meal', mealType: result.mealType || $('#mealType').value, fullness: result.fullness ?? (Number($('#fullnessInput').value) || null), date: dateObject.toLocaleString('zh-TW') };
  const all = history();
  all.unshift(entry);
  localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(all.slice(0, 80)));
  activeHistoryId = entry.id;
  lastTimestamp = timestamp;
  renderHistory();
  updateDaily();
}

function updateHistory(result) {
  if (!activeHistoryId) return saveHistory(result);
  const all = history();
  const index = all.findIndex((entry) => entry.id === activeHistoryId);
  if (index < 0) return saveHistory(result);
  all[index] = { ...all[index], ...result, day: localDay(all[index].timestamp), date: new Date(all[index].timestamp).toLocaleString('zh-TW') };
  localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(all));
  lastTimestamp = all[index].timestamp;
  renderHistory();
  updateDaily();
}

function renderHistory() {
  const entries = history();
  if (!entries.length) { historyList.innerHTML = '<p class="muted">完成第一次辨識後，紀錄會出現在這裡。</p>'; return; }
  historyList.innerHTML = `<div class="history-items">${entries.slice(0, 12).map((entry) => `<button class="history-item" type="button" data-id="${escapeHtml(entry.id)}"><span><strong>${escapeHtml(entry.dishName)}${entry.mealType && entry.mealType !== '未指定' ? ` · ${escapeHtml(entry.mealType)}` : ''}</strong><small>${escapeHtml(entry.date || '')}${entry.fullness ? ` · 飽足感 ${entry.fullness}/5` : ''}</small></span><span class="history-calories">${entry.calories} <small>kcal</small></span></button>`).join('')}</div>`;
  historyList.querySelectorAll('.history-item').forEach((button) => button.addEventListener('click', () => {
    const entry = history().find((item) => item.id === button.dataset.id);
    if (entry) {
      activeHistoryId = entry.id;
      lastTimestamp = entry.timestamp || null;
      $('#mealType').value = entry.mealType || '未指定';
      $('#fullnessInput').value = entry.fullness || '';
      $('#consumedAt').value = entry.timestamp ? (() => { const date = new Date(entry.timestamp); date.setMinutes(date.getMinutes() - date.getTimezoneOffset()); return date.toISOString().slice(0, 16); })() : '';
      renderResult(entry, { persist: false });
    }
  }));
}

function updateDaily() {
  const entries = history().filter((entry) => entry.logType !== 'fridge' && (entry.day || localDay(entry.timestamp)) === today());
  const totals = entries.reduce((sum, entry) => ({ calories: sum.calories + (Number(entry.calories) || 0), protein: sum.protein + (Number(entry.protein) || 0), fiber: sum.fiber + (Number(entry.fiber) || 0), sodium: sum.sodium + (Number(entry.sodium) || 0) }), { calories: 0, protein: 0, fiber: 0, sodium: 0 });
  const target = Number(profile().calorieTarget) || 0;
  $('#dailyDate').textContent = new Date().toLocaleDateString('zh-TW', { month: 'long', day: 'numeric' });
  $('#dailyStats').innerHTML = `<div><strong>${totals.calories}</strong><small>kcal / ${entries.length} 餐</small></div><div><strong>${totals.protein} g</strong><small>蛋白質</small></div><div><strong>${totals.fiber} g</strong><small>纖維</small></div><div><strong>${totals.sodium} mg</strong><small>鈉</small></div>`;
  const exerciseMap = readJSON(STORAGE_KEYS.exercise, {});
  const exercise = Number(exerciseMap[today()]) || 0;
  $('#exerciseCalories').value = exercise || '';
  const adjustedTarget = target ? target + exercise : 0;
  $('#dailyHint').textContent = target ? `熱量目標 ${target} kcal + 運動參考 ${exercise} kcal · 估計剩餘 ${adjustedTarget - totals.calories} kcal。運動消耗與食物皆可能有誤差。` : `設定每日熱量目標後，可查看估計預算；營養加總只包含今天已記錄的餐點。${exercise ? ` 已記錄運動參考 ${exercise} kcal。` : ''}`;
  updatePatterns();
}

function updatePatterns() {
  const entries = history();
  const since = new Date(); since.setDate(since.getDate() - 6);
  const sinceKey = since.toLocaleDateString('sv-SE');
  const todayKey = today();
  const recent = entries.filter((entry) => {
    if (entry.logType === 'fridge') return false;
    const day = entry.day || localDay(entry.timestamp);
    return day >= sinceKey && day <= todayKey;
  });
  const recordedDays = new Set(recent.map((entry) => entry.day || localDay(entry.timestamp)));
  const avg = recent.length ? Math.round(recent.reduce((sum, item) => sum + (Number(item.calories) || 0), 0) / Math.max(recordedDays.size, 1)) : 0;
  const lateMeals = recent.filter((item) => item.mealType === '宵夜' || (item.timestamp && new Date(item.timestamp).getHours() >= 22)).length;
  const fullnessEntries = recent.filter((item) => Number(item.fullness));
  const fullnessAvg = fullnessEntries.length ? (fullnessEntries.reduce((sum, item) => sum + Number(item.fullness), 0) / fullnessEntries.length).toFixed(1) : '—';
  $('#weeklySummary').innerHTML = `<div><strong>${recordedDays.size}/7</strong><small>有紀錄的天數</small></div><div><strong>${avg}</strong><small>已記錄日平均 kcal</small></div><div><strong>${lateMeals}</strong><small>晚間 / 宵夜紀錄</small></div><div><strong>${fullnessAvg}/5</strong><small>平均飽足感</small></div>`;
  const highEstimate = recent.find((entry) => Number(entry.calories) >= 1000);
  const highSodium = recent.find((entry) => Number(entry.sodium) >= 1500);
  const lowFiber = recent.find((entry) => Number(entry.fiber) < 3);
  const todayLogged = recent.some((entry) => (entry.day || localDay(entry.timestamp)) === today());
  const nudge = highSodium ? '最近一筆估算的鈉較高，可依情況考慮醬料減量或搭配清淡配菜；照片估值可能有誤差。'
    : highEstimate ? '有一筆單餐熱量估值較高；可以回看份量或補充配料，照片估算有不確定性。'
      : lowFiber ? '部分已記錄餐點的纖維估值較低；若方便，可加一份蔬菜、豆類或水果。'
        : lateMeals >= 3 ? '近期有幾筆較晚的進食紀錄；可留意當時是否容易餓或太忙，依感受調整餐點安排。'
          : !todayLogged ? '今天還沒有飲食紀錄；如果有需要，隨時可以補記，不用追補或責備自己。'
            : '目前沒有明顯需要提醒的項目。這些觀察僅根據已記錄的餐點，漏記會影響摘要。';
  $('#patternNudge').textContent = `溫和提醒：${nudge}`;
  const weights = readJSON(STORAGE_KEYS.weight, []);
  if (weights.length >= 2) {
    const first = weights[weights.length - 1];
    const last = weights[0];
    const delta = (Number(last.kg) - Number(first.kg)).toFixed(1);
    $('#weightSummary').textContent = `最近 ${Math.max(1, Math.round((new Date(last.day) - new Date(first.day)) / 86400000))} 天記錄變化 ${delta > 0 ? '+' : ''}${delta} kg（${first.kg} → ${last.kg} kg）。這只是兩次輸入的差值，不代表未來體重預測。`;
  } else if (weights.length === 1) $('#weightSummary').textContent = `已記錄 ${weights[0].kg} kg。再記錄幾天後可比較變化方向。`;
  else $('#weightSummary').textContent = '輸入數筆體重後，這裡會顯示近期變化方向；不會推算確切體態。';
}

function markdownFor(result, timestamp = new Date()) {
  const date = timestamp.toLocaleDateString('sv-SE');
  const time = timestamp.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
  const bullets = (items = []) => items.length ? items.map((item) => `- ${item}`).join('\n') : '- 無';
  const ingredients = (result.items || []).map((item) => `- ${item.name}${item.amount ? `（${item.amount}）` : ''}：${item.calories} kcal`).join('\n') || '- 無';
  return `---\ntype: ${result.logType === 'fridge' ? 'recipe-idea' : 'food-log'}\ndate: ${date}\ntime: ${time}\nmeal: "${String(result.mealType || '未指定').replaceAll('"', '\\"')}"\nfullness: ${result.fullness || ''}\ndish: "${String(result.dishName).replaceAll('"', '\\"')}"\ncalories: ${result.calories}\nprotein_g: ${result.protein}\ncarbs_g: ${result.carbs}\nfat_g: ${result.fat}\nfiber_g: ${result.fiber}\nsugar_g: ${result.sugar}\nsodium_mg: ${result.sodium}\nsaturated_fat_g: ${result.saturatedFat}\nconfidence: ${result.confidence}\ntags:\n  - 食算/${result.logType === 'fridge' ? '食譜靈感' : '飲食紀錄'}\n  - 食算/${result.recipeSteps?.length ? '食譜' : '餐點'}\n---\n\n# ${result.dishName}\n\n> [!info] 營養估算\n> 熱量：${result.calories} kcal · 蛋白質：${result.protein} g · 碳水：${result.carbs} g · 脂肪：${result.fat} g\n> 纖維：${result.fiber} g · 糖：${result.sugar} g · 鈉：${result.sodium} mg · 飽和脂肪：${result.saturatedFat} g\n\n## 份量與烹調\n\n- 餐別：${result.mealType || '未指定'}\n- 餐後飽足感：${result.fullness ? `${result.fullness}/5` : '未記錄'}\n- 份量：${result.serving}${result.servingGrams ? `（約 ${result.servingGrams} g）` : ''}\n- 烹調：${result.cookingMethod || '未能確認'}\n- 參照物 / 體積：${result.volumeEstimate || '未能確認；單張照片不能精確推算體積'}${result.referenceObjects?.length ? `；可見參照物：${result.referenceObjects.join('、')}` : ''}\n- 隱藏熱量：${result.hiddenCaloriesNote || '油脂與醬料可能無法從照片完整辨識'}\n- 影像信心：${result.confidence}%\n\n## 食材組成\n\n${ingredients}\n\n${result.labelFound ? `## 包裝標示估讀\n\n${result.labelData || '請對照原包裝確認。'}\n\n` : ''}${result.healthFlags?.length ? `## 營養提醒\n\n${bullets(result.healthFlags)}\n\n` : ''}${result.suggestions?.length ? `## 調整建議\n\n${bullets(result.suggestions)}\n\n` : ''}${result.allergyWarnings?.length ? `## 過敏 / 忌口檢查\n\n${bullets(result.allergyWarnings)}\n\n` : ''}${result.recipeSteps?.length ? `## 食譜：${result.recipeTitle || result.dishName}\n\n**準備時間：** 約 ${result.prepMinutes || '—'} 分鐘\n\n### 食材\n\n${bullets(result.recipeIngredients)}\n\n### 作法\n\n${result.recipeSteps.map((step, index) => `${index + 1}. ${step}`).join('\n')}\n\n` : ''}## 備註\n\n${result.note || '以上為 AI 估算，實際營養會受份量與料理方式影響。'}\n\n#飲食紀錄 #食算\n`;
}

function fileSlug(text) { return String(text || '餐點').replace(/[\\/:*?"<>|#^[\]]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60); }
function downloadMarkdown(result, timestamp = new Date()) {
  const blob = new Blob([markdownFor(result, timestamp)], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${localDay(timestamp)} ${fileSlug(result.dishName)}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('#obsidianStatus').textContent = '已下載 Obsidian Markdown。將 .md 檔移入 Vault 即可使用；也可在支援的瀏覽器直接授權 Vault 資料夾。';
}

async function saveResultToObsidian() {
  if (!lastResult) return;
  if (!directoryHandle) return downloadMarkdown(lastResult, lastTimestamp ? new Date(lastTimestamp) : new Date());
  try {
    const permissionPromise = directoryHandle.requestPermission ? directoryHandle.requestPermission({ mode: 'readwrite' }) : Promise.resolve('granted');
    if (await permissionPromise !== 'granted') throw new Error('尚未授權寫入；請重新連結 Vault 或下載 Markdown。');
    const folderName = fileSlug(profile().noteFolder || '食算日記');
    const folder = await directoryHandle.getDirectoryHandle(folderName, { create: true });
    const timestamp = lastTimestamp ? new Date(lastTimestamp) : new Date();
    const entrySuffix = activeHistoryId ? ` ${fileSlug(activeHistoryId).slice(0, 8)}` : '';
    const filename = `${timestamp.toLocaleDateString('sv-SE')} ${timestamp.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).replaceAll(':', '')}-${String(timestamp.getMilliseconds()).padStart(3, '0')}${entrySuffix} ${fileSlug(lastResult.dishName)}.md`;
    const file = await folder.getFileHandle(filename, { create: true });
    const writable = await file.createWritable();
    await writable.write(markdownFor(lastResult, timestamp));
    await writable.close();
    $('#obsidianStatus').textContent = `已儲存到 Vault / ${folderName} / ${filename}`;
  } catch (error) {
    $('#obsidianStatus').textContent = `無法寫入 Vault：${error.message}。可改用下載 Markdown。`;
  }
}

async function copyResult() {
  const text = `${lastResult.dishName}：${lastResult.calories} kcal｜蛋白質 ${lastResult.protein}g｜碳水 ${lastResult.carbs}g｜脂肪 ${lastResult.fat}g｜纖維 ${lastResult.fiber}g｜鈉 ${lastResult.sodium}mg`;
  try { await navigator.clipboard.writeText(text); $('#copyResultButton').textContent = '已複製'; } catch { $('#copyResultButton').textContent = '無法複製'; }
}

async function analyze() {
  if (!selectedFile) return;
  analyzeButton.disabled = true;
  analyzeButton.querySelector('span').textContent = '分析中…';
  clearError(); setView('loading');
  const formData = new FormData();
  formData.append('foodImage', selectedFile);
  formData.append('mode', mode);
  formData.append('details', $('#detailsInput').value.trim());
  formData.append('profile', JSON.stringify(profile()));
  formData.append('diary', JSON.stringify(history().filter((entry) => (entry.day || localDay(entry.timestamp)) === today()).slice(0, 12).map(({ dishName, calories, protein, fiber, timestamp }) => ({ dishName, calories, protein, fiber, timestamp }))));
  try {
    const response = await fetch('/api/analyze', { method: 'POST', body: formData });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '辨識失敗');
    renderResult({ ...data.result, logType: mode, mealType: $('#mealType').value, fullness: Number($('#fullnessInput').value) || null });
  } catch (error) {
    setView('empty'); showError(error.message || '辨識失敗，請稍後再試。');
  } finally {
    analyzeButton.disabled = !selectedFile;
    analyzeButton.querySelector('span').textContent = '開始 AI 辨識';
  }
}

async function refineResult() {
  const input = $('#refineInput');
  const button = $('#refineButton');
  const details = input.value.trim();
  if (!details || !lastResult) return;
  button.disabled = true; button.textContent = '修正中…'; clearError();
  try {
    const response = await fetch('/api/refine', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ result: lastResult, details, profile: profile(), diary: history().slice(0, 12) }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '修正失敗');
    renderResult(data.result, { persist: false });
    updateHistory(data.result);
    $('#detailsInput').value = [$('#detailsInput').value.trim(), details].filter(Boolean).join('；');
  } catch (error) { showError(error.message); }
  finally { const current = $('#refineButton'); if (current) { current.disabled = false; current.textContent = '更新估算'; } }
}

function setMode(value) {
  mode = value;
  document.querySelectorAll('.mode-button').forEach((button) => button.classList.toggle('active', button.dataset.mode === mode));
  $('#modeHelp').textContent = mode === 'fridge' ? '拍下冰箱或備料食材，AI 會整理可用食材並產生簡單食譜。' : '拍下餐點；包裝正反面或營養標示拍清楚一點，可協助營養標示估讀。';
  analyzeButton.querySelector('span').textContent = mode === 'fridge' ? '辨識食材並生成食譜' : '開始 AI 辨識';
}

function openSettings() {
  const saved = profile();
  $('#goalSelect').value = saved.goal || 'maintain';
  $('#activitySelect').value = saved.activity || 'sedentary';
  $('#calorieTarget').value = saved.calorieTarget || '';
  $('#dietRestrictions').value = saved.restrictions || '';
  $('#noteFolder').value = saved.noteFolder || '食算日記';
  settingsDialog.showModal();
}

async function linkObsidian() {
  if (!('showDirectoryPicker' in window)) {
    $('#obsidianStatus').textContent = '此瀏覽器不支援資料夾連結。仍可在辨識結果按「下載 Obsidian Markdown」，再將檔案匯入 Vault。';
    return;
  }
  try {
    if (!directoryHandle) directoryHandle = await window.showDirectoryPicker({ id: 'food-obsidian-vault', mode: 'readwrite' });
    const permissionPromise = directoryHandle.requestPermission ? directoryHandle.requestPermission({ mode: 'readwrite' }) : Promise.resolve('granted');
    if (await permissionPromise !== 'granted') {
      directoryHandle = null;
      $('#obsidianStatus').textContent = '尚未授權寫入 Vault。仍可下載 Markdown 匯入。';
      return;
    }
    const db = await vaultDb;
    if (db) await new Promise((resolve, reject) => {
      const transaction = db.transaction('handles', 'readwrite');
      transaction.objectStore('handles').put(directoryHandle, 'obsidian-vault');
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
    $('#obsidianStatus').textContent = `已連結 Vault「${directoryHandle.name}」。餐點結果可直接寫成 Markdown 日記。`;
    $('#syncObsidian').textContent = '已連結 Obsidian Vault';
    localStorage.setItem(STORAGE_KEYS.obsidian, 'connected');
    if (lastResult) renderResult(lastResult, { persist: false });
  } catch (error) {
    if (error.name !== 'AbortError') $('#obsidianStatus').textContent = `連結 Vault 失敗：${error.message}`;
  }
}

async function restoreObsidianHandle() {
  try {
    const db = await vaultDb;
    if (!db) return;
    const handle = await new Promise((resolve, reject) => {
      const request = db.transaction('handles').objectStore('handles').get('obsidian-vault');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!handle) return;
    directoryHandle = handle;
    const permission = handle.queryPermission ? await handle.queryPermission({ mode: 'readwrite' }) : 'prompt';
    $('#syncObsidian').textContent = '重新授權 Obsidian Vault';
    $('#obsidianStatus').textContent = permission === 'granted'
      ? `已連結 Vault「${handle.name}」。`
      : `已記住 Vault「${handle.name}」。按「重新授權 Obsidian Vault」允許本次寫入。`;
    if (permission === 'granted' && lastResult) renderResult(lastResult, { persist: false });
  } catch {
    $('#obsidianStatus').textContent = '無法恢復 Vault 連結；可重新選擇資料夾或下載 Markdown。';
  }
}

async function getDiningAdvice() {
  const options = $('#menuOptions').value.trim();
  const button = $('#getAdvice');
  const output = $('#adviceResult');
  if (!options) { output.textContent = '請先輸入幾個想比較的餐點或菜單內容。'; output.classList.remove('hidden'); return; }
  button.disabled = true; button.querySelector('span').textContent = '整理中…';
  output.classList.remove('hidden'); output.textContent = '正在依照當日飲食紀錄整理選項…';
  try {
    const diary = history().filter((entry) => (entry.day || localDay(entry.timestamp)) === today());
    const response = await fetch('/api/advice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ options, profile: profile(), diary }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '無法產生建議');
    const advice = data.advice || {};
    const cards = Array.isArray(advice.options) ? advice.options : [];
    output.innerHTML = `<p class="advice-summary">${escapeHtml(advice.summary || '以下是根據你提供選項整理的參考。')}</p>${cards.map((item, index) => `<article class="advice-option"><strong>${index + 1}. ${escapeHtml(item.name || '餐點選項')}</strong><span>${Number(item.calories) ? `${Number(item.calories)} kcal` : '熱量未能估算'}${Number(item.protein) ? ` · 蛋白質 ${Number(item.protein)} g` : ''}${Number(item.fiber) ? ` · 纖維 ${Number(item.fiber)} g` : ''}</span><p>${escapeHtml(item.why || '')}</p>${item.adjustments?.length ? `<small>可調整：${item.adjustments.map(escapeHtml).join('、')}</small>` : ''}</article>`).join('')}${advice.remainingBudgetKcal !== null && advice.remainingBudgetKcal !== undefined ? `<p class="trend-hint">參考剩餘預算：${Number(advice.remainingBudgetKcal)} kcal</p>` : ''}<p class="trend-hint">${escapeHtml(advice.caveat || '營養為估值，實際會因店家份量和料理方式改變。')}</p>`;
  } catch (error) { output.textContent = error.message; }
  finally { button.disabled = false; button.querySelector('span').textContent = '幫我比較選項'; }
}

function saveWeightEntry() {
  const input = $('#weightInput');
  const kg = Number(input.value);
  if (!Number.isFinite(kg) || kg < 20 || kg > 400) { $('#weightSummary').textContent = '請輸入 20–400 kg 之間的體重。'; return; }
  const weights = readJSON(STORAGE_KEYS.weight, []);
  const day = today();
  const index = weights.findIndex((entry) => entry.day === day);
  const entry = { day, kg };
  if (index >= 0) weights[index] = entry; else weights.unshift(entry);
  weights.sort((a, b) => b.day.localeCompare(a.day));
  localStorage.setItem(STORAGE_KEYS.weight, JSON.stringify(weights.slice(0, 120)));
  input.value = '';
  updatePatterns();
}

function setupVoice() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) { $('#voiceButton').disabled = true; $('#voiceStatus').textContent = '此瀏覽器不支援語音輸入，可直接打字補充。'; return; }
  recognition = new SpeechRecognition();
  recognition.lang = 'zh-TW'; recognition.interimResults = false; recognition.maxAlternatives = 1;
  recognition.onstart = () => { $('#voiceButton').classList.add('recording'); $('#voiceStatus').textContent = '正在聆聽…'; };
  recognition.onend = () => { $('#voiceButton').classList.remove('recording'); if ($('#voiceStatus').textContent === '正在聆聽…') $('#voiceStatus').textContent = ''; };
  recognition.onerror = (event) => { $('#voiceStatus').textContent = `語音輸入失敗（${event.error}），請改用文字。`; };
  recognition.onresult = (event) => { const transcript = event.results[0][0].transcript; $('#detailsInput').value = [$('#detailsInput').value.trim(), transcript].filter(Boolean).join('；'); $('#voiceStatus').textContent = `已辨識：「${transcript}」`; };
  $('#voiceButton').addEventListener('click', () => { try { recognition.start(); } catch { recognition.stop(); } });
}

fileInput.addEventListener('change', (event) => setFile(event.target.files[0]));
removeImage.addEventListener('click', (event) => { event.preventDefault(); clearFile(); });
analyzeButton.addEventListener('click', analyze);
document.querySelectorAll('.mode-button').forEach((button) => button.addEventListener('click', () => setMode(button.dataset.mode)));
['dragenter', 'dragover'].forEach((eventName) => dropzone.addEventListener(eventName, (event) => { event.preventDefault(); dropzone.classList.add('dragover'); }));
['dragleave', 'drop'].forEach((eventName) => dropzone.addEventListener(eventName, (event) => { event.preventDefault(); dropzone.classList.remove('dragover'); }));
dropzone.addEventListener('drop', (event) => setFile(event.dataTransfer.files[0]));
$('#clearHistory').addEventListener('click', () => { localStorage.removeItem(STORAGE_KEYS.history); renderHistory(); updateDaily(); });
$('#settingsButton').addEventListener('click', openSettings);
$('#settingsForm').addEventListener('submit', (event) => {
  if (event.submitter?.id !== 'saveSettings') return;
  event.preventDefault();
  localStorage.setItem(STORAGE_KEYS.profile, JSON.stringify({ goal: $('#goalSelect').value, activity: $('#activitySelect').value, calorieTarget: Number($('#calorieTarget').value) || '', restrictions: $('#dietRestrictions').value.trim(), noteFolder: $('#noteFolder').value.trim() || '食算日記' }));
  updateDaily(); settingsDialog.close();
});
$('#syncObsidian').addEventListener('click', linkObsidian);
$('#getAdvice').addEventListener('click', getDiningAdvice);
$('#saveWeight').addEventListener('click', saveWeightEntry);
$('#saveExercise').addEventListener('click', () => {
  const amount = Number($('#exerciseCalories').value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 3000) { $('#dailyHint').textContent = '請輸入 0–3000 kcal 之間的運動消耗參考值。'; return; }
  const entries = readJSON(STORAGE_KEYS.exercise, {});
  entries[today()] = Math.round(amount);
  localStorage.setItem(STORAGE_KEYS.exercise, JSON.stringify(entries));
  updateDaily();
});
settingsDialog.addEventListener('click', (event) => { if (event.target === settingsDialog) settingsDialog.close(); });
setupVoice(); renderHistory(); updateDaily(); restoreObsidianHandle();
{
  const date = new Date(); date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  $('#consumedAt').value = date.toISOString().slice(0, 16);
}
