import fs from 'node:fs';
import ts from 'typescript';
import * as fortinet from '../src/queries/fortinet.ts';
import {buildQuery,CATEGORY_PREDICATES,timechart,predicateForTerm,and} from '../src/queries/kql.ts';
import {EMPTY_FILTERS} from '../src/types/index.ts';
import * as optimization from '../src/modules/optimization/queries.ts';
import {CANDIDATE_DEFINITIONS} from '../src/modules/optimization/candidates.ts';
import * as units from '../src/modules/units/queries.ts';
import * as investigation from '../src/modules/investigation/queries.ts';
import {GUIDED_INVESTIGATIONS,actionScopePredicate} from '../src/modules/investigation/presets.ts';
import {resolveIntent} from '../src/modules/ai/intents.ts';

const ctx={dataset:'smart_fortigate',filters:EMPTY_FILTERS,inventory:null};
const entries=[];
const add=(module,title,spec,note='')=>{if(!spec?.query)throw Error(`No query: ${title}`);entries.push({module,title,query:spec.query,note,limit:spec.limit});};
const operational=(predicate,stages)=>({query:buildQuery({dataset:ctx.dataset,where:[predicate],stages})});
add('Overview','Fortinet Events',fortinet.totalEventCount(ctx));
add('Overview','Observed Firewall',fortinet.distinctDeviceCount(ctx));
add('Overview','Traffic events',operational('tolower(type)=="traffic"',['summarize count=count()']));
add('Overview','UTM events',operational('tolower(type)=="utm"',['summarize count=count()']));
add('Overview','Event trend',fortinet.eventsOverTime(ctx,{span:'1m',by:'subtype'}),'span=1m para janela de 1 hora; o app calcula o span conforme a janela.');
add('Overview','Subtype distribution',operational('true',['summarize count=count() by subtype','sort by count desc','limit 30']));
for(const category of ['auth','wireless','vpn'])add('Overview',`${category} events`,operational(fortinet.categoryPredicate(category),['summarize count=count()']));
add('Overview','QUIC events',operational(fortinet.quicPredicate(),['summarize count=count()']));
add('Overview','Top policies',operational('true',['summarize count=count() by policyid','sort by count desc','limit 20']));
add('Overview','Top devices',fortinet.topDevices(ctx));

// Read the configurations from the actual operational pages, retaining their
// current predicates rather than maintaining a second hand-written catalog.
for(const [module,file] of [['Wi-Fi','wifi/WifiExperiencePage.tsx'],['Identity','identity/IdentityAccessPage.tsx'],['Security','security/SecurityInsightsPage.tsx'],['VPN / SD-WAN','vpn/VpnSdWanPage.tsx']]){
 const source=fs.readFileSync(`src/modules/${file}`,'utf8').replace(/^import .*$/gm,'');
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText;
 const exports={};new Function('exports','React','OperationalWorkspace','CATEGORY_PREDICATES',compiled)(exports,{createElement:(_component,props)=>props},()=>{},CATEGORY_PREDICATES);
 const config=exports.default();
 add(module,'Event activity',operational(config.predicate,timechart('1m','count()','action')),'span=1m; dinâmico no app.');
 add(module,'Recorded actions',operational(config.predicate,['summarize count=count() by action','sort by count desc','limit 30']));
 add(module,'Repeated recorded patterns',operational(config.predicate,['summarize count=count() by devid, action','where count>=5','sort by count desc','limit 100']),'Limiar inicial=5; editável no app.');
 for(const ranking of config.rankings)add(module,ranking.title,operational(ranking.predicate??config.predicate,[`summarize count=count() by ${ranking.field}`,'sort by count desc','limit 30']));
}
for(const [name,fn] of Object.entries(units))if(typeof fn==='function')add('Units',name,fn(ctx));
for(const name of ['totalEventCount','distinctDeviceCount','topPolicies','topDestinations','quicActivity','authEvents'])add('Units',name,fortinet[name](ctx,{limit:15}));
add('Units','eventsOverTime',fortinet.eventsOverTime(ctx,{span:'1m'}),'span=1m; filtro de unidade depende do inventário importado.');
for(const name of ['parsingCompleteness','datasetFreshness','unknownActions','missingIdentifiers'])add('Data Quality',name,fortinet[name](ctx,{limit:50}));
for(const name of ['windowBaseline','policyVolume','applicationVolume'])add('Optimization',name,optimization[name](ctx));
for(const candidate of CANDIDATE_DEFINITIONS)add('Optimization',candidate.label??candidate.id,optimization.candidateMatch(ctx,{predicate:candidate.predicate}));
add('Optimization','Candidate union',optimization.candidateUnion(ctx,{predicates:CANDIDATE_DEFINITIONS.map(c=>c.predicate)}),'Exemplo com todos os candidatos selecionados. No app a seleção define esta lista.');

