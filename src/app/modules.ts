export type ModuleSection = 'overview' | 'analysis' | 'operations';
export interface ModuleDefinition { path:string;label:string;title:string;description:string;icon:string;section:ModuleSection;timeScope:boolean }
export const MODULES:ModuleDefinition[]=[
 {path:'/',label:'Visão geral',title:'WAF Intelligence',description:'Postura consolidada dos eventos Akamai e Cloudflare na janela selecionada.',icon:'HomeOutlined',section:'overview',timeScope:true},
 {path:'/regions',label:'Regiões',title:'Regiões e redes',description:'Países, ASNs, origens e decisões de proteção por fornecedor.',icon:'Globe',section:'analysis',timeScope:true},
 {path:'/fingerprints',label:'Fingerprints',title:'Fingerprints TLS e HTTP',description:'JA4, JA3, User-Agent e distribuição por IP, região e aplicação.',icon:'NodesOutlined',section:'analysis',timeScope:true},
 {path:'/campaigns',label:'Campanhas',title:'Campanhas candidatas',description:'Agrupamentos temporais de fingerprints, origens, rotas e regiões para triagem.',icon:'SecurityScan',section:'analysis',timeScope:true},
 {path:'/detections',label:'Detecções',title:'Detecções WAF',description:'Rajadas, enumeração de endpoints, distribuição regional e divergência entre fornecedores.',icon:'Gauge',section:'operations',timeScope:true},
 {path:'/investigate',label:'Investigar',title:'Centro de investigação',description:'Evidências por IP, fingerprint, host, rota e regra WAF.',icon:'Search',section:'operations',timeScope:true},
];
export const moduleByPath=(path:string)=>MODULES.find(m=>m.path===path);
export const SECTION_ORDER:ModuleSection[]=['overview','analysis','operations'];
export const SECTION_LABELS:Record<ModuleSection,string|null>={overview:null,analysis:'Análise',operations:'Operação'};
