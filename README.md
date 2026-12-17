# Telefônica WAF Intelligence

Cribl App para análise unificada dos eventos WAF da Akamai e Cloudflare da Telefônica.

## Funcionalidades

- visão executiva de volume, origens, hosts e intervenções;
- análise territorial e de redes;
- fingerprints TLS JA3 reais do Cloudflare;
- indicação explícita de lacunas de telemetria TLS da Akamai;
- detecções de abuso de autenticação, enumeração de endpoints, rajadas e campanhas distribuídas;
- correlação de indicadores em campanhas;
- investigação sob demanda por IP, host ou fingerprint;
- saved searches materializadas para acelerar a janela de uma hora;
- fallback para consulta ao vivo quando o snapshot estiver ausente, antigo ou incompatível.

## Datasets

- `telefonica-akamai-waf`
- `telefonica_cloudflare`

O Cloudflare utiliza o esquema OCSF. Os principais campos consumidos são:

- `tls.ja3_hash.value`
- `src_endpoint.ip`
- `http_request.url.path`
- `http_request.url.hostname`
- `http_request.http_method`
- `disposition`
- `disposition_id`
- `firewall_rule.uid`

## Desenvolvimento

Requer Node.js e npm.

```bash
npm ci
npm run typecheck
npx vite build --configLoader runner
```

Para executar a validação visual:

```bash
node scripts/waf-visual-verify.mjs
```

## Estrutura

- `src/modules/waf/`: páginas e consultas do WAF Intelligence;
- `src/services/waf-materialized.ts`: materialização, validação de contrato e fallback ao vivo;
- `backend/`: endpoint do app para saved searches e snapshots;
- `config/saved-searches.json`: oito saved searches agendadas;
- `config/`: políticas, schedules e proxies do Cribl App;
- `tests/`: testes automatizados;
- `scripts/`: build, empacotamento e validação visual.

## Release

O pacote instalável mais recente está na raiz do repositório:

`telefonica-waf-intelligence-4.1.1.tgz`

Os snapshots de Fingerprints e Detecções usam o contrato `waf-ocsf-v2`. Resultados legados são rejeitados automaticamente para evitar campos “Indisponível” ou fingerprints inválidos.

