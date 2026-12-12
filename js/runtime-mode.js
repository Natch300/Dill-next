import {config} from '../config.js';

export const LOCAL_PLAY_URL = 'club.html?offline=1#open/queue';

export function isLocalhost(hostname){
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

export function isConnectionError(error){
  if(error?.name==='AuthRetryableFetchError')return true;
  return /failed to fetch|fetch failed|network\s*error|network request failed|load failed|err_(?:internet_disconnected|connection_\w+|name_not_resolved)/i.test(
    [error?.message,error?.details,error?.cause?.message].filter(Boolean).join(' ')
  );
}

// Vercel builds use connected accounts. Explicit exploration stays browser-local.
export function isLiveMode(params, defaultLive=config.defaultLive===true){
  if(params.has('live'))return params.get('live')!=='0';
  if(params.has('offline')||params.has('explore')||params.has('demo'))return false;
  return defaultLive;
}
