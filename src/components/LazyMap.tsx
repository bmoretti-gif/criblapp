import { lazy,Suspense } from 'react';
import type { GeoMapProps } from './contracts';
const Map=lazy(()=>import('./map').then(module=>({default:module.GeoMap})));
export function GeoMap(props:GeoMapProps) {return <Suspense fallback={<div role="status" aria-label="Loading geographic map" className="sf-skeleton" style={{height:props.height??460}}/>}><Map {...props}/></Suspense>;}
