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
let pendingInstallPrompt = null;
let barcodeStream = null;
let barcodeScanFrame = null;
let selectedSideFile = null;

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
  $('#quickCaptureInput').value = '';
  if (preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
  preview.src = '';
  previewWrap.classList.add('hidden');
  uploadPrompt.classList.remove('hidden');
  analyzeButton.disabled = true;
}

function chooseSideImage(file) {
  if (file && (file.size > 10 * 1024 * 1024 || !file.type.startsWith('image/'))) {
    showError(file.size > 10 * 1024 * 1024 ? '側面照不能超過 10MB。' : '請選擇圖片檔案作為側面照。');
    $('#sideImageInput').value = '';
    selectedSideFile = null;
    $('#sideImageName').textContent = '尚未選擇側面照';
    $('#removeSideImage').classList.add('hidden');
    return;
  }
  selectedSideFile = file || null;
  clearError();
  $('#sideImageName').textContent = selectedSideFile ? selectedSideFile.name : '尚未選擇側面照';
  $('#removeSideImage').classList.toggle('hidden', !selectedSideFile);
}

function showError(message) { errorMessage.textContent = message; errorMessage.classList.remove('hidden'); }
function clearError() { errorMessage.classList.add('hidden'); errorMessage.textContent = ''; }
async function readApiJSON(response, task) {
  const body = await response.text();
  let data;
  try { data = JSON.parse(body); }
  catch {
    if (response.status >= 500) throw new Error(`${task}服務暫時無法回應（HTTP ${response.status}）。請稍後重試；照片仍在畫面中。`);
    throw new Error(`${task}服務回傳了非預期內容（HTTP ${response.status}）。請重新整理頁面後再試。`);
  }
  if (!response.ok) throw new Error(data.error || `${task}失敗（HTTP ${response.status}）。`);
  return data;
}
function friendlyApiError(error, task) {
  if (error instanceof TypeError || /failed to fetch|networkerror/i.test(error?.message || '')) {
    return `${task}服務目前無法連線，請確認網路後重試；照片仍在畫面中。`;
  }
  return error?.message || `${task}失敗，請稍後再試。`;
}
function setView(view) {
  emptyResult.classList.toggle('hidden', view !== 'empty');
  loadingResult.classList.toggle('hidden', view !== 'loading');
  resultContent.classList.toggle('hidden', view !== 'result');
}
const itemRow = (label, value, unit = 'g') => `<div class="macro"><p>${label}</p><strong>${value == null || value === '' ? '—' : escapeHtml(value)}</strong> <span>${unit}</span></div>`;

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
    <div class="result-title-row"><div><h3>${escapeHtml(result.dishName)}</h3><p class="serving">${result.mealType && result.mealType !== '未指定' ? `${escapeHtml(result.mealType)} · ` : ''}${escapeHtml(result.serving)}${result.servingGrams ? ` · 約 ${result.servingGrams} g` : ''}${result.fullness ? ` · 飽足 ${result.fullness}/5` : ''}</p></div><span class="confidence">${result.source === 'barcode' ? '條碼商品資料' : `影像信心 ${result.confidence}%`}</span></div>
    <div class="calorie-main"><strong>${result.calories == null ? '—' : escapeHtml(result.calories)}</strong><span>${result.calories == null ? '熱量資料未提供' : 'kcal 估算'}</span></div>
  <div class="macro-grid">${itemRow('蛋白質', result.protein)}${itemRow('碳水', result.carbs)}${itemRow('脂肪', result.fat)}${itemRow('膳食纖維', result.fiber)}${itemRow('糖', result.sugar)}${itemRow('飽和脂肪', result.saturatedFat)}</div>
    <div class="sodium-row"><strong>鈉</strong><span>${result.sodium == null ? '—' : escapeHtml(result.sodium)} mg</span></div>
    <div class="cooking-row"><strong>烹調推測：</strong>${escapeHtml(result.cookingMethod || '未能確認')}</div>
    ${result.volumeEstimate ? `<p class="volume-note"><strong>份量 / 參照物：</strong>${escapeHtml(result.volumeEstimate)}${result.referenceObjects?.length ? ` · 看見 ${result.referenceObjects.map(escapeHtml).join('、')}` : ''}</p>` : ''}
    ${result.hiddenCaloriesNote ? `<p class="hidden-calories"><strong>隱藏熱量提醒：</strong>${escapeHtml(result.hiddenCaloriesNote)}</p>` : ''}
    ${flags}${ingredients}${label}${recipe}${allergies}${suggestions}<p class="result-note">💡 ${escapeHtml(result.note)}</p>${result.knowledgeSources?.length ? `<div class="knowledge-sources"><strong>飲食知識參考</strong>${result.knowledgeSources.map((source) => `<span>${escapeHtml(source.title)}｜${escapeHtml(source.source)}${source.url ? `｜<a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">來源</a>` : ''}</span>`).join('')}</div>` : ''}
    <details class="edit-result"><summary>手動修正餐點與營養數值</summary>${result.knowledgeSources?.length ? `<div class="knowledge-sources"><strong>飲食知識參考</strong>${result.knowledgeSources.map((source) => `<span>${escapeHtml(source.title)}｜${escapeHtml(source.source)}${source.url ? `｜<a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">來源</a>` : ''}</span>`).join('')}</div>` : ''}<div class="edit-grid">
      <label>餐點名稱<input data-edit="dishName" value="${escapeHtml(result.dishName)}" /></label><label>份量說明<input data-edit="serving" value="${escapeHtml(result.serving)}" /></label>
      <label>份量（g）<input data-edit="servingGrams" type="number" min="0" value="${Number(result.servingGrams) || 0}" /></label><label>熱量（kcal）<input data-edit="calories" type="number" min="0" value="${result.calories == null ? '' : Number(result.calories)}" /></label>
      <label>蛋白質（g）<input data-edit="protein" type="number" min="0" step="0.1" value="${result.protein == null ? '' : Number(result.protein)}" /></label><label>碳水（g）<input data-edit="carbs" type="number" min="0" step="0.1" value="${result.carbs == null ? '' : Number(result.carbs)}" /></label>
      <label>脂肪（g）<input data-edit="fat" type="number" min="0" step="0.1" value="${result.fat == null ? '' : Number(result.fat)}" /></label><label>纖維（g）<input data-edit="fiber" type="number" min="0" step="0.1" value="${result.fiber == null ? '' : Number(result.fiber)}" /></label>
      <label>糖（g）<input data-edit="sugar" type="number" min="0" step="0.1" value="${result.sugar == null ? '' : Number(result.sugar)}" /></label><label>飽和脂肪（g）<input data-edit="saturatedFat" type="number" min="0" step="0.1" value="${result.saturatedFat == null ? '' : Number(result.saturatedFat)}" /></label>
      <label>鈉（mg）<input data-edit="sodium" type="number" min="0" step="1" value="${result.sodium == null ? '' : Number(result.sodium)}" /></label><label>烹調方式<input data-edit="cookingMethod" value="${escapeHtml(result.cookingMethod || '')}" /></label>
      <label class="edit-wide">食材（每行一項：名稱 | 份量 | kcal）<textarea data-edit-items rows="3">${escapeHtml((result.items || []).map((item) => `${item.name} | ${item.amount || ''} | ${item.calories || 0}`).join('\n'))}</textarea></label>
      <label class="edit-wide">估算備註<input data-edit="note" value="${escapeHtml(result.note || '')}" /></label>
    </div><button id="applyManualEdit" type="button" class="outline-button">儲存修正</button></details>
    <div class="refine-box"><label for="refineInput"><strong>補充細節，修正這次估算</strong></label><div class="refine-row"><input id="refineInput" type="text" placeholder="例如：只吃半碗飯，炸雞去皮" /><button id="refineButton" type="button">更新估算</button></div></div>
    <div class="result-actions"><button id="saveObsidianButton" type="button" class="outline-button">${directoryHandle ? '存入 Obsidian 日記' : '下載 Obsidian Markdown'}</button>${result.recipeIngredients?.length ? '<button id="shoppingFromRecipe" type="button" class="outline-button">食譜食材加入清單</button>' : ''}<button id="copyResultButton" type="button" class="text-button">複製摘要</button></div>`;
  $('#refineButton').addEventListener('click', refineResult);
  $('#saveObsidianButton').addEventListener('click', saveResultToObsidian);
  $('#copyResultButton').addEventListener('click', copyResult);
  $('#applyManualEdit').addEventListener('click', applyManualEdit);
  $('#shoppingFromRecipe')?.addEventListener('click', addRecentRecipeToShoppingList);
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
  historyList.innerHTML = `<div class="history-bulk-actions"><button id="deleteSelectedHistory" class="text-button" type="button">刪除勾選</button><button id="mergeSelectedHistory" class="outline-button" type="button">合併勾選餐點</button></div><div class="history-items">${entries.slice(0, 12).map((entry) => `<div class="history-row"><input type="checkbox" class="history-select" value="${escapeHtml(entry.id)}" aria-label="選取 ${escapeHtml(entry.dishName)}" /><button class="history-item" type="button" data-id="${escapeHtml(entry.id)}"><span><strong>${escapeHtml(entry.dishName)}${entry.mealType && entry.mealType !== '未指定' ? ` · ${escapeHtml(entry.mealType)}` : ''}</strong><small>${escapeHtml(entry.date || '')}${entry.fullness ? ` · 飽足感 ${entry.fullness}/5` : ''}</small></span><span class="history-calories">${entry.calories} <small>kcal</small></span></button><button class="history-delete" type="button" data-delete-id="${escapeHtml(entry.id)}" aria-label="刪除 ${escapeHtml(entry.dishName)}">×</button></div>`).join('')}</div>`;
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
  historyList.querySelectorAll('[data-delete-id]').forEach((button) => button.addEventListener('click', () => {
    const id = button.dataset.deleteId;
    localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(history().filter((entry) => entry.id !== id)));
    if (activeHistoryId === id) { activeHistoryId = null; lastResult = null; setView('empty'); }
    renderHistory(); updateDaily();
  }));
  $('#deleteSelectedHistory').addEventListener('click', () => {
    const selected = new Set([...historyList.querySelectorAll('.history-select:checked')].map((input) => input.value));
    if (!selected.size) return;
    localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(history().filter((entry) => !selected.has(entry.id))));
    if (selected.has(activeHistoryId)) { activeHistoryId = null; lastResult = null; setView('empty'); }
    renderHistory(); updateDaily();
  });
  $('#mergeSelectedHistory').addEventListener('click', () => {
    const selectedIds = [...historyList.querySelectorAll('.history-select:checked')].map((input) => input.value);
    if (selectedIds.length < 2) { $('#reportSummary').textContent = '請至少勾選兩筆紀錄再合併。'; document.querySelector('.advanced-tools').open = true; return; }
    const all = history(); const selected = all.filter((entry) => selectedIds.includes(entry.id)); const base = selected[selected.length - 1];
    const fields = ['calories', 'protein', 'carbs', 'fat', 'fiber', 'sugar', 'sodium', 'saturatedFat'];
    const merged = { ...base, id: crypto.randomUUID?.() || `${Date.now()}`, dishName: selected.map((entry) => entry.dishName).join(' + ').slice(0, 80), items: selected.flatMap((entry) => entry.items || []), note: `合併 ${selected.length} 筆紀錄；營養數值為原紀錄估值加總，缺漏欄位會保留為未提供。` };
    fields.forEach((field) => { merged[field] = selected.some((entry) => entry[field] == null || entry[field] === '') ? null : selected.reduce((sum, entry) => sum + (Number(entry[field]) || 0), 0); });
    localStorage.setItem(STORAGE_KEYS.history, JSON.stringify([merged, ...all.filter((entry) => !selectedIds.includes(entry.id))]));
    activeHistoryId = merged.id; lastTimestamp = merged.timestamp; renderResult(merged, { persist: false }); renderHistory(); updateDaily();
  });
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
  renderWeeklyBars();
}

function applyManualEdit() {
  if (!lastResult) return;
  const updated = { ...lastResult };
  resultContent.querySelectorAll('[data-edit]').forEach((input) => {
    const key = input.dataset.edit;
      updated[key] = input.type === 'number' ? (input.value.trim() === '' ? null : Math.max(0, Number(input.value) || 0)) : input.value.trim();
  });
  updated.items = (resultContent.querySelector('[data-edit-items]')?.value || '').split('\n').map((line) => {
    const [name, amount = '', calories = '0'] = line.split('|').map((part) => part.trim());
    return { name: name.slice(0, 60), amount: amount.slice(0, 50), calories: Math.max(0, Number(calories) || 0) };
  }).filter((item) => item.name);
  renderResult(updated, { persist: false });
  updateHistory(updated);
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

function getRecentDays(count = 7) {
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(); date.setDate(date.getDate() - (count - index - 1));
    const day = date.toLocaleDateString('sv-SE');
    const meals = history().filter((entry) => entry.logType !== 'fridge' && (entry.day || localDay(entry.timestamp)) === day);
    const sum = (field) => meals.reduce((total, entry) => total + (Number(entry[field]) || 0), 0);
    return { day, label: date.toLocaleDateString('zh-TW', { weekday: 'short' }), meals, calories: sum('calories'), protein: sum('protein'), fiber: sum('fiber'), sodium: sum('sodium') };
  });
}

function renderWeeklyBars() {
  const days = getRecentDays(7); const peak = Math.max(500, ...days.map((day) => day.calories));
  $('#weeklyBars').innerHTML = days.map((day) => `<div class="weekly-bar-item" title="${day.day}：${day.calories} kcal / ${day.meals.length} 筆"><div class="weekly-bar-track"><span style="height:${Math.max(day.calories ? 8 : 2, Math.round(day.calories / peak * 100))}%"></span></div><small>${day.label}</small><b>${day.calories || '—'}</b></div>`).join('');
  const logged = days.filter((day) => day.meals.length); const total = (field) => logged.reduce((sum, day) => sum + day.meals.reduce((daySum, entry) => daySum + (Number(entry[field]) || 0), 0), 0);
  $('#reportSummary').textContent = logged.length ? `近七天有 ${logged.length} 天記錄；有記錄日平均 ${Math.round(total('calories') / logged.length)} kcal、蛋白質 ${Math.round(total('protein') / logged.length)} g、纖維 ${Math.round(total('fiber') / logged.length)} g、鈉 ${Math.round(total('sodium') / logged.length)} mg。僅彙整此瀏覽器的資料。` : '近七天還沒有餐點紀錄；開始記錄後會顯示每日熱量趨勢。';
}

function dailyReportMarkdown() {
  const day = getRecentDays(1)[0]; const target = Number(profile().calorieTarget) || 0;
  const sum = (field) => day.meals.reduce((total, entry) => total + (Number(entry[field]) || 0), 0);
  const rows = day.meals.map((entry) => `- ${entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }) : ''} **${entry.dishName}**：${entry.calories} kcal · P ${entry.protein}g / C ${entry.carbs}g / F ${entry.fat}g${entry.fullness ? ` · 飽足 ${entry.fullness}/5` : ''}`);
  return `---\ntype: daily-food-review\ndate: ${day.day}\nmeal_count: ${day.meals.length}\ncalories: ${day.calories}\nprotein_g: ${sum('protein')}\nfiber_g: ${sum('fiber')}\nsodium_mg: ${sum('sodium')}\ntags:\n  - 食算/每日回顧\n---\n\n# ${day.day} 飲食回顧\n\n## 今日紀錄\n\n${rows.join('\n') || '- 尚無紀錄'}\n\n## 營養加總（照片估算）\n\n- 熱量：${day.calories} kcal${target ? `（目標 ${target} kcal，估計差額 ${target - day.calories} kcal）` : ''}\n- 蛋白質：${sum('protein')} g\n- 碳水：${sum('carbs')} g\n- 脂肪：${sum('fat')} g\n- 纖維：${sum('fiber')} g\n- 糖：${sum('sugar')} g\n- 鈉：${sum('sodium')} mg\n\n> 依本機已記錄餐點加總；漏記與影像估算誤差會影響結果。\n`;
}

