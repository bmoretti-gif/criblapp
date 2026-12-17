import {lazy,Suspense,type ComponentType} from 'react';
import {BrowserRouter,Navigate,Route,Routes} from 'react-router-dom';
import {AppShell} from '../components/layout/AppShell';
import {ModuleFallback} from '../components/feedback/ModuleFallback';
import {ErrorBoundary} from '../components/feedback/ErrorBoundary';
import {AppProviders} from './providers';
import {MODULES} from './modules';
const page=(name:string)=>lazy(()=>import('../modules/waf/WafPages').then(m=>({default:m[name as keyof typeof m] as ComponentType})));
const PAGES:Record<string,ComponentType>={
 '/':page('OverviewPage'),'/regions':page('RegionsPage'),'/fingerprints':page('FingerprintsPage'),
 '/campaigns':page('CampaignsPage'),'/detections':page('DetectionsPage'),'/investigate':page('InvestigationPage'),
};
export default function App(){return <AppProviders><BrowserRouter basename={window.CRIBL_BASE_PATH}><AppShell><Routes>{MODULES.map(module=>{const Page=PAGES[module.path];return <Route key={module.path} path={module.path} element={<ErrorBoundary moduleTitle={module.title}><Suspense fallback={<ModuleFallback title={module.title}/>}><Page/></Suspense></ErrorBoundary>}/>})}<Route path="*" element={<Navigate to="/" replace/>}/></Routes></AppShell></BrowserRouter></AppProviders>}
