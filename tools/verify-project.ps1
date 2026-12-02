$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

Push-Location $root
try {
  node tools/run-test-suite.mjs
  if ($LASTEXITCODE -ne 0) { throw "Unified test suite failed" }
  node --check tools/run-test-suite.mjs
  node --check ozon-erp-collector-extension/background.js
  node --check ozon-erp-collector-extension/black-price-core.js
  node --check ozon-erp-collector-extension/main-image-core.js
  node --check ozon-erp-collector-extension/task-pricing-core.js
  node --check ozon-erp-collector-extension/content.js
  node --check ozon-erp-collector-extension/store-scanner-core.js
  node --check ozon-erp-collector-extension/store-scanner.js
  node --check ozon-erp-collector-extension/batch.js
  node --check ozon-erp-collector-extension/product-pool.js
  node --check ozon-erp-collector-extension/product-pool-idb.js
  if ($LASTEXITCODE -ne 0) { throw "Product pool IndexedDB syntax check failed" }
  node --check ozon-erp-collector-extension/popup.js
  node --check ozon-erp-collector-extension/sourcing-enrichment.js
  node --check ozon-feishu-sync/worker/worker.js
  node -e "const fs=require('fs');for(const f of ['feishu.html','local-crop-tool/index.html']){const h=fs.readFileSync(f,'utf8');for(const m of h.matchAll(/<script(?:[^>]*)>([\s\S]*?)<\/script>/g)){if(m[1].trim())new Function(m[1])}}"

  $pageHash = (Get-FileHash -Algorithm SHA256 -LiteralPath "feishu.html").Hash
  $siteHash = (Get-FileHash -Algorithm SHA256 -LiteralPath "ozon-feishu-sync/site/index.html").Hash
  if ($pageHash -ne $siteHash) { throw "feishu.html and site/index.html differ" }

  $manifest = Get-Content -LiteralPath "ozon-erp-collector-extension/manifest.json" -Raw | ConvertFrom-Json
  if (-not $manifest.version) { throw "Extension manifest has no version" }

  $backupCount = @(Get-ChildItem -LiteralPath $root -Directory | Where-Object { $_.Name -like "_备份_*" }).Count
  if ($backupCount -gt 5) { throw "Regular backup count exceeds 5: $backupCount" }

  Write-Host "Project checks passed: pages, freight rules, syntax, extension version, backup count."
} finally {
  Pop-Location
}