function weeklyReportMarkdown() {
  const days = getRecentDays(7); const logged = days.filter((day) => day.meals.length);
  const total = (field) => logged.reduce((sum, day) => sum + day.meals.reduce((daySum, entry) => daySum + (Number(entry[field]) || 0), 0), 0);
  const rows = days.map((day) => `| ${day.day} | ${day.meals.length} | ${day.calories} | ${day.meals.reduce((sum, item) => sum + (Number(item.protein) || 0), 0)} | ${day.meals.reduce((sum, item) => sum + (Number(item.fiber) || 0), 0)} | ${day.meals.reduce((sum, item) => sum + (Number(item.sodium) || 0), 0)} |`).join('\n');
  const late = logged.flatMap((day) => day.meals).filter((entry) => entry.mealType === '宵夜' || (entry.timestamp && new Date(entry.timestamp).getHours() >= 22)).length;
  return `---\ntype: weekly-food-review\nweek_ending: ${today()}\nlogged_days: ${logged.length}\ntags:\n  - 食算/每週報告\n---\n\n# 近七日飲食回顧\n\n| 日期 | 紀錄餐數 | 熱量 kcal | 蛋白質 g | 纖維 g | 鈉 mg |\n|---|---:|---:|---:|---:|---:|\n${rows}\n\n## 已記錄日平均\n\n${logged.length ? `- 熱量：${Math.round(total('calories') / logged.length)} kcal\n- 蛋白質：${Math.round(total('protein') / logged.length)} g\n- 纖維：${Math.round(total('fiber') / logged.length)} g\n- 鈉：${Math.round(total('sodium') / logged.length)} mg` : '- 尚無餐點紀錄'}\n- 晚間 / 宵夜紀錄：${late} 餐\n\n> 僅彙整本瀏覽器中已記錄的餐點，不是完整攝取或醫療分析。\n`;
}