const example='192.0.2.1';
const scope=predicateForTerm('ip',example);
const note='EXEMPLO parametrizado: substitua 192.0.2.1 pelo IP real. Não representa dado do cliente.';
add('Investigation','Chronological evidence',operational(scope,['sort by _time asc','limit 500']),note);
add('Investigation','Related sessions',operational(scope,['summarize count=count() by sessionid','sort by count desc','limit 50']),note);
add('Investigation','Event correlation trend',operational(scope,timechart('1m','count()','action')),note);
for(const [name,fn] of Object.entries(investigation))if(typeof fn==='function')add('Investigation',name,fn(ctx,{predicate:scope}),note);
for(const preset of GUIDED_INVESTIGATIONS){
 const term=preset.termKind==='policy'?'280':preset.termKind==='user'?'USUARIO_A_SUBSTITUIR':example;
 const predicate=and(predicateForTerm(preset.termKind??'ip',term),actionScopePredicate(preset.actionScope),preset.extra);
 add('Investigation presets',preset.label,operational(predicate,['sort by _time asc','limit 500']),`EXEMPLO: substituir o termo ${term} conforme o escopo da investigação.`);
}
for(const question of ['What happened with 192.0.2.1 today?','policies','firewalls','authentication','wifi','blocked website']){
 const intent=resolveIntent(question);if(intent?.query)add('Guided AI',intent.label,{query:intent.query},question.includes(example)?note:'Template determinístico do app, sem provedor externo.');
}

// Include the complete shared library as an appendix, clearly distinguishing
// reusable builders from the concrete page queries above.
for(const [name,fn] of Object.entries(fortinet)){
 if(typeof fn!=='function'||name.startsWith('map')||name.endsWith('Predicate'))continue;
 const params=['investigationEvents','relatedSessions','eventTimeline'].includes(name)?{kind:'ip',term:example,span:'1m'}:name==='eventsOverTime'?{span:'1m'}:undefined;
 const spec=fn(ctx,params);
 if(spec?.query)add('Shared library appendix',name,spec,params?.term?note:'Builder reutilizável; parâmetros opcionais nos valores padrão. Nem todos os builders são chamados por uma tela.');
}
fs.mkdirSync('artifacts/manual-search',{recursive:true});
const intro=`# Queries do app Smart Fit — versão ${JSON.parse(fs.readFileSync('package.json','utf8')).version}\n\nDataset: smart_fortigate. Exportado dos builders e configurações atuais, sem execução das queries.\n\nConfigure no Search a MESMA janela e fuso do app. O diagnóstico recebido usa 21/10/2026 20:00:00–21:00:00 UTC (16:00–17:00 America/New_York). A janela é parâmetro da API, não parte da KQL.\n\nSem filtros globais de país/região/unidade/dispositivo/texto. Esses filtros, quando selecionados, acrescentam where; consulte a query exibida no app para reproduzir a seleção exata. Span=1m para exemplos de uma hora. IP 192.0.2.1 e outros termos indicados são parâmetros de documentação. Substitua antes de testar investigações. Não execute o documento inteiro como uma única query.\n\nBytes strlen(_raw) não são Bytes In/Out do Stream nem bytes licenciados. Governança, route metrics, Worker Groups, Settings/KV e ROI usam APIs/cálculos e não possuem KQL equivalente. Catracas usam o dataset e campos configurados, que não foram conectados: template sort by CAMPO_TIMESTAMP desc | limit 200, com dataset configurado e filtro opcional de unidade. Não inventamos um dataset de catracas.\n`;
let markdown=intro,kql='// Cada bloco é uma consulta independente. Configure intervalo e fuso no Search.\n';
let last='';for(const [i,e] of entries.entries()){
 if(last!==e.module){markdown+=`\n## ${e.module}\n`;last=e.module;}
 markdown+=`\n### ${String(i+1).padStart(3,'0')} — ${e.title}\n\n${e.note?e.note+'\n\n':''}${e.limit?`Limite de leitura da API: ${e.limit} linhas (separado do limit na KQL).\n\n`:''}\`\`\`kql\n${e.query}\n\`\`\`\n`;
 kql+=`\n// ${String(i+1).padStart(3,'0')} | ${e.module} | ${e.title}\n${e.note?'// '+e.note+'\n':''}${e.query}\n`;
}
fs.writeFileSync('artifacts/manual-search/SMARTFIT-QUERIES.md',markdown);
fs.writeFileSync('artifacts/manual-search/SMARTFIT-QUERIES.kql',kql);
fs.writeFileSync('artifacts/manual-search/SMARTFIT-QUERIES.json',JSON.stringify({dataset:ctx.dataset,entries},null,2));
console.log({queries:entries.length,modules:[...new Set(entries.map(e=>e.module))]});
