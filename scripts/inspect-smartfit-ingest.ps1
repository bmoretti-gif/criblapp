$ErrorActionPreference = 'Stop'
$configText = Get-Content -Raw -LiteralPath "$env:USERPROFILE\.codex\config.toml"
$section = [regex]::Match($configText, '(?ms)^\[mcp_servers\."?cribl-cloud"?\](.*?)(?=^\[mcp_servers\.(?!"?cribl-cloud)|\z)').Value
$endpoint = [regex]::Match($section, '(?m)^url\s*=\s*"([^"]+)"').Groups[1].Value
$auth = [regex]::Match($section, '(?m)^Authorization\s*=\s*"([^"]+)"').Groups[1].Value
if (!$endpoint -or !$auth) { throw 'Cribl MCP configuration not found' }
$apiBase = $endpoint -replace '/mcp$', ''
foreach ($resource in @('engines','sources','dataset-rulesets')) {
  $response = Invoke-RestMethod -Uri "$apiBase/m/default_search/search/local_search/$resource" -Headers @{Authorization=$auth} -TimeoutSec 25
  $response | ConvertTo-Json -Depth 40 | Set-Content -LiteralPath "artifacts/lakehouse-demo/current-$resource.json" -Encoding UTF8
  Write-Output "$resource retrieved"
}