function downloadText(filename, content, type = 'text/markdown;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([content], { type })); const link = document.createElement('a'); link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function saveReviewToVault(filename, content) {
  if (!directoryHandle) { downloadText(filename, content); $('#obsidianStatus').textContent = `已下載 ${filename}；將檔案移入 Obsidian Vault 的「${fileSlug(profile().noteFolder || '食算日記')}」資料夾即可。`; return; }
  try {
    const permission = directoryHandle.requestPermission ? await directoryHandle.requestPermission({ mode: 'readwrite' }) : 'granted';
    if (permission !== 'granted') throw new Error('未授權寫入 Vault');
    const folderName = fileSlug(profile().noteFolder || '食算日記'); const folder = await directoryHandle.getDirectoryHandle(folderName, { create: true });
    const file = await folder.getFileHandle(filename, { create: true }); const writable = await file.createWritable(); await writable.write(content); await writable.close();
    $('#obsidianStatus').textContent = `已寫入 Vault / ${folderName} / ${filename}`;
  } catch (error) { downloadText(filename, content); $('#obsidianStatus').textContent = `無法直接寫入 Vault（${error.message}），已改為下載 Markdown。`; }
}

function saveDailyReport() { saveReviewToVault(`${today()} 每日飲食回顧.md`, dailyReportMarkdown()); }
function saveWeeklyReport() { saveReviewToVault(`${today()} 近七日飲食週報.md`, weeklyReportMarkdown()); }

