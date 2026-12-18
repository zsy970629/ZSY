import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
// Cloud host / tunnel sits one hop in front of this app; use its forwarded client IP for rate limiting.
app.set('trust proxy', 1);
const cguBaseUrl = 'https://air.cgu.edu.tw/cgullmapi/v1';
const model = process.env.CGU_MODEL || 'gemma-4-26b-a4b-it';
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 2 },
  fileFilter: (_req, file, callback) => callback(null, /^image\/(jpeg|png|webp|heic|heif)$/.test(file.mimetype)),
});

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Small, source-labelled nutrition reference set. Retrieval is transparent keyword search,
// not an embedding model or a claim of comprehensive clinical guidance.
const nutritionKnowledgeBase = [
  { id: 'dietary-guidelines', title: '均衡飲食與我的餐盤', source: '衛生福利部國民健康署（飲食指南）', url: 'https://www.hpa.gov.tw/', tags: ['均衡飲食', '我的餐盤', '蔬菜', '水果', '全穀', '份量'], content: '飲食建議以多樣、均衡、適量為原則，並按年齡、活動量和個人健康狀況調整。餐盤圖示是搭配參考，不能由單餐照片判斷一整日是否符合個人需求。' },
  { id: 'sodium-guidance', title: '留意鈉與調味來源', source: '衛生福利部國民健康署（減鹽飲食衛教）', url: 'https://www.hpa.gov.tw/', tags: ['鈉', '減鹽', '醬油', '醬料', '湯底', '加工食品'], content: '醬料、湯底、醃漬品與加工食品可能是鈉的來源；可考慮醬料分開、少喝湯或使用天然香料。照片無法確認實際用鹽量，不應僅憑照片聲稱精確鈉含量。' },
  { id: 'nutrition-labels', title: '包裝食品營養標示讀法', source: '衛生福利部食品藥物管理署（食品標示資訊）', url: 'https://www.fda.gov.tw/', tags: ['營養標示', '每份', '每100公克', '糖', '脂肪', '鈉', '包裝'], content: '先確認營養標示的每份量、每包裝含幾份，以及數字是每份或每100公克；實際攝取量須按吃下的份量換算。包裝上的最新標示優先於條碼資料庫或照片 OCR。' },
  { id: 'portion-estimation', title: '照片份量估算限制', source: '食算份量估算說明（方法限制）', url: '', tags: ['份量', '體積', '重量', '餐盤', '深度', '參照物'], content: '側面照和已知直徑的圓形餐盤可改善長、寬、高的相對估計，但透視、遮擋、食物密度與含水量都會造成誤差。這不是手機深度感測或秤重，重量和熱量仍為估算。' },
];

function retrieveNutritionKnowledge(query, limit = 3) {
  const text = String(query || '').toLocaleLowerCase();
  const ranked = nutritionKnowledgeBase.map((entry) => {
    const title = entry.title.toLocaleLowerCase();
    const tags = entry.tags.map((tag) => tag.toLocaleLowerCase());
    const haystack = `${title} ${tags.join(' ')} ${entry.content}`.toLocaleLowerCase();
    const score = tags.reduce((sum, tag) => sum + (text.includes(tag) ? 3 : 0), 0)
      + (title && text.includes(title) ? 3 : 0)
      + (haystack.includes('份量') && /份量|份|餐盤|直徑|重量|體積/.test(text) ? 2 : 0);
    return { entry, score };
  }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score);
  if (!ranked.length) ranked.push({ entry: nutritionKnowledgeBase[0], score: 1 });
  return ranked.slice(0, limit).map(({ entry, score }) => ({ ...entry, score }));
}

function formatNutritionKnowledge(entries) {
  if (!entries.length) return '本次未檢索到相符資料；不要捏造營養來源。';
  return entries.map((entry, index) => `[${index + 1}] ${entry.title}\n資料來源：${entry.source}${entry.url ? `\n參考網址：${entry.url}` : ''}\n參考內容：${entry.content}`).join('\n\n');
}

