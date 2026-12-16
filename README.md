# 食算｜AI 飲食紀錄與 Obsidian

在瀏覽器上傳餐點或冰箱照片，透過 CGU LLM Gateway 的多模態模型估算營養，並可把每次結果存成 Obsidian Vault 裡的 Markdown 日記。

## 啟動

需要 Node.js 18 以上版本。

```powershell
Set-Location "C:\Users\USER\Documents\ChatGPT\食物app"
npm install
Copy-Item .env.example .env
```

在 `.env` 設定 `CGU_API_KEY` 後啟動：

```powershell
npm run dev
```

瀏覽 <http://localhost:3000>。

### 用手機開啟

1. 電腦和手機連上同一個 Wi-Fi（訪客網路可能會阻擋裝置互連）。
2. 啟動 `npm run dev` 後，看 PowerShell 顯示的區域網路網址，例如 `http://192.168.1.23:3000`。
3. 在手機瀏覽器輸入該網址即可使用；若 Windows 防火牆詢問，允許 Node.js 在「私人網路」通訊。

若啟動訊息沒列出網址，可在電腦 PowerShell 執行 `ipconfig`，找目前 Wi-Fi 介面的「IPv4 位址」，再在手機開啟 `http://電腦的IPv4位址:3000`。電腦需保持開機且 app 正在執行。此方式適合家中/辦公室同一網路，不會自動公開到網際網路。

手機可拍照或選擇相簿圖片上傳。手機透過區域網路 HTTP 開啟時，部分瀏覽器會限制語音輸入或直接寫入 Obsidian 資料夾；仍可打字補充，並下載 Markdown 後從 Obsidian 匯入。

### 部署到雲端（電腦關機時仍可使用）

專案已附 `render.yaml`，可用 Render Blueprint 部署成公開網站：

1. 將專案推送到你自己的 GitHub repository（不要提交 `.env`；`.gitignore` 已排除）。
2. 在 Render 選擇 **New → Blueprint**，連結該 repository 並套用 `render.yaml`。
3. 在 Render 要求的 `CGU_API_KEY` 欄位填入 Gateway 金鑰，再完成部署。
4. 部署完成後使用 Render 提供的 `https://…onrender.com` 網址，任何持有網址的人都可開啟。

目前公開版本可由以下網址開啟：<https://shisuan-food-app.onrender.com/>。雲端版本由 GitHub 的 `codex/render-deploy` 分支部署；後續推送該分支會觸發 Render 更新。

這是 Render 免費方案，閒置時可能休眠，首次開啟需等待服務喚醒。雲端部署不需要家中電腦保持開機，但雲端服務必須維持運行。每個瀏覽器的飲食紀錄與設定存在該裝置的 localStorage，並不會在不同手機/電腦間自動同步。請只把 `.env` 裡的 API 金鑰填入 Render 的環境變數，不要放進 GitHub。

## 功能

- 餐點照片分析：估算熱量、蛋白質、碳水、脂肪、纖維、糖、鈉與飽和脂肪，辨識烹調方式、可見的包裝營養標示、可能的高鈉/低纖維提醒與調整建議。
- 份量與烹調提醒：模型會尋找餐盤、筷子等可見參照物，並註明單張照片無法準確推算體積、重量或隱藏用油。
- 補件與修正：輸入或使用瀏覽器語音辨識補充份量、配料、烹調、忌口等資訊，讓文字模型更新當餐估算。
- 冰箱食譜：切換模式並拍下冰箱/備料食材，取得食材摘要與一份簡單食譜。
- 個人設定和當日摘要：目標、活動量、每日熱量參考值、運動消耗、過敏/忌口保存在本機瀏覽器；分析時會連同照片和當日紀錄摘要送至已設定的 CGU AI 服務。預算是簡單差額，不是精確能量消耗或體重預測。
- 餐別、飽足感與時間序列：可記錄早餐/午餐/晚餐/點心/宵夜和餐後飽足感，彙整最近 7 天記錄天數、已記錄日平均熱量及晚間進食筆數。可另記每日體重，僅比較輸入數值，不以不完整飲食紀錄預測未來體態。
- 手動修正與整理：可編輯已辨識餐點及營養數值，刪除單筆或勾選多筆刪除，也可合併同餐紀錄；操作會同步更新本機飲食日誌。
- 點餐輔助：輸入菜單選項，取得依照當日已記錄餐點、目標和忌口整理的粗略比較。
- 每日回顧與週報：檢視七天熱量趨勢，匯出每日營養摘要或近七日飲食報告為 Obsidian Markdown。
- 包裝食品條碼：輸入或相機掃描商品條碼查詢 Open Food Facts，查看資料後加入餐點紀錄；資料缺項會標示為未提供。
- 食譜與購物清單：將冰箱食譜食材或手動輸入項目加入清單，勾選狀態存在目前瀏覽器。
- 手機安裝與快速拍照：支援加入手機主畫面及快速開啟相機。已快取的 app 介面可離線開啟；AI 辨識、菜單建議及條碼查詢仍需連線。
- Obsidian：點選「連結 Obsidian Vault」選擇 Vault 資料夾，結果可直接寫入其下的 `食算日記/`；檔案包含 YAML frontmatter、營養資料、份量、烹調提醒、組成、建議及標籤。若瀏覽器不支援資料夾授權，可按「下載 Obsidian Markdown」再手動移入 Vault。

## 技術與資料

- 前端：原生 HTML / CSS / JavaScript；單機紀錄和偏好保存在 localStorage。
- 後端：Node.js + Express + Multer；圖片只在請求期間留在記憶體，沒有伺服器端歷史資料庫。
- AI：CGU Gateway `/v1/chat/completions`，預設 Spark 多模態模型 `gemma-4-26b-a4b-it`。API Key 只由後端讀取。
- Obsidian 寫入使用瀏覽器 File System Access API。部分瀏覽器/安全來源可能不支援；仍能下載 Markdown 匯入 Vault。瀏覽器會依自己的資料夾權限提示管理授權。
- 語音補充使用瀏覽器 Web Speech API；可用性與辨識服務依瀏覽器而異，也可直接鍵入。
- 條碼資料來自 Open Food Facts 社群資料庫，可能缺漏或過期，仍應核對包裝。
- PWA 離線快取只包含 app 介面檔，不快取 API 回應、餐點紀錄或照片。各裝置的 localStorage 不會自動同步；Obsidian Vault 的直接連結也只在授權該資料夾的裝置有效。
- 不使用不完整照片紀錄推斷血糖趨勢、平台期或精確未來體重。

估算只供日常參考，不可取代營養師、醫師或食品包裝上可核對的營養標示。過敏警示也無法保證辨識隱藏成分或交叉污染。
