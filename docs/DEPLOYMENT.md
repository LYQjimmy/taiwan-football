# 台灣足球人部署與還原入口

現行Sites網址與v27來源映射見 [README](../README.md)。保留.openai/hosting.json、DB/ASSETS/IMAGES、兩sidecar與已套用migration。GitHub push不等於已發布，任何發布/排程/正式DB操作須另核准；本次沒有遷移或部署。

來源還原先在新空目錄clone或驗hash後還原Git bundle，對照refs/HEAD，依SETUP安裝/測試。GitHub3提交史和Sites42提交史分開，不能force/mirror push互相取代。只有schema不會還原正式資料；D1、secrets、provider、OAuth、DNS與素材授權由持有人另安全備份/補入。

獨立託管優先評估Workers+Static Assets+D1及獨立sidecars；純Pages不執行完整API/DB/cron。先隔離測試binding、網址和合成資料；獲核准切換前原網站持續運作，不能假設保留chatgpt.site子網域。詳細流程沿用 [跨平台規範](cross-platform-development.md)。