const apiRequestWindowMs = 60 * 60 * 1000;
const apiRequestLimit = 30;
const apiRequests = new Map();
app.use('/api', (req, res, next) => {
  const now = Date.now();
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  let bucket = apiRequests.get(key);
  if (!bucket || now - bucket.startedAt >= apiRequestWindowMs) {
    bucket = { startedAt: now, count: 0 };
    apiRequests.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > apiRequestLimit) {
    const retrySeconds = Math.ceil((apiRequestWindowMs - (now - bucket.startedAt)) / 1000);
    res.set('Retry-After', String(retrySeconds));
    return res.status(429).json({ error: '這個網路來源的 AI 請求已達暫時上限，請稍後再試。' });
  }
  if (apiRequests.size > 10000) {
    for (const [ip, entry] of apiRequests) {
      if (now - entry.startedAt >= apiRequestWindowMs) apiRequests.delete(ip);
    }
  }
  return next();
});

function extractText(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => part?.text || '').join('');
  return '';
}

function parseJson(text) {
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try { return JSON.parse(cleaned); } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) throw new Error('AI 回傳格式不是有效 JSON');
    return JSON.parse(match[0]);
  }
}

const asNumber = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : 0;
};
function parseRequestJson(value, fallback) {
  if (typeof value !== 'string') return value ?? fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}
const asText = (value, fallback = '', limit = 300) => String(value || fallback).slice(0, limit);
const asList = (value, limit = 8, textLimit = 100) => Array.isArray(value)
  ? value.slice(0, limit).map((item) => asText(item, '', textLimit)).filter(Boolean)
  : [];

function normalizeResult(result) {
  return {
    dishName: asText(result.dishName, '無法辨識的餐點', 80),
    confidence: Math.min(100, asNumber(result.confidence)),
    calories: asNumber(result.calories), protein: asNumber(result.protein), carbs: asNumber(result.carbs), fat: asNumber(result.fat),
    fiber: asNumber(result.fiber), sodium: asNumber(result.sodium), sugar: asNumber(result.sugar), saturatedFat: asNumber(result.saturatedFat),
    serving: asText(result.serving, '以照片中的份量估算', 120), servingGrams: asNumber(result.servingGrams),
    note: asText(result.note, '熱量為 AI 估算值，實際數值會因食材與份量而異。'),
    cookingMethod: asText(result.cookingMethod, '無法由照片確認', 80),
    volumeEstimate: asText(result.volumeEstimate, '', 160),
    referenceObjects: asList(result.referenceObjects, 6, 80),
    hiddenCaloriesNote: asText(result.hiddenCaloriesNote, '', 180),
    labelFound: Boolean(result.labelFound), labelData: asText(result.labelData, '', 500),
    healthFlags: asList(result.healthFlags, 8, 100), suggestions: asList(result.suggestions, 5, 180),
    allergyWarnings: asList(result.allergyWarnings, 8, 140),
    items: Array.isArray(result.items) ? result.items.slice(0, 10).map((item) => ({ name: asText(item?.name, '未命名食材', 60), calories: asNumber(item?.calories), amount: asText(item?.amount, '', 50) })) : [],
    recipeTitle: asText(result.recipeTitle, '', 100),
    recipeIngredients: asList(result.recipeIngredients, 12, 140),
    recipeSteps: asList(result.recipeSteps, 8, 220),
    prepMinutes: asNumber(result.prepMinutes),
  };
}

const outputShape = `只回傳 JSON，不要 Markdown。JSON 欄位：
{"dishName":"餐點名稱","confidence":80,"calories":520,"protein":24,"carbs":58,"fat":18,"fiber":4,"sodium":700,"sugar":6,"saturatedFat":5,"serving":"約一碗","servingGrams":350,"cookingMethod":"煎炒（推測）","volumeEstimate":"約 1.5 杯；份量不確定","referenceObjects":["有看到筷子作為比例參照"],"hiddenCaloriesNote":"炒油與醬汁無法直接看見，熱量可能低估","labelFound":false,"labelData":"若看見包裝營養標示則抄錄，否則空字串","healthFlags":["鈉含量偏高"],"suggestions":["搭配一份青菜"],"allergyWarnings":[],"note":"簡短估算依據與不確定性","items":[{"name":"白飯","calories":280,"amount":"約一碗"}],"recipeTitle":"冰箱快手料理名稱","recipeIngredients":["食材與份量"],"recipeSteps":["步驟"],"prepMinutes":15}`;

