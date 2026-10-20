# 台灣足球人協作規範

本規範供任何工具與人類使用；既有完整流程維持在 [跨平台開發](docs/cross-platform-development.md)，接手先讀 [AI-HANDOFF](docs/AI-HANDOFF.md)。讀最新原碼、核對GitHub權限/remote/dirty後開獨立feature/fix/ai-test；development現有未發布變更不能當正式main。

保留React/TypeScript/vinext/Workers/D1、sidecars及Meta/Gemini管線；測試使用合成資料，不能拿provider/正式DB作一般驗證。保留原測試及schema歷史，不skip/弱化、不force push。修改摘要、具體diff與測試須經擁有者確認後才commit/push/PR；不自行merge或部署。真實secret、DB、OAuth與外部未授權素材不入Git。
