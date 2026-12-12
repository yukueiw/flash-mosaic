/** 隱私說明: what happens to photos and videos, in plain words. Mirrors PRIVACY.md. */
export function PrivacyPage({ onClose }: { onClose: () => void }) {
  return (
    <article className="privacy">
      <div className="section-head">
        <span className="eyebrow">PRIVACY · 隱私說明</span>
        <button className="chip" onClick={onClose}>
          返回
        </button>
      </div>

      <h2>照片和影片只在你的裝置上處理</h2>
      <ul>
        <li>偵測人臉和人、濾鏡、描輪廓、馬賽克、影片輸出，全部在你的瀏覽器裡完成，沒有任何伺服器會收到你的檔案。</li>
        <li>你打開的照片和影片不會被上傳、存到網路上，或分享給任何人。</li>
        <li>儲存時用的是裝置自己的分享或下載功能，檔案存到哪裡由你決定。</li>
      </ul>

      <h2>網站會下載什麼</h2>
      <ul>
        <li>App 本身和 AI 模型（全部約 100 MB），都從 LightMask 自己的網站下載。使用時不會連到其他公司的伺服器。</li>
        <li>按了「離線使用」，這些檔案會存在這個瀏覽器裡，沒有網路也能用。</li>
      </ul>

      <h2>裝置上會留下什麼</h2>
      <ul>
        <li>上面那些 App 和模型檔案，存在瀏覽器的網站資料裡。</li>
        <li>「功能介紹」和「操作說明」是否看過的小紀錄。</li>
        <li>不會留下任何關於你的照片、影片或裡面的人的資料。</li>
      </ul>
      <p className="muted small">想全部清掉：iPhone 到「設定 → App → Safari → 進階 → 網站資料」刪除；電腦請在瀏覽器設定裡清除這個網站的資料。</p>

      <h2>存下來的檔案裡有什麼</h2>
      <ul>
        <li>照片保留拍攝日期，移除 GPS 位置。</li>
        <li>影片保留錄影日期，拍攝地點和其他手機記錄的資訊不會寫進新檔案。</li>
      </ul>

      <h2>不追蹤</h2>
      <ul>
        <li>沒有帳號、廣告、分析工具，也不使用 Cookie。</li>
        <li>網站架在 Vercel 上。和所有網站主機一樣，它會收到下載 App 檔案時的一般連線資訊（例如 IP 位址、瀏覽器類型），但永遠不會收到你的照片或影片。</li>
      </ul>

      <h2>請記得</h2>
      <p>自動偵測可能有遺漏。分享前，請把每張照片和每支影片都看過一遍。</p>
    </article>
  )
}