function buildPrompt({ mode = 'meal', details = '', profile = {}, diary = [], knowledge = [], portionReference = {} }) {
  const recent = Array.isArray(diary) ? diary.slice(0, 20) : [];
  const isFridge = mode === 'fridge';
  return `你是謹慎、友善的繁體中文營養估算助手。${isFridge ? '這次是冰箱食材模式：辨識可用食材並依目標生成一份簡單食譜；食譜本身以估算營養呈現。' : '這次是餐點分析模式：估算照片中的餐點。'}

準則：
1. ${isFridge ? '將 dishName 設為食譜名稱，recipeTitle、recipeIngredients、recipeSteps、prepMinutes 必填。' : '估算餐點與份量；留意油炸、煎炒、勾芡、美乃滋、沙拉醬等照片中不易看出的油脂與醬料。'}
2. 留意餐盤、筷子、罐裝飲料或手掌等比例參照物；單張平面照片不能可靠推算深度/重量，請明示不確定性，不要假稱做過 3D 或精確秤重。若有第二張照片，它是同一餐點的側面角度，用於輔助判斷高度，不是另一道菜。可用使用者提供的圓形餐盤直徑作相對尺度，但不要把透視影像換算成確切重量。
3. 若有包裝食品，仔細讀可見營養標示/成分；只抄錄看得清的數字，條碼無法解碼就明說。不要捏造 OCR 資料。
4. 提供蛋白質、碳水、脂肪、纖維、鈉、糖、飽和脂肪估值，以及溫和的餐點調整建議。healthFlags 可用「單餐鈉約達 1000 mg 以上」、「飽和脂肪約達 8 g 以上」或「纖維約低於 3 g」作為保守提示門檻；須標成估值，避免用單餐數值作健康診斷。
5. 過敏/忌口只根據使用者提供的限制和可辨識成分標示警示，無法確認時明說。
6. 若有當日紀錄及目標，可用簡短建議描述剩餘預算/營養缺口；不要鼓勵極端節食。若資料不足就不推算剩餘量。
7. details 是使用者對份量、配料、烹調等補充；合理納入估算。
8. confidence 為 0–100 整數；營養、份量與重量都只是合理估值。
9. 側面照和餐盤尺寸僅提供估算參照，不能當成手機深度感測或精確秤重。若有側面照，第一張是主餐點照片，第二張是同一餐點側面照。參考營養知識只能當一般衛教，不是個人醫療處方；如有採用，指出資料來源。
檢索知識：
${formatNutritionKnowledge(knowledge)}
份量參照資料：${JSON.stringify(portionReference).slice(0, 500)}
10. ${outputShape}`
    + `\n\n使用者偏好：${JSON.stringify(profile).slice(0, 1800)}\n今日/近期紀錄摘要：${JSON.stringify(recent).slice(0, 3000)}\n使用者補充：${String(details).slice(0, 1500)}`;
}

async function callVision(prompt, imageDataUrl, supplementalImages = []) {
  if (!process.env.CGU_API_KEY) throw Object.assign(new Error('尚未設定 CGU_API_KEY，請先建立 .env 檔案。'), { status: 500 });
  let response;
  try {
    response = await fetch(`${cguBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.CGU_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: imageDataUrl } }, ...supplementalImages.slice(0, 1).map((url) => ({ type: 'image_url', image_url: { url } }))] }], temperature: 0.2, max_completion_tokens: 900 }),
    });
  } catch (error) {
    console.error('CGU network error:', error.cause?.code || error.name, error.cause?.message || error.message);
    throw Object.assign(new Error('目前無法連線到 CGU AI 服務。請確認執行 app 的電腦可連上網路，再重試。'), { status: 503 });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data?.error?.message || data?.message || `CGU API 回應 ${response.status}`), { status: 502 });
  return normalizeResult(parseJson(extractText(data)));
}

async function callText(prompt) {
  return normalizeResult(await callTextObject(prompt));
}

async function callTextObject(prompt) {
  if (!process.env.CGU_API_KEY) throw Object.assign(new Error('尚未設定 CGU_API_KEY，請先建立 .env 檔案。'), { status: 500 });
  let response;
  try {
    response = await fetch(`${cguBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.CGU_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.2, max_completion_tokens: 900 }),
    });
  } catch (error) {
    console.error('CGU network error:', error.cause?.code || error.name, error.cause?.message || error.message);
    throw Object.assign(new Error('目前無法連線到 CGU AI 服務。請確認執行 app 的電腦可連上網路，再重試。'), { status: 503 });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data?.error?.message || data?.message || `CGU API 回應 ${response.status}`), { status: 502 });
  return parseJson(extractText(data));
}

