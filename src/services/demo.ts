import type {AppSettings} from '../types';
export function effectiveSettings(settings:AppSettings):AppSettings {
 return settings.demo.enabled?{...settings,dataset:settings.demo.dataset??'',refreshIntervalMs:null}:settings;
}