function shoppingItems() { return readJSON('foodShoppingList', []); }
function renderShoppingList() {
  const list = shoppingItems();
  $('#shoppingList').innerHTML = list.length ? list.map((item) => `<label class="shopping-item ${item.done ? 'done' : ''}"><input type="checkbox" data-shopping-check="${escapeHtml(item.id)}" ${item.done ? 'checked' : ''} /><span>${escapeHtml(item.name)}</span><button type="button" data-shopping-remove="${escapeHtml(item.id)}" aria-label="刪除">×</button></label>`).join('') : '<p class="muted">清單目前是空的。</p>';
  $('#shoppingList').querySelectorAll('[data-shopping-check]').forEach((input) => input.addEventListener('change', () => { const items = shoppingItems(); const item = items.find((row) => row.id === input.dataset.shoppingCheck); if (item) item.done = input.checked; localStorage.setItem('foodShoppingList', JSON.stringify(items)); renderShoppingList(); }));
  $('#shoppingList').querySelectorAll('[data-shopping-remove]').forEach((button) => button.addEventListener('click', () => { localStorage.setItem('foodShoppingList', JSON.stringify(shoppingItems().filter((row) => row.id !== button.dataset.shoppingRemove))); renderShoppingList(); }));
}
function addShoppingItem(name) {
  const value = String(name || '').trim(); if (!value) return;
  const list = shoppingItems(); if (!list.some((item) => item.name.toLocaleLowerCase() === value.toLocaleLowerCase())) list.unshift({ id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`, name: value, done: false });
  localStorage.setItem('foodShoppingList', JSON.stringify(list)); renderShoppingList();
}
function addRecentRecipeToShoppingList() {
  const ingredients = lastResult?.recipeIngredients || [];
  if (!ingredients.length) { $('#reportSummary').textContent = '這筆紀錄沒有食譜食材可加入。'; document.querySelector('.advanced-tools').open = true; return; }
  ingredients.forEach(addShoppingItem); $('#reportSummary').textContent = `已將「${lastResult.recipeTitle || lastResult.dishName}」的 ${ingredients.length} 項食材加入購物清單。`; document.querySelector('.advanced-tools').open = true;
}

async function lookupBarcode() {
  const code = $('#barcodeInput').value.replace(/\D/g, ''); const output = $('#barcodeResult'); const button = $('#lookupBarcode');
  output.classList.remove('hidden'); output.textContent = '正在查詢 Open Food Facts…';
  if (!/^\d{8,14}$/.test(code)) { output.textContent = '請輸入 8–14 位數商品條碼。'; return; }
  button.disabled = true;
  try {
    const response = await fetch(`/api/barcode/${encodeURIComponent(code)}`); const data = await readApiJSON(response, '條碼查詢');
    const product = data.product; const nutrition = product.per100g || {}; window.lastBarcodeProduct = { product, nutrition };
    const rows = [['熱量', nutrition.calories, 'kcal'], ['蛋白質', nutrition.protein, 'g'], ['碳水', nutrition.carbs, 'g'], ['脂肪', nutrition.fat, 'g'], ['纖維', nutrition.fiber, 'g'], ['糖', nutrition.sugar, 'g'], ['鈉', nutrition.sodium, 'mg'], ['飽和脂肪', nutrition.saturatedFat, 'g']];
    const missingLabels = rows.filter(([, value]) => value == null).map(([label]) => label);
    output.innerHTML = `<div class="barcode-product">${product.image ? `<img src="${escapeHtml(product.image)}" alt="商品圖片" />` : ''}<div><strong>${escapeHtml(product.name)}</strong><p>${escapeHtml([product.brand, product.quantity].filter(Boolean).join(' · '))}</p><small>條碼 ${escapeHtml(product.code)} · 每 100 g / ml</small></div></div><div class="barcode-nutrients">${rows.map(([label, value, unit]) => `<span>${label} <b>${value == null ? '未提供' : `${escapeHtml(value)} ${unit}`}</b></span>`).join('')}</div><p class="trend-hint">來源：Open Food Facts ${product.nutriscore ? `· Nutri-Score ${escapeHtml(product.nutriscore)}` : ''}。資料可能缺漏，請核對實物包裝。</p><button id="logBarcodeProduct" class="outline-button" type="button">加入今日包裝食品紀錄</button>`;
    $('#logBarcodeProduct').addEventListener('click', () => {
      const servingMatch = product.servingSize?.match(/[\d.]+\s*(?:g|ml)/i);
      const serving = servingMatch ? Number(servingMatch[0].match(/[\d.]+/)[0]) : 100;
      const isVolumeServing = /ml/i.test(servingMatch?.[0] || '');
      const scale = serving / 100;
      const portionValue = (field) => nutrition[field] == null || nutrition[field] === '' ? null : (Number.isFinite(Number(nutrition[field])) ? Math.round(Number(nutrition[field]) * scale * 10) / 10 : null);
      const calories = portionValue('calories');
      const missingNote = missingLabels.length ? `資料庫未提供：${missingLabels.join('、')}。` : '';
      renderResult({ dishName: product.name, source: 'barcode', confidence: 0, calories, protein: portionValue('protein'), carbs: portionValue('carbs'), fat: portionValue('fat'), fiber: portionValue('fiber'), sugar: portionValue('sugar'), sodium: portionValue('sodium'), saturatedFat: portionValue('saturatedFat'), serving: product.servingSize || `約 ${serving} g（按每 100 g 換算）`, servingGrams: isVolumeServing ? 0 : serving, cookingMethod: '包裝食品', volumeEstimate: '營養資料來自 Open Food Facts，請核對包裝標示', referenceObjects: [], hiddenCaloriesNote: '', note: `${missingNote}商品資料可能不完整或過時，以商品實際營養標示為準。`, labelFound: true, labelData: `${data.source} 條碼 ${product.code}：${product.name}；依每 100 g 資料按 ${serving}${isVolumeServing ? ' ml' : ' g'} 換算。${missingNote}`, items: [{ name: product.name, amount: product.servingSize || `${serving} g`, calories: calories ?? '未提供' }], logType: 'meal', mealType: $('#mealType').value, fullness: Number($('#fullnessInput').value) || null });
      document.querySelector('.workspace-grid').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  } catch (error) { output.textContent = friendlyApiError(error, '條碼查詢'); }
  finally { button.disabled = false; }
}

async function startBarcodeScanner() {
  const video = $('#barcodeVideo');
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) { $('#barcodeResult').classList.remove('hidden'); $('#barcodeResult').textContent = '此瀏覽器不支援條碼相機掃描；請直接輸入條碼。'; return; }
  try {
    const detector = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
    barcodeStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    video.srcObject = barcodeStream; $('#barcodeScanner').classList.remove('hidden'); await video.play();
    const scan = async () => {
      if (!barcodeStream) return;
      try { const codes = await detector.detect(video); if (codes[0]?.rawValue) { $('#barcodeInput').value = codes[0].rawValue; stopBarcodeScanner(); lookupBarcode(); return; } } catch {}
      barcodeScanFrame = requestAnimationFrame(scan);
    }; scan();
  } catch (error) { $('#barcodeResult').classList.remove('hidden'); $('#barcodeResult').textContent = `無法開啟相機：${error.message}`; }
}
function stopBarcodeScanner() { if (barcodeScanFrame) cancelAnimationFrame(barcodeScanFrame); barcodeStream?.getTracks().forEach((track) => track.stop()); barcodeStream = null; $('#barcodeVideo').srcObject = null; $('#barcodeScanner').classList.add('hidden'); }

function setupInstallPrompt() {
  window.addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); pendingInstallPrompt = event; $('#installButton').textContent = '安裝 app'; });
  window.addEventListener('appinstalled', () => { pendingInstallPrompt = null; $('#installButton').textContent = '已安裝'; $('#installButton').disabled = true; });
  if (window.matchMedia('(display-mode: standalone)').matches || navigator.standalone) { $('#installButton').textContent = '已安裝'; $('#installButton').disabled = true; }
  $('#installButton').addEventListener('click', async () => {
    if (pendingInstallPrompt) { pendingInstallPrompt.prompt(); await pendingInstallPrompt.userChoice; pendingInstallPrompt = null; return; }
    const help = $('#installHelp');
    help.textContent = /iPad|iPhone|iPod/.test(navigator.userAgent) ? '在 Safari 點「分享」→「加入主畫面」。' : '請開啟瀏覽器選單，選「安裝應用程式」或「加到主畫面」。';
    help.classList.remove('hidden');
  });
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('/sw.js').catch(() => {});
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
  if (selectedSideFile) formData.append('sideImage', selectedSideFile);
  if ($('#plateDiameter').value) formData.append('plateDiameter', $('#plateDiameter').value);
  formData.append('mode', mode);
  formData.append('details', $('#detailsInput').value.trim());
  formData.append('profile', JSON.stringify(profile()));
  formData.append('diary', JSON.stringify(history().filter((entry) => (entry.day || localDay(entry.timestamp)) === today()).slice(0, 12).map(({ dishName, calories, protein, fiber, timestamp }) => ({ dishName, calories, protein, fiber, timestamp }))));
  try {
    const response = await fetch('/api/analyze', { method: 'POST', body: formData });
    const data = await readApiJSON(response, '照片辨識');
    renderResult({ ...data.result, logType: mode, mealType: $('#mealType').value, fullness: Number($('#fullnessInput').value) || null });
  } catch (error) {
    setView('empty'); showError(friendlyApiError(error, '照片辨識'));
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
    const data = await readApiJSON(response, '估算修正');
    renderResult(data.result, { persist: false });
    updateHistory(data.result);
    $('#detailsInput').value = [$('#detailsInput').value.trim(), details].filter(Boolean).join('；');
  } catch (error) { showError(friendlyApiError(error, '估算修正')); }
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
    const data = await readApiJSON(response, '點餐建議');
    const advice = data.advice || {};
    const cards = Array.isArray(advice.options) ? advice.options : [];
    const sources = Array.isArray(data.knowledgeSources) ? data.knowledgeSources : [];
    output.innerHTML = `<p class="advice-summary">${escapeHtml(advice.summary || '以下是根據你提供選項整理的參考。')}</p>${cards.map((item, index) => `<article class="advice-option"><strong>${index + 1}. ${escapeHtml(item.name || '餐點選項')}</strong><span>${Number(item.calories) ? `${Number(item.calories)} kcal` : '熱量未能估算'}${Number(item.protein) ? ` · 蛋白質 ${Number(item.protein)} g` : ''}${Number(item.fiber) ? ` · 纖維 ${Number(item.fiber)} g` : ''}</span><p>${escapeHtml(item.why || '')}</p>${item.adjustments?.length ? `<small>可調整：${item.adjustments.map(escapeHtml).join('、')}</small>` : ''}</article>`).join('')}${advice.remainingBudgetKcal !== null && advice.remainingBudgetKcal !== undefined ? `<p class="trend-hint">參考剩餘預算：${Number(advice.remainingBudgetKcal)} kcal</p>` : ''}<p class="trend-hint">${escapeHtml(advice.caveat || '營養為估值，實際會因店家份量和料理方式改變。')}</p>${sources.length ? `<div class="knowledge-sources"><strong>飲食知識參考</strong>${sources.map((source) => `<span>${escapeHtml(source.title)}｜${escapeHtml(source.source)}${source.url ? `｜<a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">來源</a>` : ''}</span>`).join('')}</div>` : ''}`;
  } catch (error) { output.textContent = friendlyApiError(error, '點餐建議'); }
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

fileInput.addEventListener('change', (event) => { setFile(event.target.files[0]); event.target.value = ''; });
$('#sideImageInput').addEventListener('change', (event) => chooseSideImage(event.target.files[0]));
$('#removeSideImage').addEventListener('click', () => { $('#sideImageInput').value = ''; chooseSideImage(null); });
$('#quickCaptureButton').addEventListener('click', () => $('#quickCaptureInput').click());
$('#quickCaptureInput').addEventListener('change', (event) => { const file = event.target.files[0]; setFile(file); event.target.value = ''; if (file) document.querySelector('.workspace-grid').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
$('#dailyReportButton').addEventListener('click', saveDailyReport);
$('#weeklyReportButton').addEventListener('click', saveWeeklyReport);
$('#addShoppingItem').addEventListener('click', () => { addShoppingItem($('#shoppingInput').value); $('#shoppingInput').value = ''; $('#shoppingInput').focus(); });
$('#shoppingInput').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); $('#addShoppingItem').click(); } });
$('#addRecipeIngredients').addEventListener('click', addRecentRecipeToShoppingList);
$('#lookupBarcode').addEventListener('click', lookupBarcode);
$('#barcodeInput').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); lookupBarcode(); } });
$('#scanBarcode').addEventListener('click', startBarcodeScanner);
$('#stopScanner').addEventListener('click', stopBarcodeScanner);
setupInstallPrompt();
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
setupVoice(); renderHistory(); renderShoppingList(); updateDaily(); restoreObsidianHandle();
{
  const date = new Date(); date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  $('#consumedAt').value = date.toISOString().slice(0, 16);
}