app.post('/api/analyze', upload.fields([{ name: 'foodImage', maxCount: 1 }, { name: 'sideImage', maxCount: 1 }]), async (req, res) => {
  const primaryImage = req.files?.foodImage?.[0];
  if (!primaryImage) return res.status(400).json({ error: '請上傳餐點或冰箱照片。' });
  try {
    const imageDataUrl = `data:${primaryImage.mimetype};base64,${primaryImage.buffer.toString('base64')}`;
    const body = req.body || {};
    const plateDiameterCm = Number(body.plateDiameter);
    const promptInput = {
      ...body,
      profile: parseRequestJson(body.profile, {}),
      diary: parseRequestJson(body.diary, []),
      portionReference: { plateDiameterCm: plateDiameterCm >= 8 && plateDiameterCm <= 60 ? plateDiameterCm : null, hasSideImage: Boolean(req.files?.sideImage?.[0]) },
    };
    const knowledge = retrieveNutritionKnowledge(`${body.details || ''} 營養 ${JSON.stringify(promptInput.profile)} ${body.mode || ''} ${promptInput.portionReference.plateDiameterCm ? '餐盤直徑 份量' : ''} ${promptInput.portionReference.hasSideImage ? '份量 側面照 體積' : ''}`);
    const supplementalImages = (req.files?.sideImage || []).slice(0, 1).map((file) => `data:${file.mimetype};base64,${file.buffer.toString('base64')}`);
    const result = await callVision(buildPrompt({ ...promptInput, knowledge }), imageDataUrl, supplementalImages);
    return res.json({ result: { ...result, knowledgeSources: knowledge.map(({ title, source, url }) => ({ title, source, url })) }, model });
  } catch (error) {
    console.error('CGU analyze error:', error.message);
    return res.status(error.status || 500).json({ error: error.message || '辨識失敗，請稍後再試。' });
  }
});

app.post('/api/refine', async (req, res) => {
  const { result, details = '', profile = {}, diary = [] } = req.body || {};
  if (!result || !String(details).trim()) return res.status(400).json({ error: '請填入想補充或修正的內容。' });
  try {
    const knowledge = retrieveNutritionKnowledge(`${details} 營養 ${JSON.stringify(profile)}`);
    const refined = await callText(
      `你是營養估算助手。依使用者的新補充修正既有 JSON 餐點估算，其他未受影響欄位盡量保留。更新份量、熱量、營養素、估算說明與建議；仍遵守不可假裝精確的原則。\n${outputShape}\n既有餐點：${JSON.stringify(result).slice(0, 4000)}\n${buildPrompt({ details, profile, diary, knowledge })}`,
    );
    return res.json({ result: { ...refined, knowledgeSources: knowledge.map(({ title, source, url }) => ({ title, source, url })) }, model });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || '修正失敗，請稍後再試。' });
  }
});

app.post('/api/advice', async (req, res) => {
  const { options = '', profile = {}, diary = [] } = req.body || {};
  if (!String(options).trim()) return res.status(400).json({ error: '請填入想比較的餐點或菜單選項。' });
  try {
    const knowledge = retrieveNutritionKnowledge(`${options} ${JSON.stringify(profile)}`);
    const prompt = `你是友善而謹慎的外食點餐助手。根據使用者提供的菜單選項、當日飲食紀錄、目標、忌口，給 2–4 個具體選項的排序建議。營養只作粗略估算；不得假裝查過餐廳官方資料。若沒有剩餘熱量目標就不要捏造預算。注意已記錄的餐點估算誤差。過敏時採保守提醒，建議向店家確認交叉污染。可參考檢索知識作為一般衛教，不是個人醫療處方；如引用請使用下列資料來源。請使用繁體中文，只回傳 JSON：
{"summary":"簡短說明","options":[{"name":"餐點選項","calories":500,"protein":25,"fiber":6,"adjustments":["醬料另外放"],"why":"符合這餐需求的原因"}],"remainingBudgetKcal":null,"caveat":"估值提醒"}
\n檢索知識：\n${formatNutritionKnowledge(knowledge)}\n使用者目標/偏好：${JSON.stringify(profile).slice(0, 1800)}\n今日紀錄摘要：${JSON.stringify(diary).slice(0, 3000)}\n可選菜單/餐點：${String(options).slice(0, 3000)}`;
    const advice = await callTextObject(prompt);
    return res.json({ advice, knowledgeSources: knowledge.map(({ title, source, url }) => ({ title, source, url })), model });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || '點餐建議產生失敗。' });
  }
});

app.get('/api/barcode/:code', async (req, res) => {
  const code = String(req.params.code || '');
  if (!/^\d{8,14}$/.test(code)) return res.status(400).json({ error: '條碼需為 8–14 位數字。' });
  try {
    const url = new URL(`https://world.openfoodfacts.org/api/v2/product/${code}.json`);
    url.searchParams.set('fields', 'code,status,product_name,product_name_zh,brands,quantity,serving_size,nutriscore_grade,nutriments,image_front_url,url');
    const response = await fetch(url, { headers: { 'User-Agent': 'ShisuanFoodApp/1.0 (food diary lookup)' }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) return res.status(502).json({ error: `食品資料庫回應 ${response.status}，請稍後再試。` });
    const data = await response.json();
    if (data.status !== 1 || !data.product) return res.status(404).json({ error: '資料庫找不到這個條碼。可輸入商品名稱，或拍攝包裝營養標示。' });
    const product = data.product;
    const n = product.nutriments || {};
    const per100 = (key) => {
      const raw = n[`${key}_100g`];
      if (raw == null || raw === '') return null;
      const value = Number(raw);
      return Number.isFinite(value) && value >= 0 ? Math.round(value * 10) / 10 : null;
    };
    return res.json({
      source: 'Open Food Facts',
      product: {
        code,
        name: asText(product.product_name_zh || product.product_name, '未命名商品', 140),
        brand: asText(product.brands, '', 140),
        quantity: asText(product.quantity, '', 80),
        servingSize: asText(product.serving_size, '', 80),
        image: /^https:\/\//.test(product.image_front_url || '') ? product.image_front_url : '',
        nutriscore: asText(product.nutriscore_grade, '', 4),
        per100g: {
          calories: per100('energy-kcal') ?? (per100('energy') === null ? null : Math.round(per100('energy') / 4.184)),
          protein: per100('proteins'), carbs: per100('carbohydrates'), fat: per100('fat'),
          fiber: per100('fiber'), sugar: per100('sugars'), sodium: per100('sodium') ?? (per100('salt') === null ? null : Math.round(per100('salt') * 393.4)),
          saturatedFat: per100('saturated-fat'),
        },
      },
    });
  } catch (error) {
    console.error('Open Food Facts lookup error:', error.cause?.code || error.name, error.message);
    return res.status(502).json({ error: '目前無法連線食品資料庫，請檢查網路或拍攝營養標示。' });
  }
});

app.use('/api', (error, req, res, next) => {
  if (res.headersSent) return next(error);
  const tooLarge = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
  const status = tooLarge ? 413 : (Number(error.status) >= 400 && Number(error.status) < 600 ? Number(error.status) : 500);
  console.error('API request error:', req.method, req.path, error.code || error.name, error.message);
  return res.status(status).json({ error: tooLarge ? '照片超過 10MB，請縮小照片後再上傳。' : (status === 500 ? '伺服器處理請求時發生錯誤，請稍後再試。' : error.message || '請求失敗。') });
});

app.use('/api', (req, res) => res.status(404).json({ error: '找不到這個 API 路徑，請重新整理頁面後再試。' }));

app.get('/api/health', (_req, res) => res.json({ ok: true, model }));
app.listen(port, host, () => {
  console.log(`食算已啟動：http://localhost:${port}`);
  const addresses = Object.values(os.networkInterfaces()).flat()
    .filter((entry) => entry && !entry.internal && (entry.family === 'IPv4' || entry.family === 4))
    .map((entry) => entry.address);
  if (addresses.length) {
    console.log('同一個 Wi-Fi 的手機可開啟以下任一網址：');
    for (const address of addresses) console.log(`  http://${address}:${port}`);
  }
});
